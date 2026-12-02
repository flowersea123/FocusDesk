import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFocusReview } from '../src/focus-review.ts';
import { createOverviewLoader } from '../src/overview-loader.ts';

const min = 60_000;
const localMidnight = Date.parse('2026-11-17T00:00:00+08:00');
const task = { id: 'lab', title: 'Finish lab', due_at: null, status: 'todo' };
const source = { date: '2026-11-16', timezone: 'Asia/Shanghai', tasks: [task] };

test('confirmed locks survive a restart and midnight; older readers retain their existing gap format', async t => {
  const {dir,review,make,advance}=await setup(t,localMidnight-20_000);
  await review.read();
  const at=offset=>localMidnight+offset;
  await review.recordCaptureGap('secure-input',at(-12_000),at(-8_000));
  await review.recordCaptureGap('screen-locked',at(-8_000),at(-2_000));
  await review.recordCaptureGap('screen-locked',at(-2_000),at(2_000));
  // An older observation delivered out of order cannot relabel the lock period.
  await review.recordCaptureGap('secure-input',at(-4_000),at(1_000));
  await review.recordCaptureGap('screen-locked',at(16_000),at(20_000));
  await review.flushAppSpans();advance(45_000);
  const recovered=make();
  assert.deepEqual((await recovered.read('2026-11-16')).captureGaps.map(g=>[g.reason,g.seconds]),[['secure-input',4],['screen-locked',8]]);
  const current=await recovered.read();
  assert.deepEqual(current.captureGaps.map(g=>[g.reason,g.seconds]),[['screen-locked',2],['screen-locked',4]]);
  assert.equal(current.totalSeconds,0);assert.deepEqual(current.appSessions,[]);assert.deepEqual(current.observations,[]);
  const file=(await readdir(dir)).find(n=>n.includes('focus-review') && !n.includes('ai-'));
  const saved=JSON.parse(await readFile(path.join(dir,file),'utf8'));
  assert.deepEqual(saved.captureGaps.map(g=>g.reason), ['secure-input']);assert.equal(saved.screenLocks.length,2);
});

