import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckpointWriteError, CheckpointCapacityError, createCheckpointStore } from '../src/checkpoint-store.ts';
import { createDemoServer } from '../src/service.ts';
import { createForegroundRecorder } from '../src/foreground-recorder.ts';
import { WriteRequestError } from '../src/write-policy.ts';
import { createDocumentReader, documentFromText } from '../src/foreground-mac/document-reader.ts';

async function until(condition) {
  const deadline = Date.now() + 2500;
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for recorder state');
    await delay(3);
  }
}
const result = summary => ({ summary, nextStep: '', taskId: null, progress: null, completedParts: [] });
const frame = (page, image = page, app = 'Fixture Browser') => ({ pageKey: page, pageTitle: page, image, app });
const supported = async () => ({ supported: true, message: '' });

test('a permitted mixed desktop excerpt cannot inherit the foreground application, active task, conversation or document',async t=>{
  const rows=[],contexts=[];
  const lines=['三角桁架在荷载作用下达到静力平衡。','两个支点的反力可以用力矩平衡求得。'];
  const deviceFrame={...frame('visible-region','sample','Fixture Browser'),partial:true,
    crop:{x:400,y:100,width:450,height:280,windowWidth:1200,windowHeight:800},sourceScope:'visible-desktop',
    windowTitle:'隐藏的会话',document:{title:'无关文件'},visibleReply:{title:'无关会话'}};
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async()=>({capture:async()=>deviceFrame,close(){}}),readWebDocument:async()=>assert.fail('document reader called'),
    readVisibleReply:async()=>assert.fail('conversation lookup called'),
    analyze:async(_image,_signal,target,context)=>{
      assert.equal(target,undefined);contexts.push(context);
      return {...result('不受信的推测'),taskId:'current-task',nextStep:'发送',completedParts:['已完成'],
        activityEvidence:{kind:'reading',title:'可见画面摘录',titleSource:'fragment-label',readingSource:'visible-content',visibleLines:lines}};
    },save:async row=>{rows.push(row);}});
  t.after(()=>recorder.close());recorder.start('current-task');
  await until(()=>rows.length>0);
  const [row]=rows;
  assert.equal(contexts[0].sourceScope,'visible-desktop');
  assert.equal(row.sourceScope,'visible-desktop');assert.equal(row.appName,'桌面可见材料（应用未定）');
  assert.deepEqual(row.activityEvidence.visibleLines,lines);assert.equal(row.taskId,null);
  assert.equal(row.nextStep,'');assert.deepEqual(row.completedParts,[]);assert.equal(row.progress,null);
  assert.doesNotMatch(JSON.stringify(row),/Fixture Browser|current-task|发送|隐藏的会话|无关文件|不受信的推测/);
  assert.deepEqual([(await recorder.readStatus()).captureHealth.app,(await recorder.readStatus()).targetTaskId],['Fixture Browser','current-task']);
});

test('identical pixels and page key do not join a desktop excerpt to adjacent app-owned visits',async t=>{
  const rows=[],contexts=[];
  const regular={app:'Fixture Browser',pageKey:'shared',image:'same pixels',partial:true,
    crop:{x:400,y:100,width:450,height:280,windowWidth:1200,windowHeight:800}};
  let sample=regular;
  const evidence={kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',title:'画面摘录',
    visibleLines:['三角桁架在荷载作用下达到静力平衡。','两个支点的反力可以用力矩平衡求得。']};
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async()=>({capture:async()=>sample,close(){}}),
    analyze:async(_image,_signal,_target,context)=>{contexts.push(context);return {...result('力矩平衡'),activityEvidence:evidence};},
    save:async row=>{rows.push(row);}});
  t.after(()=>recorder.close());recorder.start();
  await until(()=>rows.length===1);
  sample={...regular,sourceScope:'visible-desktop'};
  await until(()=>rows.length===2);
  sample=regular;
  await until(()=>rows.length===3);
  assert.ok(contexts[0].screenVisitId);
  assert.equal(contexts[1].screenVisitId,undefined);
  assert.ok(contexts[2].screenVisitId);
  assert.notEqual(contexts[0].screenVisitId,contexts[2].screenVisitId);
  assert.deepEqual(rows.map(r=>r.appName),['Fixture Browser','桌面可见材料（应用未定）','Fixture Browser']);
});

test('unexpected helper exit reconnects once on the same session and explicit permission or menu stops never reconnect', async t => {
  const rows = [];
  let session, opens = 0, reads = 0;
  const recorder = createForegroundRecorder({platform:'darwin', support:supported, pollMs:3,
    open:async options => {
      opens++;
      session = options;
      return {capture:async () => {
        reads++;
        if (opens === 1 && reads === 2) {
          options.onStop('Socket closed','disconnected');
          throw new Error('Socket closed with a pending frame');
        }
        return frame('subject-' + opens);
      }, close() {}};
    }, analyze:async image => result(image), save:async row => { rows.push(row); }});
  t.after(() => recorder.close());
  recorder.start('active-task');
  await until(() => rows.length === 1);
  const started = (await recorder.readStatus()).sessionStartedAt;
  await until(() => rows.length === 2);
  const recovered = await recorder.readStatus();
  assert.equal(opens,2);
  assert.equal(recovered.sessionStartedAt,started);
  assert.equal(recovered.targetTaskId,'active-task');
  session.onStop('用户已从菜单停止','user');
  await until(async () => (await recorder.readStatus()).state === 'idle');
  assert.equal(opens,2);
  recorder.start('active-task');
  await until(() => opens === 3);
  session.onStop('系统已撤销录屏许可','error');
  await until(async () => (await recorder.readStatus()).state === 'error');
  assert.match((await recorder.readStatus()).message,/撤销录屏/);
  assert.equal(opens,3);
});

test('two consecutive unexpected exits report a failure without launching a third helper', async t => {
  let opens = 0;
  const recorder = createForegroundRecorder({platform:'darwin', support:supported, pollMs:2,
    open:async options => {
      opens++;
      return {capture:async () => { options.onStop('Socket closed','disconnected'); return null; }, close() {}};
    }, analyze:async () => assert.fail('No frame'), save:async () => assert.fail('No observation')});
  t.after(() => recorder.close());
  recorder.start();
  await until(async () => (await recorder.readStatus()).state === 'error');
  assert.equal(opens,2);
  assert.match((await recorder.readStatus()).message,/重复退出/);
});

test('scheduled partial captures pass one visit and each original time to the analyzer and durable checkpoint',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-sampled-frames-'));
  const store=createCheckpointStore(join(dir,'tasks.json'));
  let clock=Date.parse('2026-12-04T04:03:00.000Z'),image='first';
  const samples=[];
  const lines=['混合层厚度随潮汐周期变化。','混合层厚度也会受到径流影响。'];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,now:()=>clock,pollMs:3,samePageMs:0,
    open:async()=>({capture:async()=>({...frame('one-window',image,'Gemini'),partial:true}),close(){}}),
    analyze:async (pixels,_signal,_target,context)=>{
      samples.push(context);
      if (pixels==='first') return null;
      return {...result('根据连续画面识别混合层厚度'),activityEvidence:{kind:'reading',readingSource:'visible-content',
        title:'混合层厚度',titleSource:'excerpt-topic',visibleLines:lines,
        visibleFrames:samples.map(({capturedAt},i)=>({capturedAt,lines:[lines[i]]}))}};
    },save:store.add});
  t.after(async()=>{await recorder.close();await rm(dir,{recursive:true,force:true});});
  recorder.start();
  await until(()=>samples.length===1);
  clock+=4000;image='second';
  await until(async()=>(await recorder.readStatus()).savedCount===1);
  const [row]=(await createCheckpointStore(join(dir,'tasks.json')).read()).records;
  assert.equal(samples.length,2);
  assert.ok(samples.every(ctx=>ctx.screenVisitId===row.screenVisitId && ctx.partial && !ctx.pageTitle));
  assert.deepEqual(row.activityEvidence.visibleFrames.map(v=>v.capturedAt),samples.map(v=>v.capturedAt));
  assert.equal(row.capturedAt,new Date(clock).toISOString());assert.equal(row.taskId,null);
});