async function setup(t, at = localMidnight - 10 * min) {
  const dir = await mkdtemp(path.join(os.tmpdir(), '专注回顾-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'tasks.json');
  await writeFile(file, JSON.stringify(source));
  const now = () => at;
  const make = () => createFocusReview(file, { now });
  const loader = createOverviewLoader(file, { now });
  const review = make();
  return { dir, file, loader, review, make, advance: ms => { at += ms; },
    async start(duration_minutes) {
      const current = await loader.load();
      const active = await loader.updateFocus({ action: 'start', task_id: task.id, revision: current.revision,
        ...(duration_minutes === undefined ? {} : { duration_minutes }),
      });
      await review.observe(active, 'start');
      return active;
    },
  };
}

test('a real Hub timer crossing local midnight is split by day and recovered at scheduled expiry after restart', async t => {
  const { make, start, review, loader, advance } = await setup(t);
  await start();
  advance(4 * min);
  await review.observe(await loader.load());
  advance(30 * min);
  const recovered = make();
  const projected = await loader.load();
  assert.equal(projected.focus, null);
  await recovered.observe(projected);
  const yesterday = await recovered.read('2026-11-16');
  const today = await recovered.read();
  assert.equal(yesterday.sessions.length, 1);
  assert.equal(yesterday.totalSeconds, 600);
  assert.equal(yesterday.sessions[0].end, 'continued');
  assert.equal(today.date, '2026-11-17');
  assert.equal(today.totalSeconds, 900);
  assert.equal(today.sessions[0].end, 'expired');
  assert.equal(today.sessions[0].title, 'Finish lab');
  assert.equal((await recovered.read('2026-11-16', 'UTC')).totalSeconds, 1500);
  await recovered.observe(projected);
  assert.deepEqual(await recovered.read(), today);
});

test('recovers a fixed-duration legacy journal and persists the actual expiry of a custom focus', async t => {
  const { file, make, start, review, loader, advance } = await setup(t, localMidnight);
  const legacy = await start();
  const journalPath = file + '.focus-review.json';
  const journal = JSON.parse(await readFile(journalPath, 'utf8'));
  delete journal.sessions[0].plannedEnd;
  await writeFile(journalPath, JSON.stringify(journal));
  advance(30 * min);
  const recoveredLegacy = make();
  await recoveredLegacy.observe(await loader.load());
  const previous = (await recoveredLegacy.read()).sessions[0];
  assert.equal(previous.to, legacy.focus.ends_at);
  assert.equal(previous.end, 'expired');

  const active = await start(37);
  advance(30 * min);
  const current = make();
  await current.observe(await loader.load());
  assert.equal((await current.read()).sessions.at(-1).seconds, 30 * 60);
  assert.equal((await current.read()).sessions.at(-1).end, 'running');
  advance(10 * min);
  const recovered = make();
  const projected = await loader.load();
  assert.equal(projected.focus, null);
  await recovered.observe(projected);
  const result = await recovered.read();
  assert.equal(result.sessions.at(-1).seconds, 37 * 60);
  assert.equal(result.sessions.at(-1).to, active.focus.ends_at);
  assert.equal(result.sessions.at(-1).end, 'expired');
});

test('manual stop or completing the focused task closes once at the confirmed change', async t => {
  const { start, loader, review, advance } = await setup(t, localMidnight);
  const active = await start();
  advance(70_510);
  const stopped = await loader.updateFocus({ action: 'stop', revision: active.revision });
  await review.observe(stopped, 'stop');
  advance(min);
  await review.observe(stopped);
  const second = await start();
  advance(35_490);
  const completed = await loader.update({ revision: second.revision, tasks: [{ ...task, status: 'done' }] });
  await review.observe(completed);
  await review.observe(completed);
  const result = await review.read();
  assert.equal(result.totalSeconds, 106);
  assert.deepEqual(result.sessions.map(s => s.seconds), [70, 35]);
  assert.deepEqual(result.sessions.map(s => s.end), ['stopped', 'stopped']);
});

test('missing days have no invented sessions; enabled midway starts coverage at the first observation', async t => {
  const { make, loader, advance } = await setup(t, localMidnight);
  const active = await loader.updateFocus({ action: 'start', task_id: task.id, revision: (await loader.load()).revision });
  advance(8 * min);
  const review = make();
  advance(min);
  await review.observe(active);
  advance(2 * min);
  const result = await review.read();
  assert.equal(result.totalSeconds, 120);
  assert.equal(result.sessions[0].end, 'running');
  assert.equal(result.sessions[0].from, new Date(localMidnight + 9 * min).toISOString());
  const earlier = await review.read('2026-11-15');
  assert.equal(earlier.sessions.length, 0);
  assert.equal(earlier.partial, true);
  assert.equal(earlier.suggestion, null);
});

test('a changed source while offline never fills an unknown tail from the planned timer', async t => {
  const { start, loader, advance, file, review, make } = await setup(t, localMidnight);
  await start();
  advance(3 * min);
  await review.observe(await loader.load());
  advance(3 * min);
  await writeFile(file, JSON.stringify(source));
  advance(30 * min);
  const recovered = make();
  await recovered.observe(await loader.load());
  const result = await recovered.read();
  assert.equal(result.totalSeconds, 180);
  assert.equal(result.sessions[0].end, 'unobserved');
});

test('retains a day-scoped projection of confirmed observations and a grounded next action', async t => {
  const { review } = await setup(t, localMidnight + min);
  const first = new Date(localMidnight).toISOString();
  const rows = [
    { id: 'y', at: new Date(localMidnight - 1).toISOString(), summary: '昨天' },
    { id: 'a', at: first, summary: '两页草稿已确认。', nextStep: '校对第二页。', rawImage: 'PRIVATE-IMAGE' },
    { id: 'future', at: new Date(localMidnight + 2 * min).toISOString(), summary: '未来' },
  ];
  const result = await review.read(undefined, 'Asia/Shanghai', rows);
  assert.deepEqual(result.observations, [{ id: 'a', at: first, source:'manual', summary: '两页草稿已确认。', nextStep: '校对第二页。' }]);
  assert.equal(result.suggestion.action, '校对第二页。');
  assert.ok(result.suggestion.evidence.includes('两页草稿'));
  assert.ok(result.summary.includes('确认'));
  const automatic = await review.read(undefined, 'Asia/Shanghai', [{ id:'auto', at:first, source:'automatic', summary:'屏幕显示新批注。', nextStep:'核对批注。' }]);
  assert.equal(automatic.observations[0].source, 'automatic');
  assert.match(automatic.summary, /最近一次自动记录/);
  assert.doesNotMatch(automatic.suggestion.evidence, /确认/);
  assert.equal(JSON.stringify(result).includes('PRIVATE-IMAGE'), false);
  assert.equal(result.totalSeconds, 0);
});

test('journal is bounded in time and records a revisable, optimistic experiment with conflict-safe saves', async t => {
  const { start, review, make, advance } = await setup(t, localMidnight);
  await start();
  const req = { date: '2026-11-17', plan: '先写三条结论', revision: 'none' };
  const changes = await Promise.allSettled([review.setExperiment(req), review.setExperiment({ ...req, plan: '只写一条' })]);
  assert.deepEqual(changes.map(r => r.status), ['fulfilled', 'rejected']);
  assert.equal(changes[1].reason.status, 409);
  const recorded = (await make().read(req.date)).experiment;
  advance(24 * 60 * min);
  assert.equal((await review.read()).previousExperimentDate, req.date);
  const next = await review.setExperiment({ ...req, revision: recorded.revision, outcome: '写完两条，第三条移到明天' });
  assert.notEqual(next.revision, recorded.revision);
  assert.deepEqual((await make().read(req.date)).experiment, next);
  assert.equal((await review.read()).previousExperimentDate, null);
  await assert.rejects(review.setExperiment({ ...req, plan: ' ' }), e => e.status === 400);
  await assert.rejects(review.read('2026-02-31'), e => e.status === 400);
  await assert.rejects(review.read('2027-01-01'), e => e.status === 400);
  advance(91 * 24 * 60 * min);
  await review.observe({ ...source, focus: null });
  const pruned = await review.read(req.date);
  assert.equal(pruned.sessions.length, 0);
  assert.equal(pruned.experiment, null);
});

test('pending plans stay discoverable across dates and restart, and a late outcome gets its own retention window', async t => {
  const day = 24 * 60 * min;
  const { review, make, advance } = await setup(t, Date.parse('2026-01-01T12:00:00+08:00'));
  const first = await review.setExperiment({ date: '2026-01-01', plan: '请编辑单独复听水声处', revision: 'none' });
  advance(day);
  const second = await review.setExperiment({ date: '2026-01-02', plan: '交付前核对文件名', revision: 'none' });
  advance(day);
  await review.setExperiment({ date: '2026-01-03', plan: '预留复核时间', outcome: '已试过，影响不大', revision: 'none' });
  const list = async (date) => (await make().read(date, 'Asia/Shanghai', [], true)).pendingExperiments;
  const previous = [{ date: second.date, plan: second.plan }, { date: first.date, plan: first.plan }];
  assert.deepEqual(await list('2026-01-03'), previous);
  assert.deepEqual(await list(second.date), previous.slice(1));
  assert.deepEqual(await list(first.date), []);
  const ordinary = await review.read();
  assert.equal(ordinary.previousExperimentDate, second.date);
  assert.equal(ordinary.pendingExperiments, undefined);
  assert.ok(!JSON.stringify(ordinary).includes(first.plan));

  advance(93 * day);
  const today = (await review.read()).today;
  await review.setExperiment({ date: today, plan: '写下要观察的变化', revision: 'none' });
  assert.deepEqual(await list(today), previous);
  assert.equal((await make().read('2026-01-03')).experiment, null);
  await assert.rejects(review.setExperiment({ date: '2025-12-31', plan: '新建旧日计划', revision: 'none' }), e => e.status === 400);
  const answered = await review.setExperiment({ ...first, outcome: '编辑确认原句听清了' });
  assert.equal(answered.reviewedOn, today);
  assert.deepEqual((await make().read(first.date)).experiment, answered);
  assert.deepEqual(await list(today), previous.slice(0, 1));
  await assert.rejects(review.setExperiment({ ...first, outcome: '另一窗口的旧修改' }), e => e.status === 409);
  advance(day);
  const edited = await review.setExperiment({ ...answered, plan: '编辑复听原句' });
  assert.equal(edited.reviewedOn, today);
  const updated = await review.setExperiment({ ...edited, outcome: '第二次复听也确认没有遮挡' });
  assert.equal(updated.reviewedOn, (await review.read()).today);
  advance(92 * day);
  assert.equal((await make().read(first.date)).experiment, null);
  assert.equal((await make().read(second.date)).experiment.plan, second.plan);
});

test('a journal with more than 92 open plans loads, and old outcomes use the original date', async t => {
  const at = Date.parse('2026-06-01T12:00:00Z');
  const { file, make } = await setup(t, at);
  const dateBefore = days => new Date(at - days * 24 * 60 * min).toISOString().slice(0, 10);
  const entry = (days, outcome = '') => ({ date: dateBefore(days), plan: '核对第 ' + days + ' 份校样', outcome, revision: String(days) });
  const pending = Array.from({ length: 96 }, (_, i) => entry(i + 3));
  const recent = entry(1, '已确认');
  const old = entry(160, '已记录');
  await writeFile(file + '.focus-review.json', JSON.stringify({ version: 1, since: at, sessions: [], experiments: [...pending, recent, old] }));
  const review = make();
  assert.equal((await review.read(undefined, 'UTC', [], true)).pendingExperiments.length, pending.length);
  assert.deepEqual((await review.read(recent.date)).experiment, recent);
  assert.equal((await review.read(old.date)).experiment, null);
  assert.deepEqual((await review.read(pending.at(-1).date)).experiment, pending.at(-1));
});

test('a corrupt record is preserved; an interrupted staging write can be safely retried', async t => {
  const { dir, file, loader, review, make } = await setup(t, localMidnight);
  const data = file + '.focus-review.json';
  await writeFile(data, '{"version":1,"since":"broken"}');
  const current = await loader.load();
  await assert.rejects(review.observe(current), e => e.status === 503);
  await assert.rejects(review.setExperiment({ date: '2026-11-17', plan: 'test', revision: 'none' }), e => e.status === 503);
  assert.equal(await readFile(data, 'utf8'), '{"version":1,"since":"broken"}');
  await rm(data);
  await writeFile(path.join(dir, '.' + path.basename(data) + '.tmp'), 'uncommitted');
  await review.setExperiment({ date: '2026-11-17', plan: '重新尝试', revision: 'none' });
  assert.equal((await make().read()).experiment.plan, '重新尝试');
  assert.deepEqual((await readdir(dir)).sort(), ['tasks.json', 'tasks.json.focus-review.json']);
});

test('foreground samples persist separately from timers, clip to the requested day and survive a restart', async t => {
  const { review, make } = await setup(t, localMidnight + min);
  await review.recordAppSpan('Editor', localMidnight - 3000, localMidnight + 1000);
  await review.recordAppSpan('Editor', localMidnight + 1000, localMidnight + 5000);
  await review.recordAppSpan('Browser', localMidnight + 10000, localMidnight + 16000);
  await review.recordAppSpan('Browser', localMidnight + 16000, localMidnight + 18000);
  await review.flushAppSpans();
  const next = make();
  const result = await next.read(undefined, 'Asia/Shanghai', [{ id: 'old', at: new Date(localMidnight + 20000).toISOString(),
    taskId: 'lab', appName: 'Reader', pageTitle: 'Example | alphaXiv', summary: 'A single screen observation.' }]);
  assert.deepEqual(result.appSessions.map(s => [s.appName, s.seconds]), [['Editor', 5], ['Browser', 8]]);
  assert.match(result.summary, /Browser.*8 秒/);
  assert.equal(result.observations[0].appName, 'Reader');
  assert.equal(result.observations[0].pageTitle, 'Example | alphaXiv');
  assert.equal(result.observations[0].taskId, 'lab');
  assert.equal(result.totalSeconds, 0);
  const previous = await next.read('2026-11-16');
  assert.deepEqual(previous.appSessions.map(s => [s.appName, s.seconds]), [['Editor', 3]]);
});

test('confirmed capture gaps survive a restart, stay separate across missing samples and never count as work', async t => {
  const { review, make } = await setup(t, localMidnight + 15_000);
  assert.equal((await review.read()).captureGaps, undefined);
  await review.recordCaptureGap('secure-input', localMidnight - 4000, localMidnight);
  await review.recordCaptureGap('secure-input', localMidnight, localMidnight + 2000);
  await review.recordCaptureGap('secure-input', localMidnight, localMidnight + 2000);
  await review.recordAppSpan('Browser', localMidnight + 3000, localMidnight + 8000);
  await review.recordCaptureGap('secure-input', localMidnight + 12_000, localMidnight + 20_000);
  await review.flushAppSpans();
  const recovered = make();
  const today = await recovered.read();
  assert.deepEqual(today.captureGaps.map(gap => [gap.reason, gap.seconds]), [['secure-input', 2], ['secure-input', 3]]);
  assert.deepEqual(today.appSessions.map(app => [app.appName, app.seconds]), [['Browser', 5]]);
  assert.deepEqual(today.observations, []);
  assert.equal(today.totalSeconds, 0);
  assert.deepEqual((await recovered.read('2026-11-16')).captureGaps.map(gap => gap.seconds), [4]);
});

function readForFeedback(store, date, timezone) {
  return store.read(date, timezone, [], 'experiment-feedback');
}

test('a plan reviewed after local midnight projects feedback on the actual review day and survives restart', async t => {
  const {review,make,advance}=await setup(t,Date.parse('2026-06-01T23:59:00+08:00'));
  const plan=await review.setExperiment({date:'2026-06-01',plan:'合成试法：发前并排核对中英文时间。',revision:'none'});
  assert.deepEqual((await readForFeedback(review)).experimentFeedbacks,[]);
  advance(2*min);
  const saved=await review.setExperiment({...plan,outcome:'合成反馈：并排核对时发现了时间差异。',reviewedOn:'2099-01-01'});
  assert.equal(saved.reviewedOn,'2026-06-02');
  const feedback={planDate:plan.date,reviewedOn:'2026-06-02',plan:plan.plan,outcome:saved.outcome};
  assert.deepEqual((await readForFeedback(make(), '2026-06-02')).experimentFeedbacks,[feedback]);
  assert.equal((await make().read('2026-06-02')).experiment,null);
  assert.deepEqual((await readForFeedback(make(), plan.date)).experimentFeedbacks,[]);
  await assert.rejects(review.setExperiment({...plan,outcome:'旧窗口反馈'}),error=>error.status===409);
  assert.deepEqual((await readForFeedback(make(), '2026-06-02')).experimentFeedbacks,[feedback]);
});

test('feedback uses the workbench UTC day when the same instant is already tomorrow in Shanghai', async t => {
  const {review,make,advance}=await setup(t,Date.parse('2026-06-01T15:59:00Z'));
  await review.observe({...source,timezone:'UTC',focus:null});
  const plan=await review.setExperiment({date:'2026-06-01',plan:'合成 UTC 计划',revision:'none'});
  advance(2*min);
  const saved=await review.setExperiment({...plan,outcome:'合成 UTC 反馈'});
  assert.equal(saved.reviewedOn,'2026-06-01');
  const current=await readForFeedback(make(), undefined, 'UTC');
  assert.equal(current.date,'2026-06-01');assert.equal(current.experimentFeedbacks[0].reviewedOn,current.date);
});

test('unknown legacy feedback dates stay unknown across plan edits instead of becoming the plan day or today', async t => {
  const at=Date.parse('2026-06-02T12:00:00+08:00');
  const {file,make}=await setup(t,at);
  const legacy={date:'2026-06-01',plan:'旧计划',outcome:'旧反馈，实际日期未知',revision:'legacy'};
  await writeFile(file+'.focus-review.json',JSON.stringify({version:1,since:at,sessions:[],experiments:[legacy]}));
  const review=make();
  assert.deepEqual((await readForFeedback(review)).experimentFeedbacks,[]);
  assert.deepEqual((await readForFeedback(review, legacy.date)).experimentFeedbacks,[]);
  const edited=await review.setExperiment({...legacy,plan:'现存计划已修改'});
  assert.equal(edited.reviewedOn,undefined);
  assert.deepEqual((await readForFeedback(make())).experimentFeedbacks,[]);
  const dated=await review.setExperiment({...edited,outcome:'今天补充的新反馈'});
  assert.equal(dated.reviewedOn,'2026-06-02');
  assert.deepEqual((await readForFeedback(make())).experimentFeedbacks,[{planDate:legacy.date,reviewedOn:'2026-06-02',plan:edited.plan,outcome:dated.outcome}]);
});

test('late feedback retains its own ninety-day window while the journal remains a latest-value ledger', async t => {
  const day=24*60*min;
  const {review,make,advance}=await setup(t,Date.parse('2026-01-01T12:00:00+08:00'));
  const plan=await review.setExperiment({date:'2026-01-01',plan:'合成长期待复查计划',revision:'none'});
  advance(100*day);
  const feedbackDay=(await review.read()).today;
  const first=await review.setExperiment({...plan,outcome:'第一次反馈'});
  assert.equal(first.reviewedOn,feedbackDay);
  advance(day);
  const planEdit=await review.setExperiment({...first,plan:'后来修改的现存计划'});
  assert.equal(planEdit.reviewedOn,feedbackDay);
  assert.equal((await readForFeedback(make())).experimentFeedbacks.length,0);
  const revised=await review.setExperiment({...planEdit,outcome:'修订后的第二次反馈'});
  const revisedDay=(await review.read()).today;
  assert.equal(revised.reviewedOn,revisedDay);
  assert.deepEqual((await readForFeedback(make(), feedbackDay)).experimentFeedbacks,[]);
  assert.deepEqual((await readForFeedback(make(), revisedDay)).experimentFeedbacks,[{planDate:plan.date,reviewedOn:revisedDay,plan:planEdit.plan,outcome:revised.outcome}]);
  advance(89*day);
  assert.equal((await readForFeedback(make(), revisedDay)).experimentFeedbacks.length,1);
  advance(2*day);
  assert.deepEqual((await readForFeedback(make(), revisedDay)).experimentFeedbacks,[]);
  assert.equal((await make().read(plan.date)).experiment,null);
});

test('deleting a saved experiment removes its projected feedback as well', async t => {
  const {review,make}=await setup(t,localMidnight+min);
  const today=(await review.read()).today;
  const entry=await review.setExperiment({date:today,plan:'合成计划',outcome:'合成反馈',revision:'none'});
  assert.equal((await readForFeedback(make())).experimentFeedbacks.length,1);
  await review.removeExperiment(today,entry.revision);
  assert.deepEqual((await readForFeedback(make())).experimentFeedbacks,[]);
});

test('one feedback day can project several earlier plans separately, newest plan first', async t => {
  const {review,make,advance}=await setup(t,Date.parse('2026-06-01T12:00:00+08:00'));
  const day=24*60*min;
  const first=await review.setExperiment({date:'2026-06-01',plan:'第一份合成计划',revision:'none'});
  advance(day);
  const second=await review.setExperiment({date:'2026-06-02',plan:'第二份合成计划',revision:'none'});
  advance(day);
  await review.setExperiment({...first,outcome:'第一份反馈'});
  await review.setExperiment({...second,outcome:'第二份反馈'});
  assert.deepEqual((await readForFeedback(make())).experimentFeedbacks,[
    {planDate:second.date,reviewedOn:'2026-06-03',plan:second.plan,outcome:'第二份反馈'},
    {planDate:first.date,reviewedOn:'2026-06-03',plan:first.plan,outcome:'第一份反馈'},
  ]);
  assert.deepEqual((await readForFeedback(make(), second.date)).experimentFeedbacks,[]);
});