async function visitRecorder(t) {
  let clock=Date.parse('2026-12-03T01:00:00Z'),captures=0,current=frame('page-A','first','Browser');
  const rows=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,samePageMs:0,now:()=>clock,
    open:async()=>({capture:async()=>{captures++;return current;},close(){}}),
    analyze:async(image,_signal,target)=>({...result('画面显示独立正文 '+image),taskId:target ?? null,
      // Recognition cannot select a continuity identity.
      screenVisitId:'00000000-0000-4000-8000-000000000000',
      activityEvidence:{kind:'reading',readingSource:'visible-content',title:'能量转换原理',
        visibleLines:['输入能量通过系统转换为机械能','不同阶段的损耗分别列入平衡式']}}),
    save:async row=>{rows.push(row);}});
  t.after(()=>recorder.close());recorder.start();await until(()=>rows.length===1);
  return {recorder,rows,get current(){return current;},
    async witness(delta=4000,value=current){const before=captures;clock+=delta;current=value;await until(()=>captures>=before+2);},
    async content(delta=4000,fields={}){const before=rows.length;clock+=delta;current={...current,...fields,image:'body-'+clock+'-'+before};await until(()=>rows.length>before);return rows.at(-1);},
  };
}

test('a continuously witnessed 108 second page gets one locally generated visit across six independent facts',async t=>{
  const h=await visitRecorder(t),id=h.rows[0].screenVisitId;
  assert.match(id,/^[a-f\d-]{36}$/u);assert.notEqual(id,'00000000-0000-4000-8000-000000000000');
  let seconds=0;
  for(const next of [22,43,65,86,108]){
    while(next-seconds>8){await h.witness(8000);seconds+=8;}
    await h.content((next-seconds)*1000);seconds=next;
  }
  assert.equal(h.rows.length,6);assert.ok(h.rows.every(row=>row.screenVisitId===id));
  assert.ok(h.rows.every(row=>row.progress===null && !row.completedParts.length));
});

test('page/app switches, return visits, unavailable or protected pixels, policies and task changes rotate continuity',async t=>{
  const h=await visitRecorder(t),ids=[h.rows[0].screenVisitId];
  const take=async(delta,fields)=>{const row=await h.content(delta,fields);assert.ok(row.screenVisitId);ids.push(row.screenVisitId);};
  await take(4000,{pageKey:'page-B'});await take(4000,{pageKey:'page-A'});
  await take(4000,{app:'Other Browser'});await take(13000,{});
  for(const blocked of [null,{kind:'unavailable',reason:'secure-input'},{kind:'unavailable',reason:'screen-locked'},
    {kind:'app-only',app:'Other Browser',reason:'obscured'}]){
    const previous=h.current;await h.witness(4000,blocked);await h.witness(4000,previous);await take(4000,{});
  }
  await h.recorder.setCaptureMode('Other Browser','time-only');await h.witness();
  await h.recorder.setCaptureMode('Other Browser','detail');await take(4000,{});
  h.recorder.target('chosen-task');
  const owned=await h.content();assert.equal(owned.taskId,'chosen-task');assert.equal(owned.screenVisitId,undefined);
  h.recorder.target(null);await take(4000,{});
  await h.recorder.close();h.recorder.start();
  const before=h.rows.length;await until(()=>h.rows.length>before);ids.push(h.rows.at(-1).screenVisitId);
  assert.equal(new Set(ids).size,ids.length);
});

test('continuous capture without substantiated new body for over 25 minutes starts a new content visit',async t=>{
  const h=await visitRecorder(t),id=h.rows[0].screenVisitId;
  for(let i=0;i<126;i++)await h.witness(12000);
  const row=await h.content(1);assert.notEqual(row.screenVisitId,id);
});

test('document OCR selects the main slide heading and a viewer counter', async () => {
  const box = (text, x, y, height = 18) => ({ text, x, y, height });
  const window = { width:1000, height:700, boxes:[
    box('Page 4 of 19', 300, 410),
    box('Previous slide', 40, 145, 28),
    box('Parameter Estimation', 235, 183, 30),
    box('Slide 3 of 18', 10, 680),
  ] };
  const read = createDocumentReader(async () => window);
  const input = frame('6. Parameter Estimation (1).pptx', 'image', 'Microsoft PowerPoint');
  assert.deepEqual((await read(input)).document, {title:input.pageTitle, section:'Parameter Estimation', position:{page:3,total:18}});
  assert.equal((await read({...input, app:'Finder'})).document, undefined);
  const body = {width:1000, height:700, boxes:[box('2 / 3', 460, 456), box('95%', 520, 456)]};
  assert.equal(documentFromText('Statistics.pdf', false, body), undefined);
  body.boxes.push(box('5 / 18', 460, 100), box('90%', 520, 101));
  assert.deepEqual(documentFromText('Statistics.pdf', false, body)?.position, {page:5,total:18});
});

test('an observed slide page is saved promptly even while another frame waits on the model', async t => {
  let current = frame('Another tab'), releaseModel;
  const rows = [];
  const recorder = createForegroundRecorder({ platform:'darwin', support:supported, pollMs:4,
    open:async () => ({ capture:async () => current, close() {} }),
    analyze:async () => { await new Promise(resolve => { releaseModel = resolve; }); return result('Earlier tab'); },
    identifyDocument:async () => 'stats',
    save:async row => { rows.push(row); },
  });
  t.after(() => { releaseModel?.(); return recorder.close(); });
  recorder.start();
  await until(() => !!releaseModel);
  const title = '6. Parameter Estimation (1).pptx';
  current = { ...frame(title, 'slide 3', 'Microsoft PowerPoint'),
    document:{title, section:'Parameter Estimation', position:{page:3,total:18}} };
  await until(() => rows.length === 1);
  assert.equal(rows[0].taskId, 'stats');
  assert.deepEqual(rows[0].readingPosition, {page:3,total:18});
  assert.equal(rows[0].progress, null);
  assert.deepEqual(rows[0].completedParts, []);
  current = { ...current, image:'slide 4', document:{...current.document, position:{page:4,total:18}} };
  await until(() => rows.length === 2);
  assert.equal(rows[1].readingPosition.page, 4);
});

test('unmatched document metadata still allows an independent model observation', async t => {
  const rows = [];
  const title = 'Guide to Event Propagation.pdf';
  const recorder = createForegroundRecorder({ platform:'darwin', support:supported, pollMs:4,
    open:async () => ({capture:async () => ({...frame(title),document:{title,position:{page:1,total:3}}}),close() {}}),
    identifyDocument:async () => null,
    analyze:async () => ({...result('The page discusses event propagation.'),taskId:'semantic'}),
    save:async row => { rows.push(row); },
  });
  t.after(() => recorder.close());
  recorder.start();
  await until(() => rows.length === 1);
  assert.equal(rows[0].taskId,'semantic');
  assert.equal(rows[0].progress,null);
});

test('changing the task mid-inference uses capture-time context and identifies a fresh frame from the same window', async t => {
  let resolveFirst, current = frame('same'), closes = 0;
  const targets = [], saved = [];
  const recorder = createForegroundRecorder({ platform:'darwin', support:supported, pollMs:3, samePageMs:5,
    open:async () => ({capture:async () => current, close() { closes++; }}),
    analyze:async (image, signal, target) => {
      targets.push(target); if (targets.length === 1) await new Promise(ok => {resolveFirst = ok});
      return {...result(image),taskId:image === 'news' ? null : target};
    }, save:async r => { saved.push(r); } });
  t.after(() => { resolveFirst?.(); return recorder.close(); });
  assert.throws(() => recorder.target('t1'), {status:409});
  recorder.start('t1'); await until(() => !!resolveFirst);
  assert.equal(recorder.target('t2').observedTaskId, null); resolveFirst();
  await until(() => saved.length === 2);
  assert.deepEqual(saved.map(r=>r.taskId), ['t1','t2']);
  assert.equal((await recorder.readStatus()).observedTaskId,'t2');
  current = frame('news');
  await until(() => saved.length === 3);
  assert.equal((await recorder.readStatus()).observedTaskId,null);
  assert.ok((await recorder.readStatus()).observedAt);
  await recorder.close(); assert.equal(closes,1);
  assert.equal((await recorder.readStatus()).targetTaskId,null);
});

test('start is explicit and idempotent; tab, active app and within-page changes follow the foreground only', async t => {
  let current = frame('First tab'), stops = 0, starts = 0, menuStop;
  const analyzed = [], rows = [];
  const recorder = createForegroundRecorder({ platform: 'darwin', support: supported, pollMs: 4, samePageMs: 10,
    open: async ({ onStop }) => { starts++; menuStop = onStop; return { capture: async () => current, close: () => { stops++; } }; },
    analyze: async image => { analyzed.push(image); return result(image); }, save: async row => { rows.push(row); } });
  t.after(() => recorder.close());
  assert.equal((await recorder.readStatus()).state, 'idle');
  assert.equal(starts, 0);
  recorder.start(); recorder.start();
  await until(() => rows.length === 1);
  await delay(32);
  assert.deepEqual(analyzed, ['First tab']);
  current = frame('Second tab');
  await until(() => rows.length === 2);
  current = null;
  await delay(12);
  current = frame('Paper.pdf', 'Introduction', 'PDF Viewer');
  await until(() => rows.length === 3);
  current = frame('Paper.pdf', 'Method', 'PDF Viewer');
  await until(() => rows.length === 4);
  menuStop();
  await until(async () => (await recorder.readStatus()).state === 'idle');
  current = frame('After stopping');
  await delay(20);
  assert.equal(starts, 1); assert.equal(stops, 1);
  assert.deepEqual(rows.map(r => [r.appName, r.summary]), [
    ['Fixture Browser', 'First tab'], ['Fixture Browser', 'Second tab'], ['PDF Viewer', 'Introduction'], ['PDF Viewer', 'Method'],
  ]);
  for (const entry of rows) { assert.equal(entry.taskId, null); assert.equal(entry.source, 'automatic'); assert.equal(entry.image, undefined); }
  assert.equal((await recorder.readStatus()).savedCount, 4);
});

test('queued samples continue observing other apps while inference is slow and discard late results on stop', async t => {
  let current = frame('one'), captured, finish;
  const analyzed = [], saved = [];
  const recorder = createForegroundRecorder({ platform: 'win32', support: supported, pollMs: 3, samePageMs: 5,
    open: async () => ({ capture: async () => { captured = current.image; return current; }, close() {} }),
    analyze: async image => {
      analyzed.push(image);
      if (image === 'one' || image === 'end') await new Promise(resolve => { finish = resolve; });
      return result(image);
    }, save: async row => { saved.push(row.summary); } });
  t.after(() => { finish?.(); return recorder.close(); });
  recorder.start();
  await until(() => analyzed.length === 1);
  current = frame('two'); await until(() => captured === 'two');
  current = frame('three'); await until(() => captured === 'three');
  finish();
  await until(() => saved.length === 3);
  assert.deepEqual(saved, ['one', 'two', 'three']);
  current = frame('end'); await until(() => analyzed.at(-1) === 'end');
  recorder.stop(); recorder.stop(); finish();
  await recorder.close();
  assert.deepEqual(saved, ['one', 'two', 'three']);
});

test('a settled page turn within the same PDF skips the animation backoff, moving frames do not', async t => {
  let page = 'Introduction', index = 0;
  const summaries = [];
  const recorder = createForegroundRecorder({ platform: 'darwin', support: supported, pollMs: 4, samePageMs: 45_000,
    open: async () => ({ capture: async () => frame('paper.pdf', page || 'Animation ' + ++index), close() {} }),
    analyze: async image => result(image), save: async row => { summaries.push(row.summary); } });
  t.after(() => recorder.close());
  recorder.start();
  await until(() => summaries.length === 1);
  page = ''; await until(() => index >= 5);
  assert.deepEqual(summaries, ['Introduction']);
  page = 'Method'; await until(() => summaries.length === 2);
  assert.deepEqual(summaries, ['Introduction', 'Method']);
});

test('continuously scrolling chat samples changed text within the cross-frame window, with no extra reads for static pixels',async t=>{
  const start=Date.parse('2026-12-06T01:00:00Z');
  let tick=0,now=start,moving=true;
  const reads=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:2,now:()=>now,
    open:async()=>({capture:async()=>{now=start+tick++*4000;return frame('conversation',moving?'scroll '+tick:'settled','Gemini');},close(){}}),
    analyze:async(pixels,_signal,_target,ctx)=>{reads.push({pixels,time:Date.parse(ctx.capturedAt)});return result(pixels);},save:async()=>{}});
  t.after(()=>recorder.close());recorder.start();
  await until(()=>reads.length>=3);
  const observed=reads.slice(0,3).map(row=>row.time);
  assert.ok(observed[1]-observed[0]>=12_000 && observed[1]-observed[0]<=20_000);
  assert.ok(observed[2]-observed[1]>=12_000 && observed[2]-observed[1]<=20_000);
  moving=false;await until(()=>reads.some(row=>row.pixels==='settled'));
  const after=tick;await until(()=>tick>=after+15);
  assert.equal(reads.filter(row=>row.pixels==='settled').length,1);
});

test('model downtime leaves a labeled title record for each new page, without task credit', async t => {
  let current = frame('First page');
  let available = false;
  const saved = [];
  const recorder = createForegroundRecorder({ platform: 'linux', support: supported, pollMs: 3, samePageMs: 5,
    open: async () => ({ capture: async () => current, close() {} }),
    analyze: async () => {
      if (!available) throw new WriteRequestError(503, 'MODEL_UNAVAILABLE', 'offline');
      return { taskId: null, summary: 'A page is visible.', nextStep: '', progress: null };
    },
    save: async row => { saved.push(row); } });
  t.after(() => recorder.close());
  recorder.start();
  await until(() => saved.length === 1);
  current = frame('First page', 'changed pixels');
  await delay(25);
  assert.equal(saved.length, 1);
  current = frame('Second page');
  await until(() => saved.length === 2);
  assert.deepEqual(saved.map(r => r.pageTitle), ['First page', 'Second page']);
  assert.match(saved[0].summary, /前台页面标题为「First page」/);
  assert.ok(saved.every(r => r.detailSource === 'window-title' && !r.progress && r.taskId === null));
  assert.match((await recorder.readStatus()).message, /只记录窗口标题/);
  available = true;
  current = frame('Third page');
  await until(() => saved.length === 3);
  assert.equal((await recorder.readStatus()).message, '');
});

test('unsupported desktops and permission errors stay stopped; cancelling startup disposes its late helper', async () => {
  let allowed = false, late, closes = 0;
  const options = { platform: 'darwin', support: supported, analyze: async () => assert.fail(), save: async () => assert.fail() };
  const unavailable = createForegroundRecorder({ ...options, support: async () => ({ supported: false, message: 'Wayland' }),
    open: async () => assert.fail() });
  assert.equal((await unavailable.readStatus()).state, 'unavailable');
  unavailable.start();
  await until(async () => (await unavailable.readStatus()).state === 'unavailable');
  const recorder = createForegroundRecorder({ ...options, open: async () => {
    if (!allowed) throw new Error('需要屏幕录制授权');
    await new Promise(resolve => { late = resolve; });
    return { capture: async () => assert.fail(), close: () => { closes++; } };
  } });
  recorder.start();
  await until(async () => (await recorder.readStatus()).state === 'error');
  assert.match((await recorder.readStatus()).message, /授权/);
  allowed = true; recorder.start(); await until(() => late);
  assert.equal(recorder.stop().state, 'stopping'); late();
  await recorder.close();
  assert.equal(closes, 1); assert.equal((await recorder.readStatus()).state, 'idle');
});

test('same-app samples measure foreground intervals through deduplication, but never bridge sleep or lock', async t => {
  const frames = [[0,'A'],[4000,'A'],[8000,'B'],[12000,'B'],[16000,null],[20000,'B'],[24000,'B'],[120000,'B'],[124000,'B']];
  const spans = [];
  let at = 0;
  const recorder = createForegroundRecorder({ platform:'darwin', support:supported, pollMs:2, now:() => at,
    open:async () => ({ capture:async () => {
      const pair = frames.shift();
      if (!pair) return null;
      at = pair[0];
      return pair[1] ? frame(pair[1], 'same-pixels', pair[1]) : null;
    }, close() {} }),
    analyze:async () => result('Stable content'), save:async () => {},
    recordAppSpan:async (app, from, to) => { spans.push([app, from, to]); },
  });
  t.after(() => recorder.close()); recorder.start();
  await until(() => spans.length === 4);
  assert.deepEqual(spans, [['A',0,4000],['B',8000,12000],['B',20000,24000],['B',120000,124000]]);
});

test('a full checkpoint store keeps app and AI tracking live and retries the same page after space is freed', async t => {
  let now = 4_000, page = 'First', full = false, appThrough = 0, aiThrough = 0, attempts = 0;
  const saved = [];
  const recorder = createForegroundRecorder({
    platform: 'linux', support: supported, pollMs: 2, now: () => now,
    open: async () => ({ capture: async () => frame(page), close() {} }),
    analyze: async image => result(image),
    save: async row => {
      attempts++;
      if (full) throw new CheckpointCapacityError();
      saved.push(row.pageTitle);
    },
    recordAppSpan: async (_app, _from, to) => { appThrough = to; },
    monitorAi: async signal => {
      while (!signal.aborted) { aiThrough = now; await delay(2); }
    },
  });
  t.after(() => recorder.close());
  recorder.start();
  await until(() => saved.length === 1);
  full = true; page = 'Second'; now = 8_000;
  await until(async () => (await recorder.readStatus()).message.includes('未能完成记录周转'));
  now = 12_000;
  await until(() => appThrough === now && aiThrough === now);
  assert.equal((await recorder.readStatus()).state, 'recording');
  assert.equal(attempts, 2);
  assert.deepEqual(saved, ['First']);

  full = false; now = 68_000;
  await until(() => saved.length === 2);
  assert.deepEqual(saved, ['First', 'Second']);
  assert.equal((await recorder.readStatus()).message, '');
});

test('saves verified paper/page changes while another capture awaits the model, then adds a visible section', async t => {
  let current = frame('Unrelated app'), release, attempt = 0;
  const rows = [];
  const recorder = createForegroundRecorder({platform:'darwin', support:supported, pollMs:3,
    open:async () => ({capture:async () => current, close() {}}),
    analyze:async image => {
      if (image === 'Unrelated app') await new Promise(resolve => { release = resolve; });
      if (image === 'PDF2') return {...result('PDF'),taskId:'read',readingSection:'Background'};
      return result(image);
    },
    identifyPaper:async () => ({title:'Attention Is All You Need',taskId:'read'}),
    save:async row => {rows.push(row);},
    now:() => Date.UTC(2026,10,17,0,0,attempt++) });
  t.after(() => {release?.();return recorder.close();});
  recorder.start(); await until(() => !!release);
  const id='1706.03762';
  const show = (paper, image) => {
    current = {...frame('Chrome window',image,'Google Chrome'),paper};
  };
  show({id,view:'abstract',title:'Attention Is All You Need'},'abstract');
  await until(() => rows.length >= 1);
  show({id,view:'pdf',position:{page:1,total:15}},'PDF1');
  await until(() => rows.length >= 2);
  show({id,view:'pdf',position:{page:2,total:15}},'PDF2');
  await until(() => rows.length >= 3);
  assert.deepEqual(rows.map(row => [row.taskId,row.paper.id,row.paper.position?.page]),[
    ['read',id,undefined],['read',id,1],['read',id,2]]);
  const latest=(await recorder.readStatus()).lastSavedAt;
  release();
  await until(() => rows.some(row => row.readingSection === 'Background'));
  const status=await recorder.readStatus();
  assert.ok(status.lastSavedAt >= latest);
  assert.equal(status.observedTaskId,'read');
  assert.ok(rows.every(row => !row.completedParts?.length));
});

test('a verified PDF transition gains its content-based task without losing its known page', async t => {
  const title = 'A Study of Surface Temperatures';
  const page = {id:'2301.01234',title,view:'pdf',position:{page:3,total:14}};
  for (const [label,evidenceTitle,ambiguous,expected] of [
    ['same paper',title,false,'research'],
    ['different paper','An Unrelated Study',false,null],
    ['ambiguous named paper',title,true,null],
  ]) await t.test(label, async t => {
    const rows = [];
    let observations = 0;
    const recorder = createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
      open:async () => ({capture:async()=>({...frame(title,'Page three','Google Chrome'),paper:page}),close(){}}),
      identifyPaper:async () => ({title,taskId:null,ambiguous}),
      analyze:async () => {
        observations++;
        return {...result('Reading results'),taskId:'research',matchedReadingLine:'Trees cooled the streets during the hottest measurements.',activityEvidence:{kind:'reading',title:evidenceTitle}};
      },
      save:async row => {rows.push(row);}});
    t.after(()=>recorder.close());
    recorder.start();
    await until(()=>observations > 0 && rows.length >= (expected ? 2 : 1));
    await recorder.close();
    assert.equal(rows[0].taskId,null);
    assert.equal(rows.at(-1).taskId,expected);
    assert.deepEqual(rows.at(-1).paper.position,page.position);
    assert.equal(rows.at(-1).progress,null);
    assert.equal(rows.at(-1).summary.includes('Trees cooled'),Boolean(expected));
    if (expected) assert.deepEqual(rows.at(-1).readingPosition,page.position);
  });
});

test('offline paper metadata survives unreadable frames and terminal titles do not become paper visits', async t => {
  const id='1706.03762';
  let current = frame(id + '.pdf','terminal-pdf','Terminal');
  const rows = [];
  const recorder = createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async () => ({capture:async()=>current, close() {}}),
    analyze:async () => {throw new WriteRequestError(503,'MODEL_UNAVAILABLE','offline');},
    identifyPaper:async () => ({title:'Attention Is All You Need',taskId:'read'}),
    save:async row => {rows.push(row);} });
  t.after(() => recorder.close());
  recorder.start(); await until(() => rows.length === 1);
  assert.equal(rows[0].paper,undefined);
  assert.equal(rows[0].taskId,null);
  current = {...frame(id + '.pdf','page2','Google Chrome'),paper:{id,view:'pdf',position:{page:2,total:15}}};
  await until(() => rows.length === 2);
  await delay(20);
  assert.equal(rows.length,2);
  assert.deepEqual(rows[1].readingPosition,{page:2,total:15});
  assert.equal(rows[1].readingDocument,'Attention Is All You Need');
  const other='1810.04805';
  current = {...current, paper:{id:other,view:'pdf',title:'Second paper',position:{page:2,total:15}}};
  await until(() => rows.length === 3);
  assert.equal(rows[2].paper.id,other);
  assert.equal(rows[2].readingDocument,'Second paper');
});

test('the task and daily review retain the matched sentence and paper location, without storing unused passages or carrying them to the PDF', async t => {
  const title='Measuring the surface of a star', id='2101.02345';
  const passages=['An optical interferometer samples several baselines during the observation.',
    'The apparent diameter was estimated from changes in fringe visibility.'];
  let current={...frame(title,'abstract','Google Chrome'),paper:{id,title,view:'abstract'}};
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-paper-quote-')), file=join(dir,'tasks.json');
  const today=new Date().toISOString().slice(0,10);
  await writeFile(file,JSON.stringify({date:today,timezone:'UTC',tasks:[{id:'stars',title:'测量恒星直径',status:'todo',due_at:null}]}));
  const store=createCheckpointStore(file);
  const hub=createDemoServer({dataPath:file,distPath:dir});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  const get=async name=>(await fetch('http://127.0.0.1:'+hub.address().port+'/api/v1/'+name)).json();
  const contexts=[], rows=[], reads=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async()=>({capture:async()=>current,close(){}}),
    identifyPaper:async()=>({taskId:null,title}),
    readWebDocument:async f=>{reads.push(f.paper?.view);return {title,source:'arxiv',passages};},
    analyze:async(_image,_signal,_target,ctx)=>{
      contexts.push(ctx.visibleDocument);
      return {...result('Visible material'),taskId:'stars',matchedReadingLine:ctx.visibleDocument?.passages?.[1],activityEvidence:{kind:'reading',title}};
    }, save:async row=>{await store.add(row);rows.push(row);}});
  t.after(()=>recorder.close());
  recorder.start();
  await until(()=>contexts.length>0 && rows.some(r=>r.taskId==='stars'));
  assert.deepEqual(contexts[0].passages,passages);
  const expected='正在查看《'+title+'》的摘要页。正文提到“'+passages[1]+'”。';
  assert.equal(rows[0].summary,'正在查看《'+title+'》的摘要页。');
  assert.equal((await get('project-progress')).statuses.find(s=>s.taskId==='stars').latestObservation.summary,expected);
  assert.ok((await get('focus-review?date='+today)).observations.some(r=>r.taskId==='stars' && r.summary===expected));
  assert.doesNotMatch(await readFile(file+'.checkpoints.json','utf8'),/matchedReadingLine|passages|interferometer/);
  current={...frame(title,'pdf','Google Chrome'),paper:{id,title,view:'pdf',position:{page:2,total:8}}};
  await until(()=>contexts.length>1 && rows.some(r=>r.paper?.view==='pdf' && r.taskId==='stars'));
  assert.equal(contexts.at(-1).passages,undefined);
  assert.deepEqual(reads,['abstract']);
  assert.doesNotMatch(rows.at(-1).summary,/fringe visibility/);
  assert.match(rows.at(-1).summary,/第 2 页，共 8 页/);
});


test('same-window unplanned evidence changes save even if the description is unchanged', async t => {
  let items=['Question 1'], answered=[];
  const saved=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,samePageMs:5,
    open:async()=>({capture:async()=>frame('assignment',items.join(',')+answered.join(',')),close(){}}),
    analyze:async()=>({...result('查看作业'),activityEvidence:{kind:'work',title:'Worksheet',completedItems:[...items],...(answered.length ? {answeredItems:answered} : {})}}),
    save:async row=>{saved.push(row)}});
  t.after(()=>recorder.close());
  recorder.start();
  await until(()=>saved.length===1);
  items=['Question 1','Question 2'];
  await until(()=>saved.length===2);
  items=['Question 2','Question 1'];
  await delay(40);
  assert.equal(saved.length,2);
  assert.deepEqual(saved[1].activityEvidence.completedItems,['Question 1','Question 2']);
  assert.equal(saved[1].taskId,null);
  answered=['Question 5'];
  await until(()=>saved.length===3);assert.deepEqual(saved[2].activityEvidence.answeredItems,answered);
});

test('attributes a visible crop, accounts for an obscured lesson or a private app without content, and resumes on return', async t => {
  const course = {...frame('hidden title', 'visible standard error', 'ChatGPT'), partial:true,
    document:{title:'hidden textbook'}, paper:{id:'2101.02345',title:'hidden paper',view:'abstract'}};
  let current = course, clock = 1_000;
  const rows = [], spans = [], analyzed = [];
  const recorder = createForegroundRecorder({platform:'darwin', support:supported, now:()=>clock, pollMs:3,
    open:async () => ({capture:async () => {clock += 4_000; return current;}, close(){}}),
    readVisibleReply:() => assert.fail('a crop cannot authorize a browser DOM request'),
    readWebDocument:() => assert.fail('a crop cannot use a hidden web page'),
    analyze:async (image, _signal, _target, context) => {analyzed.push(context);return {...result(image),taskId:'stats'};},
    save:async row => {rows.push(row);}, recordAppSpan:async (app, from, to) => {spans.push({app,from,to});},
  });
  t.after(()=>recorder.close());
  recorder.start('stats');
  await until(()=>rows.length === 1);
  const {screenVisitId,capturedAt,...context}=analyzed[0];
  assert.match(screenVisitId,/^[a-f\d-]{36}$/u);
  assert.equal(capturedAt,rows[0].capturedAt);
  assert.deepEqual(context,{appName:'ChatGPT',partial:true,webIdentityChecked:true});
  assert.equal(rows[0].pageTitle, undefined);
  assert.equal(rows[0].summary,'visible standard error');
  current = {kind:'app-only',app:'ChatGPT',reason:'obscured'};
  await until(async ()=>(await recorder.readStatus()).captureHealth?.reason === 'obscured');
  let status = await recorder.readStatus();
  assert.equal(status.observedTaskId,null);
  assert.equal(status.observedAt,null);
  assert.ok(status.captureHealth.lastContentAt < status.captureHealth.since);
  // A driver returning a full frame against the effective policy must still be rejected by the Hub.
  current = frame('private title','private text','WeChat');
  await until(()=>spans.some(span=>span.app === 'WeChat'));
  status = await recorder.readStatus();
  assert.equal(status.captureHealth.kind,'app-only');
  assert.equal(status.captureHealth.reason,'policy');
  assert.equal(rows.length,1);
  await recorder.setCaptureMode('微信','skip');
  await until(async ()=>(await recorder.readStatus()).captureHealth?.kind === 'unavailable');
  assert.equal((await recorder.readStatus()).captureHealth.app,undefined);
  current = course;
  await until(()=>rows.length === 2);
  assert.equal(rows[1].taskId,'stats');
  assert.ok(spans.some(span=>span.app === 'ChatGPT'));
  assert.equal((await recorder.readStatus()).observedTaskId,'stats');
});

test('a privacy change discards queued and in-flight evidence, including after the user enables detail again', async t => {
  let current = frame('page','private','Notes'), release;
  const rows = [];
  const recorder = createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async()=>({capture:async()=>current,close(){}}),
    analyze:async image=>{if (image === 'private') await new Promise(ok=>{release=ok;});return {...result(image),taskId:'t1'};},
    save:async row=>{rows.push(row);}});
  t.after(()=>{release?.(); return recorder.close();});
  recorder.start('t1');
  await until(()=>!!release);
  await recorder.setCaptureMode('Notes','skip');
  current = null;
  await recorder.setCaptureMode('Notes','detail');
  release();
  await delay(20);
  assert.deepEqual(rows,[]);
  assert.equal((await recorder.readStatus()).observedTaskId,null);
  current=frame('different','public','Reader');
  await until(()=>rows.length === 1);
  assert.equal(rows[0].summary,'public');
});

for (const reason of ['secure-input','screen-locked']) test(reason+' intervals require adjacent positive samples and recover without assigning a paper or an app to a gap', async t => {
  const protectedSample = {kind:'unavailable',reason};
  const paper = frame('Example paper.pdf', 'Reading Chapter 2', 'Fixture Reader');
  const sequence = [
    [1,protectedSample], [5,protectedSample], [9,null], [13,protectedSample],
    [29,protectedSample], [33,protectedSample], [37,{kind:'app-only',app:'WeChat',reason:'policy'}],
    [41,protectedSample], [45,paper], [49,paper], [53,protectedSample],
  ];
  const gaps = [], spans = [], rows = [];
  let clock = 0, index = 0, limit = 2;
  const recorder = createForegroundRecorder({platform:'darwin',support:supported,pollMs:2,now:()=>clock,
    open:async () => ({async capture(signal) {
      while (index === limit) await delay(2,undefined,{signal});
      const [seconds,sample] = sequence[index++];
      clock = seconds * 1000;
      return sample;
    },close(){}}),
    analyze:async image => ({...result(image),taskId:'reading'}),
    save:async row => {rows.push(row);},
    recordAppSpan:async (...span) => {spans.push(span);},
    recordCaptureGap:async (...span) => {gaps.push(span);},
  });
  t.after(()=>recorder.close());
  recorder.start('reading');
  await until(()=>gaps.length === 1);
  let status = await recorder.readStatus();
  assert.deepEqual(status.captureHealth,{kind:'unavailable',reason,since:new Date(1000).toISOString(),lastContentAt:null});
  assert.equal(status.observedTaskId,null);
  limit = 3;
  await until(async ()=>(await recorder.readStatus()).captureHealth.reason === undefined);
  assert.deepEqual(rows,[]);
  limit = 10;
  await until(()=>spans.length === 1 && rows.length === 1);
  assert.equal((await recorder.readStatus()).observedTaskId,'reading');
  assert.deepEqual(gaps,[[reason,1000,5000],[reason,29000,33000]]);
  assert.deepEqual(spans,[['Fixture Reader',45000,49000]]);
  limit++;
  await until(async ()=>(await recorder.readStatus()).captureHealth.reason === reason);
  await recorder.close();
  sequence.push([57,protectedSample], [61,protectedSample]);
  limit += 2;
  recorder.start('reading');
  await until(()=>gaps.length === 3);
  status = await recorder.readStatus();
  assert.deepEqual(gaps[2],[reason,57000,61000]);
  assert.equal(status.observedTaskId,null);
  assert.equal(status.captureHealth.lastContentAt,null);
  assert.equal(rows.length,1);
});

test('per-app privacy changes merge concurrently, survive a restart and reject malformed settings', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-recorder-preferences-')),dataPath=join(dir,'tasks.json');
  const servers=[];
  t.after(async()=>{
    for(const server of servers) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await rm(dir,{recursive:true,force:true});
  });
  async function start(){
    const hub=createDemoServer({dataPath,distPath:dir,recorderDriver:{support:supported}});
    hub.listen(0,'127.0.0.1');await once(hub,'listening');servers.push(hub);
    return 'http://127.0.0.1:'+hub.address().port+'/api/v1/recorder';
  }
  const url=await start(), post=(app,mode)=>fetch(url,{method:'POST',headers:{'content-type':'application/json',origin:new URL(url).origin},
    body:JSON.stringify({action:'set-capture-mode',app,mode})});
  assert.deepEqual((await (await fetch(url)).json()).captureRules,[{app:'微信',mode:'time-only'}]);
  assert.deepEqual((await Promise.all([post('Weixin','detail'), post('Notes','skip'),post('Safari','time-only')])).map(r=>r.status),[200,200,200]);
  assert.equal((await post('Notes','read')).status,400);
  const reloaded=await (await fetch(await start())).json();
  assert.deepEqual(Object.fromEntries(reloaded.captureRules.map(r=>[r.app,r.mode])),{微信:'detail',Notes:'skip',Safari:'time-only'});
  assert.equal((await post('Notes','detail')).status,200);
  assert.equal((await (await fetch(url)).json()).captureRules.find(r=>r.app === 'Notes'),undefined);
  await writeFile(dataPath+'.capture-preferences.json','invalid');
  assert.equal((await fetch(await start())).status,503);
});

test('cannot analyze or time an identity longer than its privacy rule, including compatibility expansion', async t => {
  const prefix='a'.repeat(60);
  const apps=[prefix+'x',prefix+'x','ﬃ'.repeat(21),'ﬃ'.repeat(21),'\u3000','Private\u200DApp'];
  let index=0;
  const rows=[], spans=[];
  const recorder=createForegroundRecorder({platform:'win32',support:supported,pollMs:2,now:()=>index*4_000,
    open:async()=>({capture:async()=>{const app=apps[index++];return app ? frame('secret title','secret bytes',app) : null;},close(){}}),
    analyze:async()=>assert.fail('unrepresentable app must be dropped before analysis'),
    save:async row=>{rows.push(row);},recordAppSpan:async (...span)=>{spans.push(span);}});
  t.after(()=>recorder.close());
  await recorder.setCaptureMode(prefix,'skip');
  recorder.start();
  await until(()=>index>=apps.length);
  assert.equal((await recorder.readStatus()).captureHealth.kind,'unavailable');
  assert.deepEqual(rows,[]);
  assert.deepEqual(spans,[]);
});

test('unverified partial crops retain frontmost time without checkpoints and the next distinct frame can be saved',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'focusdesk-partial-checkpoints-'));
  const store=createCheckpointStore(join(directory,'tasks.json'));
  let image='blank 1', clock=1000;
  const seen=[], spans=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,samePageMs:10,
    now:()=>clock,open:async()=>({capture:async()=>{clock+=2000;return {...frame('same page',image),partial:true,
      crop:{x:0,y:0,width:image==='named article'?800:130,height:800,windowWidth:1200,windowHeight:800}};},close(){}}),
    analyze:async (pixels,_signal,_target,_context,skipped)=>{
      seen.push(pixels);
      if (pixels==='named article') return result('看到了文章题名');
      skipped('chat-layout');
      return null;
    },
    save:store.add,recordAppSpan:async(app,from,to)=>spans.push({app,from,to})});
  t.after(async()=>{await recorder.close();await rm(directory,{recursive:true,force:true});});
  recorder.start();
  await until(()=>seen.length===1);
  image='blank 2';await until(()=>seen.includes('blank 2') && spans.length>1);
  assert.equal((await store.history()).capacity.used,0);
  const active=await recorder.readStatus();assert.equal(active.state,'recording');assert.equal(active.savedCount,0);
  assert.equal(active.captureHealth.frameArea,'edge');
  assert.equal(active.recognitionSkip.reason,'chat-layout');
  assert.equal(active.recognitionSkip.partial,true);
  image='named article';await until(async()=>(await recorder.readStatus()).savedCount===1);
  assert.equal((await recorder.readStatus()).recognitionSkip,undefined);
  assert.equal((await recorder.readStatus()).captureHealth.frameArea,'crop');
  assert.equal((await store.read()).records[0].summary,'看到了文章题名');
  assert.ok(spans.every(span=>span.app==='Fixture Browser' && span.to>span.from));
});

test('a verified document stays in the timeline if the model abstains or returns only a weaker text sighting', async t => {
  const doc = {title:'A Field Guide to River Deltas',section:'Tidal currents'};
  for (const analysis of [null,{...result('A line of screen text'),activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'Currents'}}]) {
    const rows = [];
    const recorder = createForegroundRecorder({platform:'darwin',support:supported,pollMs:4,
      open:async()=>({capture:async()=>frame('Browser'),close(){}}),
      readWebDocument:async()=>doc,identifyDocument:async()=>null,analyze:async()=>analysis,
      save:async row=>{rows.push(row);}});
    t.after(()=>recorder.close());
    recorder.start();
    await until(()=>rows.length>0);
    assert.deepEqual(rows[0].activityEvidence,{kind:'reading',title:doc.title,section:doc.section});
    assert.equal(rows[0].taskId,null);
    await recorder.close();
  }
});

test('a static partial page gets one delayed retry after an empty recognition; permanent blank pixels never become an activity', async t => {
  let clock=0, captures=0;
  let pixels='material';
  const examined=[],saved=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,now:()=>clock,
    open:async()=>({capture:async()=>{captures++;return {...frame('one page',pixels),partial:true};},close(){}}),
    analyze:async image=>{
      examined.push({image,at:clock});
      return image==='material' && examined.filter(x=>x.image===image).length===2 ? result('A verified heading') : null;
    },save:async row=>{saved.push(row);}});
  t.after(()=>recorder.close());recorder.start();
  const advance=async time=>{const before=captures;clock=time;await until(()=>captures>=before+2);};
  await until(()=>examined.length===1);
  await advance(59_999);
  assert.equal(examined.length,1);
  await advance(60_000);
  await until(()=>saved.length===1);
  await advance(180_000);
  assert.equal(examined.length,2);
  pixels='blank';
  await advance(184_000);
  await until(()=>examined.length===3);
  await advance(244_001);
  await until(()=>examined.length===4);
  await advance(420_000);
  assert.deepEqual(examined.map(x=>x.image),['material','material','blank','blank']);
  assert.equal(saved.length,1);
});

test('a stale empty result cannot schedule a retry after assignment, foreground, or privacy changes',async t=>{
  let clock=0,captures=0,page='first',releaseFirst;
  const seen=[],saved=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,now:()=>clock,
    open:async()=>({capture:async()=>{captures++;return page?{...frame(page,page,'Browser'),partial:true}:null;},close(){}}),
    analyze:async(image,_signal,target)=>{
      seen.push([image,target]);
      if(seen.length===1) {await new Promise(done=>{releaseFirst=done;});return null;}
      return result('Verified current page');
    },save:async row=>{saved.push(row);}});
  t.after(async()=>{releaseFirst?.();await recorder.close();});recorder.start('old');
  const advance=async time=>{const before=captures;clock=time;await until(()=>captures>=before+2);};
  await until(()=>!!releaseFirst);
  recorder.target('new');await advance(5_000);
  page='';await advance(9_000);
  page='second';await advance(14_000);
  releaseFirst();await until(()=>saved.length>=1);
  await advance(80_000);
  assert.deepEqual(seen,[['first','old'],['first','new'],['second','new']]);
  assert.ok(saved.every(row=>row.summary==='Verified current page'));
});

test('a time-only policy cancels a pending crop retry and restoring detail starts a fresh budget',async t=>{
  let clock=0,captures=0;
  const attempts=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,now:()=>clock,
    open:async()=>({capture:async()=>{captures++;return {...frame('page','unchanged','Browser'),partial:true};},close(){}}),
    analyze:async()=>{attempts.push(clock);return null;},save:async()=>assert.fail('blank pixels have no activity')});
  t.after(()=>recorder.close());recorder.start();
  const advance=async time=>{const before=captures;clock=time;await until(()=>captures>=before+2);};
  await until(()=>attempts.length===1);
  await recorder.setCaptureMode('Browser','time-only');
  await advance(70_000);
  assert.deepEqual(attempts,[0]);
  await recorder.setCaptureMode('Browser','detail');
  await until(()=>attempts.length===2);
  await advance(120_000);
  assert.deepEqual(attempts,[0,70_000]);
  await advance(130_001);
  assert.deepEqual(attempts,[0,70_000,130_001]);
  await recorder.close();
  clock=250_000;
  assert.equal((await recorder.readStatus()).state,'idle');
  assert.equal(attempts.length,3);
});

test('three consecutive frame timeouts reconnect once and preserve the active task, rules and AI listener',async t=>{
  let opens=0,closes=0,listeners=0;
  const rows=[],gaps=[],spans=[],seenRules=[];
  const timeout={kind:'unavailable',reason:'window-timeout'};
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:2,
    open:async()=>{const connection=++opens;return {
      async capture(_signal,rules){seenRules.push(rules);return connection===1?timeout:frame('recovered','recovered frame');},
      async close(){closes++;},
    };},analyze:async(_image,_signal,taskId)=>({...result('Recovered current window'),taskId}),
    save:async row=>{rows.push(row);},recordAppSpan:async(...args)=>{spans.push(args);},recordCaptureGap:async(...args)=>{gaps.push(args);},
    monitorAi:async signal=>{listeners++;await once(signal,'abort');},
  });
  t.after(()=>recorder.close());recorder.start('chosen-task');
  await until(async()=>(await recorder.readStatus()).captureHealth?.reason==='window-timeout');
  const start=(await recorder.readStatus()).sessionStartedAt;
  await until(()=>rows.length>0);
  const current=await recorder.readStatus();
  assert.equal(current.sessionStartedAt,start);assert.equal(current.state,'recording');assert.equal(current.targetTaskId,'chosen-task');
  assert.equal(current.captureHealth.kind,'content');assert.equal(opens,2);assert.equal(closes,1);assert.equal(listeners,1);
  assert.equal(rows.length,1);assert.equal(rows[0].taskId,'chosen-task');assert.deepEqual(gaps,[]);
  assert(seenRules.every(r=>r===seenRules[0]));assert(spans.every(([name])=>name==='Fixture Browser'));
  await recorder.close();assert.equal(closes,2);assert.equal(opens,2);
});

test('a manual stop during reconnection cannot relaunch the helper or produce new observations',async t=>{
  const closing=Promise.withResolvers(),release=Promise.withResolvers();let opens=0;
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:2,
    open:async()=>{opens++;return {capture:async()=>({kind:'unavailable',reason:'window-timeout'}),
      close:async()=>{closing.resolve();await release.promise;}};},
    analyze:async()=>assert.fail('no valid sample'),save:async()=>assert.fail('no observation'),
  });
  t.after(()=>recorder.close());recorder.start('chosen');await closing.promise;
  recorder.stop();release.resolve();await recorder.close();assert.equal(opens,1);
  assert.equal((await recorder.readStatus()).state,'idle');
});

test('a malformed automatic candidate is diagnosed and skipped while a later valid sample still saves',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'focusdesk-invalid-observation-')),path=join(directory,'tasks.json');
  await writeFile(path,JSON.stringify({date:'2026-12-03',timezone:'UTC',tasks:[]}));
  const store=createCheckpointStore(path),warnings=[],oldWarn=console.warn;
  console.warn=(...args)=>warnings.push(args.join(' '));
  let current={...frame('bad','bad','Fixture Browser'),partial:true};
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async()=>({capture:async()=>current,close(){}}),
    analyze:async image=>image==='bad'?{...result('Fixture body must not appear in logs'),activityEvidence:{kind:'reading',readingSource:'visible-content',
      title:'Duplicate observed topic',visibleLines:['Duplicate observed topic.','Another distinct source phrase.']}}:result('Valid following image'),
    save:async row=>{await store.add(row);}});
  t.after(async()=>{await recorder.close();console.warn=oldWarn;await rm(directory,{recursive:true,force:true});});
  recorder.start();
  await until(async()=>(await recorder.readStatus()).recognitionSkip?.reason==='unverified-content');
  let status=await recorder.readStatus();
  assert.equal(status.state,'recording');assert.equal(status.savedCount,0);assert.equal((await store.read()).records.length,0);
  assert.match(warnings.join(' '),/Skipped invalid automatic observation/);
  assert.doesNotMatch(warnings.join(' '),/Fixture body|Duplicate observed topic/);
  current={...frame('good','good','Fixture Browser'),partial:true};
  await until(async()=>(await recorder.readStatus()).savedCount===1);
  status=await recorder.readStatus();
  assert.equal(status.state,'recording');assert.equal(status.recognitionSkip,undefined);
  assert.equal((await store.read()).records[0].summary,'Valid following image');
});

test('automatic format recovery does not swallow corrupt history or permission/write failures',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'focusdesk-recorder-failure-')),path=join(directory,'tasks.json');
  await writeFile(path+'.checkpoints.json','corrupt historical file');
  const store=createCheckpointStore(path);
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const errors=[undefined,new CheckpointWriteError(Object.assign(new Error('permission fixture'),{code:'EACCES'}))];
  for (const error of errors) {
    const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
      open:async()=>({capture:async()=>({...frame('valid','valid','Fixture Browser'),partial:true}),close(){}}),
      analyze:async()=>result('Valid observation'),save:async row=>{if(error)throw error;await store.add(row);}});
    recorder.start();
    await until(async()=>(await recorder.readStatus()).state==='error');
    const status=await recorder.readStatus();
    assert.equal(status.savedCount,0);assert.equal(status.recognitionSkip,undefined);
    assert.match(status.message,error?/文件权限|磁盘/:/无法读取本机检查点/);
    await recorder.close();
  }
});

test('verified native metadata persists through normal recording and HTTP as an unassigned window title',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-native-title-')),dataPath=join(dir,'tasks.json');
  const clock=Date.parse('2026-12-06T04:00:00Z');
  await writeFile(dataPath,JSON.stringify({date:'2026-12-06',timezone:'UTC',tasks:[]}));
  let captures=0;
  const hub=createDemoServer({dataPath,distPath:dir,now:()=>clock,
    aiSourceFactory:()=>({poll:async()=>[],close(){}}),
    recorderDriver:{support:supported,pollMs:3,open:async()=>({close(){},capture:async()=>{
      captures++;return {kind:'app-only',app:'Gemini',reason:'obscured',pageKey:'a'.repeat(64),windowTitle:'Coastal sediment transport'};
    }})}});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+hub.address().port;
  const start=await fetch(base+'/api/v1/recorder',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({action:'start'})});
  assert.equal(start.status,200);
  await until(async()=>((await (await fetch(base+'/api/v1/recorder')).json()).savedCount===1));
  await until(()=>captures>5);
  const state=await (await fetch(base+'/api/v1/checkpoints')).json();
  assert.equal(state.records.length,1);
  const row=state.records[0];
  assert.equal(row.detailSource,'window-title');assert.equal(row.pageTitle,'Coastal sediment transport');
  assert.equal(row.taskId,null);assert.equal(row.progress,null);assert.deepEqual(row.completedParts,[]);
  assert.equal(row.activityEvidence,undefined);assert.equal(row.screenVisitId,undefined);
  assert.equal(row.summary,'Gemini 的前台窗口标题为「Coastal sediment transport」。');
  const disk=JSON.parse(await readFile(dataPath+'.checkpoints.json','utf8'));
  assert.ok(JSON.stringify(disk).includes(row.id));
  const review=await (await fetch(base+'/api/v1/focus-review?date=2026-12-06')).json();
  assert.ok(review.observations.some(item=>item.id===row.id && item.detailSource==='window-title'));
});

test('native titles are fallback only: body wins, crops cannot promote pageTitle, and accepted body suppresses later metadata',async t=>{
  const rows=[],contexts=[];let current={...frame('page','body','Gemini'),partial:true,windowTitle:'Coastal sediment transport'},calls=0;
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,samePageMs:0,
    open:async()=>({capture:async()=>current,close(){}}),
    analyze:async(_image,_signal,_target,context)=>{calls++;contexts.push(context);return current.image==='body'?result('Verified body sentence.'):null;},
    identifyDocument:async()=>assert.fail('native metadata cannot match a task'),save:async row=>rows.push(row)});
  t.after(()=>recorder.close());recorder.start('chosen-task');await until(()=>rows.length===1);
  assert.equal(rows[0].detailSource,undefined);assert.equal(contexts[0].pageTitle,undefined);
  current={kind:'app-only',app:'Gemini',reason:'obscured',pageKey:'page',windowTitle:'Coastal sediment transport'};
  await delay(20);assert.equal(rows.length,1);
  current={...frame('other','blank','Gemini'),partial:true,windowTitle:'Estuary circulation'};
  await until(()=>rows.length===2);assert.equal(rows[1].detailSource,'window-title');assert.equal(rows[1].taskId,null);
  current={...frame('legacy crop','blank','Gemini'),partial:true,pageTitle:'This hidden pageTitle is not metadata'};
  const before=calls;await until(()=>calls>before);await delay(15);assert.equal(rows.length,2);
});

test('native title fallback rejects private, generic, policy and stale results across protection, task and privacy boundaries',async t=>{
  const rows=[];let captures=0,current=null,resolveModel;
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,
    open:async()=>({capture:async()=>{captures++;return current;},close(){}}),
    analyze:async()=>{await new Promise(resolve=>resolveModel=resolve);return null;},save:async row=>rows.push(row)});
  t.after(()=>recorder.close());recorder.start();
  const title=(windowTitle,extra={})=>({kind:'app-only',app:'Gemini',reason:'obscured',pageKey:'b'.repeat(64),windowTitle,...extra});
  for (const sample of [title('someone@example.com'),title('Gemini'),title('New chat'),title('Private browsing'),title('12345'),title('https://example.org/public-paper'),
    title('Coastal sediment transport',{reason:'policy'}),{kind:'unavailable',reason:'screen-locked'},null]) {
    current=sample;const before=captures;await until(()=>captures>before+1);
  }
  assert.deepEqual(rows,[]);
  await recorder.setCaptureMode('Gemini','time-only');current=title('Coastal sediment transport');await delay(15);assert.deepEqual(rows,[]);
  await recorder.setCaptureMode('Gemini','skip');await delay(15);assert.deepEqual(rows,[]);
  await recorder.setCaptureMode('Gemini','detail');
  for (const boundary of ['lock','task','policy']) {
    resolveModel=undefined;current={...frame('pending-'+boundary,'blank','Gemini'),partial:true,windowTitle:'A verified title'};
    await until(()=>!!resolveModel);
    if(boundary==='lock'){current={kind:'unavailable',reason:'secure-input'};const before=captures;await until(()=>captures>before+1);}
    if(boundary==='task')recorder.target('new-task');
    if(boundary==='policy')await recorder.setCaptureMode('Gemini','time-only');
    current=null;
    resolveModel();await delay(20);assert.deepEqual(rows,[]);
    current=null;await delay(10);
  }
});

test('a native title never replaces a verified paper and an unchanged title-only frame retries its body',async t=>{
  let clock=Date.parse('2026-12-06T04:00:00Z'),available=false,calls=0;
  let current={...frame('paper','pixels','Fixture Browser'),windowTitle:'A confirmed paper',
    paper:{id:'2101.02345',title:'A confirmed paper',view:'pdf',position:{page:2,total:8}}};
  const rows=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:supported,pollMs:3,samePageMs:1000,now:()=>clock,
    open:async()=>({capture:async()=>current,close(){}}),analyze:async()=>{calls++;
      if(!available)throw new WriteRequestError(503,'MODEL_UNAVAILABLE','offline');return result('Verified body sentence.');},
    save:async row=>rows.push(row)});
  t.after(()=>recorder.close());recorder.start();await until(()=>rows.length===1);
  assert.equal(rows[0].paper.id,'2101.02345');assert.equal(rows[0].detailSource,undefined);
  current={...frame('plain','pixels','Gemini'),windowTitle:'Coastal sediment transport'};
  await until(()=>rows.length===2);assert.equal(rows[1].detailSource,'window-title');
  available=true;clock+=61000;await until(()=>rows.length===3);
  assert.equal(rows[2].summary,'Verified body sentence.');assert.equal(rows[2].detailSource,undefined);
  assert.ok(calls>=2);
});
