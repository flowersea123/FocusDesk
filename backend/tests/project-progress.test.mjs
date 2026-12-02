import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createDemoServer } from '../src/service.ts';
import { createProjectProgress } from '../src/project-progress.ts';
import { createCheckpointStore } from '../src/checkpoint-store.ts';

test('checkpoint evidence drives a pinned device view and unpin restores the daily overview', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-project-'));
  const dataPath = path.join(dir, 'tasks.json');
  const task = { id: 'paper', title: 'Read paper', status: 'todo', due_at: null };
  await writeFile(dataPath, JSON.stringify({date:'2026-11-16', timezone:'Asia/Shanghai', tasks:[task]}));
  const server = createDemoServer({ dataPath, distPath:dir });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, {recursive:true, force:true});
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const endpoint = origin + '/api/v1/project-progress';
  const display = () => fetch(origin + '/api/v1/display-snapshot').then(r=>r.json());
  const initial = await display();
  const write = (url, method, data) => fetch(url, { method, headers:{'Content-Type':'application/json', Origin:origin}, body: JSON.stringify(data) });
  const plan = { taskId:task.id, revision:'initial', action:'plan', sections:['Introduction','Method','Results','Discussion','Conclusion'] };
  const response = await write(endpoint,'PUT',plan);
  assert.equal(response.status,200);
  const before = await response.json();
  assert.equal(before.statuses[0].percent,0);
  assert.equal((await write(endpoint,'PUT',plan)).status,409);
  const checkpoint = { id:randomUUID(), taskId:'paper', capturedAt:'2026-11-16T01:00:00.000Z', summary:'Read two sections', nextStep:'Read Results', progress:null, completedParts:['Method','Introduction'] };
  assert.equal((await write(origin+'/api/v1/checkpoints','POST',checkpoint)).status,200);
  const pinned = await (await write(endpoint,'PUT',{taskId:'paper',action:'pin',revision:before.config.revision})).json();
  assert.equal(pinned.statuses[0].percent,40);
  const snapshot = await display();
  assert.deepEqual(await display(),snapshot);
  const labels = snapshot.commands.filter(c=>c[0]===1).map(c=>c[5]);
  for (const text of ['Introduction','Method']) assert.ok(labels.includes(text));
  assert.ok(!labels.some(text=>/\d+%/.test(text)));
  assert.ok(!labels.includes('Results'));
  const toggleStep = async (revision,section,done) => write(endpoint,'PUT',{taskId:'paper',action:'set-step',revision,section,done});
  let revision = pinned.config.revision;
  assert.equal((await toggleStep(revision,'Missing',true)).status,400);
  const checked = await (await toggleStep(revision,'Results',true)).json();
  assert.equal(checked.statuses[0].percent,60);
  assert.deepEqual(checked.config.plans[0].stepEdits,[{section:'Results',done:true}]);
  assert.ok(!checked.statuses[0].automaticParts.includes('Results'));
  assert.ok((await display()).commands.some(c=>c[0]===1 && c[5]==='Results'));
  assert.equal((await toggleStep(revision,'Results',false)).status,409);
  const reverted = await (await toggleStep(checked.config.revision,'Results',false)).json();
  assert.equal(reverted.statuses[0].percent,40);
  assert.equal(reverted.config.plans[0].stepEdits,undefined);
  const corrected = await (await toggleStep(reverted.config.revision,'Method',false)).json();
  assert.equal(corrected.statuses[0].percent,20);
  const recovered = await (await toggleStep(corrected.config.revision,'Method',true)).json();
  assert.equal(recovered.statuses[0].percent,40);
  revision = recovered.config.revision;
  async function recordReading(minute, details = {}) {
    const row = { ...checkpoint, id:randomUUID(), readingDocument:'Example Paper', readingSection:'Results',
      completedParts:[], summary:'Results is visible.', capturedAt:`2026-11-16T01:${minute}:00.000Z`, ...details };
    assert.equal((await write(origin + '/api/v1/checkpoints', 'POST', row)).status, 200);
    return display();
  }
  const section = await recordReading('01');
  assert.notEqual(section.revision, snapshot.revision);
  const sectionLabels = section.commands.filter(c=>c[0]===1).map(c=>c[5]);
  assert.ok(sectionLabels.includes('Section: Results'));
  assert.ok(!sectionLabels.some(text=>/\d+%/.test(text)));
  const page = await recordReading('02', { readingPosition:{page:6,total:12} });
  assert.notEqual(page.revision, section.revision);
  assert.ok(page.commands.some(c=>c[0]===1 && c[5]==='Page 6/12'));
  const repeated = await recordReading('03', { readingPosition:{page:6,total:12}, summary:'A different paragraph is visible.' });
  assert.deepEqual(repeated, page, 'new evidence at the same visible position keeps the device revision');
  const advanced = await recordReading('04', { readingPosition:{page:7,total:12} });
  assert.notEqual(advanced.revision, page.revision);
  assert.ok(advanced.commands.some(c=>c[0]===1 && c[5]==='Page 7/12'));
  assert.equal((await (await fetch(endpoint)).json()).statuses[0].percent, 40);
  assert.equal((await write(endpoint,'PUT',{taskId:'paper',action:'unpin',revision})).status,200);
  assert.deepEqual(await display(), initial);
  const config = (await (await fetch(endpoint)).json()).config;
  const sections = Array.from({ length: 24 }, (_, i) => '文'.repeat(60) + i);
  assert.ok(Buffer.byteLength(JSON.stringify(sections)) > 4096);
  assert.equal((await write(endpoint, 'PUT', { ...plan, sections, revision: config.revision })).status, 200);
});

test('replays paper-window visits for a matching reading task without inventing completion or time spent', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-paper-visits-'));
  const dataPath = path.join(dir, 'tasks.json');
  const reading = { id:'papers', title:'读论文，整理出一个脉络，思维导图，ppt', status:'todo', due_at:null };
  const saveTasks = tasks => writeFile(dataPath, JSON.stringify({date:'2026-11-13', timezone:'Asia/Shanghai', tasks}));
  await saveTasks([reading]);
  const paper = 'Revisiting How People Resume Interrupted Tasks';
  const capture = (when, title) => ({
    id:randomUUID(), source:'automatic', taskId:null, appName:'Google Chrome', detailSource:'window-title',
    capturedAt:when, pageTitle:title + ' | alphaXiv', summary:'窗口标题', nextStep:'', progress:null,
  });
  const evidence = JSON.stringify({version:1, records:[
    capture('2026-11-16T15:59:00.000Z', paper), // Yesterday in Shanghai.
    capture('2026-11-16T16:01:00.000Z', paper), // Today in Shanghai.
    capture('2026-11-17T02:43:05.000Z', paper),
    capture('2026-11-17T02:43:55.000Z', paper),
    capture('2026-11-17T02:44:00.000Z', '搜索'),
    capture('2026-11-17T02:44:10.000Z', 'Author Profile'),
    capture('2026-11-17T03:00:00.000Z', 'Search results for a paper on activity'),
    capture('2026-11-17T09:00:00.000Z', paper), // Future record relative to the Hub clock.
  ]});
  const history = dataPath + '.checkpoints.json';
  await writeFile(history, evidence);
  const server = createDemoServer({dataPath, distPath:dir, now:()=>Date.parse('2026-11-17T06:00:00Z')});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/v1/project-progress';
  const statuses = async () => {
    const result = await fetch(endpoint);
    assert.equal(result.status,200);
    return (await result.json()).statuses;
  };
  const [status] = await statuses();
  assert.deepEqual(status.paperVisits, {date:'2026-11-17',count:3,documents:1,minutes:[1,643],
    recent:[{title:paper,at:'2026-11-17T02:43:55.000Z'}]});
  assert.equal(status.percent,null);
  assert.equal(status.readingPosition,undefined);
  assert.deepEqual(status.completed,[]);
  // Once attributed, a previous visit belongs to its original task even if the available tasks change.
  const other = {...reading,id:'other',title:'Read academic papers'};
  await saveTasks([reading,other]);
  const [original,unmatched] = await statuses();
  assert.deepEqual(original.paperVisits,status.paperVisits);
  assert.equal(unmatched.paperVisits,undefined);
  assert.equal(await readFile(history,'utf8'),evidence);
  const checkpointUrl = endpoint.replace('project-progress','checkpoints');
  const fresh = capture('2026-11-17T03:30:00.000Z',paper);
  const post = await fetch(checkpointUrl,{method:'POST',headers:{Origin:new URL(checkpointUrl).origin,'Content-Type':'application/json'},body:JSON.stringify(fresh)});
  assert.equal(post.status,200);
  const updatedJournal = await readFile(history,'utf8');
  const observations = async () => (await (await fetch(checkpointUrl)).json()).records;
  assert.equal((await observations()).find(row=>row.id===fresh.id).taskId,null,'a new visit with two possible owners stays unassigned');
  await saveTasks([{...reading,title:'Finished course',status:'done'},{...other,title:'Read Interrupted Tasks'}]);
  const [generic,named] = await statuses();
  assert.deepEqual(generic.paperVisits,status.paperVisits);
  assert.equal(named.paperVisits.count,1);
  assert.equal(named.paperVisits.recent[0].at,fresh.capturedAt);
  const day = await (await fetch(endpoint.replace('project-progress','focus-review?date=2026-11-17'))).json();
  const record = day.observations.find(r=>r.at==='2026-11-17T02:43:55.000Z');
  assert.equal(record.taskId,reading.id);
  assert.equal(record.detailSource,'window-title');
  const work = day.workActivities.find(row=>row.title==='Finished course');
  assert.ok(work.events.some(event=>event.text==='打开《'+paper+'》'));
  assert.deepEqual(work.completedItems,[]);
  assert.equal(await readFile(history,'utf8'),updatedJournal);
});

test('task accomplishments survive retries, plan changes and restarts, and only explicit completions join the list', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-completed-'));
  const dataPath = path.join(dir, 'tasks.json');
  const task = {id:'stats', title:'复习 Applied Statistics', status:'todo', due_at:null};
  await writeFile(dataPath, JSON.stringify({date:'2026-11-17', timezone:'Asia/Shanghai', tasks:[task,{...task,id:'other',title:'Other'}]}));
  const seed = {id:randomUUID(),taskId:'stats',summary:'Observed',nextStep:'',capturedAt:'2026-11-17T03:00:00.000Z',source:'automatic',progress:null};
  const records = [
    {...seed, completedParts:['复习例题','课后题','2. Methods'], appName:'Editor'},
    {...seed, id:randomUUID(), source:'manual', completedParts:['方法']},
    {...seed, id:randomUUID(), readingDocument:'教材',readingSection:'第一章',readingPosition:{page:2,total:8}, appName:'Reader'},
    {...seed, id:randomUUID(), readingDocument:'教材',readingSection:'导言',readingConfirmed:true, appName:'Reader'},
    {...seed, id:randomUUID(),taskId:'other',completedParts:['Other only'], appName:'Editor'},
  ];
  await writeFile(dataPath + '.checkpoints.json',JSON.stringify({version:1,records}));
  await writeFile(dataPath + '.progress.json', JSON.stringify({revision:'old',pinned:null,plans:[{taskId:'stats',sections:['复习例题 | Examples']}] }));
  let server, origin;
  async function start() {
    server = createDemoServer({dataPath,distPath:dir});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
  await start();
  t.after(async()=>{ await stop(); await rm(dir,{recursive:true,force:true}); });
  const route = '/api/v1/project-progress';
  const write = (action,revision,fields) => fetch(origin + route, {method:'PUT',headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({taskId:'stats',action,revision,...fields})});
  const read = async () => (await fetch(origin + route)).json();
  const labels = data => data.statuses[0].accomplishments;
  let data = await read();
  assert.deepEqual(labels(data), [
    {text:'课后题', source:'automatic', removable:false},
    {text:'方法', source:'manual', removable:false},
    {text:'读完《教材》 导言', source:'manual', removable:false},
    {text:'复习例题', source:'automatic', removable:false},
  ]);
  const add = (text,revision) => write('add-accomplishment',revision,{text});
  const remove = (text,revision) => write('remove-accomplishment',revision,{text});
  assert.equal((await add('   ','old')).status,400);
  assert.equal((await add('a\nb','old')).status,400);
  assert.equal((await add('📚'.repeat(161),'old')).status,400);
  const one = '看完第一章课件，并和 GPT 讨论';
  const two = '完成 Exercise 1';
  const results = await Promise.all([add(one,'old'),add(one,'old')]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  data = await read();
  assert.deepEqual(labels(data)[0],{text:one,source:'manual',removable:true});
  assert.equal(labels(data).filter(x=>x.text===one).length,1);
  assert.equal((await add(two,'old')).status,409);
  await add(two,data.config.revision);
  data = await read();
  await stop(); await start();
  assert.deepEqual(await read(),data);
  await write('set-step',data.config.revision,{section:'复习例题 | Examples',done:false});
  data = await read();
  assert.ok(!labels(data).some(x=>x.text==='复习例题'));
  await write('plan',data.config.revision,{sections:[]});
  data = await read();
  assert.deepEqual(labels(data).slice(0,2).map(x=>x.text),[one,two]);
  assert.ok(!data.statuses[1].accomplishments.some(x=>x.text===two));
  assert.equal((await remove(one,'old')).status,409);
  const revision = data.config.revision;
  assert.equal((await remove(one,revision)).status,200);
  const afterRemoval = await read();
  assert.equal((await remove(one,revision)).status,200);
  assert.deepEqual(await read(),afterRemoval);
  assert.ok(!labels(afterRemoval).some(x=>x.text===one));
  assert.ok(labels(afterRemoval).some(x=>x.text===two));
});

test('carries a verified PDF position across days and keeps paper identities separate on the same page number', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'focusdesk-paper-status-'));
  const dataPath = path.join(dir,'tasks.json');
  const task = {id:'reading',title:'读论文',status:'todo',due_at:null};
  await writeFile(dataPath,JSON.stringify({date:'2026-11-18',timezone:'Asia/Shanghai',tasks:[task]}));
  const id='1706.03762', title='Attention Is All You Need', second='1810.04805';
  const row = (time,fields) => ({id:randomUUID(),source:'automatic',appName:'Google Chrome',taskId:null,
    capturedAt:time,summary:'foreground',nextStep:'',progress:null,...fields});
  const previousDay='2026-11-17T15:59:00.000Z', observed='2026-11-18T01:00:00.000Z';
  const rows=[
    row(previousDay,{pageTitle:'['+id+'] '+title}),
    row(observed,{taskId:'reading',paper:{id,view:'pdf',position:{page:2,total:15}}}),
    row('2026-11-18T01:01:00.000Z',{appName:'Terminal',pageTitle:'['+second+'] Terminal title'}),
    row('2026-11-18T01:01:01.000Z',{appName:'Terminal',pageTitle:'An unrelated terminal shell title | alphaXiv'}),
  ];
  const save=()=>writeFile(dataPath+'.checkpoints.json',JSON.stringify({version:1,records:rows}));
  await save();
  let now=Date.parse('2026-11-18T03:00:00Z');
  const hub=createDemoServer({dataPath,distPath:dir,now:()=>now});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  const read=async()=>{
    const response=await fetch('http://127.0.0.1:'+hub.address().port+'/api/v1/project-progress');
    assert.equal(response.status,200);return (await response.json()).statuses[0];
  };
  const first=await read();
  assert.deepEqual(first.latestPaper,{id,title,at:observed,position:{page:2,total:15}});
  assert.equal(first.paperVisits.count,1);
  assert.deepEqual(first.accomplishments,[]);
  now=Date.parse('2026-11-19T01:00:00Z');
  const tomorrow=await read();
  assert.deepEqual(tomorrow.latestPaper,first.latestPaper);
  assert.equal(tomorrow.paperVisits,undefined);
  const at='2026-11-19T00:30:00.000Z';
  rows.push(row(at,{taskId:'reading',paper:{id:second,title:'A new paper',view:'abstract'}}));
  await save();
  assert.deepEqual((await read()).latestPaper,{id:second,title:'A new paper',at});
  const next='2026-11-19T00:31:00.000Z';
  rows.push(row(next,{taskId:'reading',paper:{id:second,view:'pdf',position:{page:2,total:24}}}));
  await save();
  assert.deepEqual((await read()).latestPaper,{id:second,title:'A new paper',at:next,position:{page:2,total:24}});
});

test('course progress and daily review recover recorded turns and materials, without crediting merely opening a file or asking the tutor', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'focusdesk-study-turns-'));
  const dataPath = path.join(dir,'tasks.json');
  const now = Date.parse('2026-11-21T09:00:00Z'), at = now - 150_000;
  await writeFile(dataPath,JSON.stringify({date:'2026-11-21',timezone:'Asia/Shanghai',
    tasks:[{id:'statistics',title:'用 GPT 学习应用统计',status:'todo',due_at:null}]}));
  const when = new Date(at-15_000).toISOString();
  const screen = {id:randomUUID(),taskId:null,source:'automatic',appName:'Preview',pageTitle:'Parameter Estimation.pdf',
    capturedAt:when,detailSource:'window-title',summary:'窗口标题',nextStep:'',progress:null};
  const source = JSON.stringify({version:1,records:[screen]});
  await writeFile(dataPath+'.checkpoints.json',source);
  const turns = [
    ['用例子讲解 Parameter Estimation.pdf','可以，课件讲的是参数估计。'],
    ['样本均值等于 25 分钟，我理解得对吗？','完全正确。该样本的估计值为 25 分钟。'],
    ['继续讲样本方差','本节课讨论样本方差。'],
    ['为什么应用统计的课程记录匹配不到？请修复任务匹配','已经修复。'],
    ['请帮我解答样本均值的例题。','正确。下面是我的解法。'],
    ['我们继续复习应用统计，准备下一题','完全正确。'],
  ];
  const spans = turns.map(([userExcerpt,assistantExcerpt],i)=>({runId:'demo-'+i,conversationTurnId:'turn-'+i,
    conversationId:'study',conversationTitle:'课程复习',appName:'Codex',title:'课程',state:'finished',
    from:at+i*10000,to:at+i*10000+5000,userExcerpt,assistantExcerpt}));
  await writeFile(dataPath+'.ai-activity.json',JSON.stringify({version:1,spans}));
  const server = createDemoServer({dataPath,distPath:dir,now:()=>now});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{ server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true}); });
  const origin = 'http://127.0.0.1:'+server.address().port;
  const get = async route => {
    const response = await fetch(origin+'/api/v1/'+route);
    assert.equal(response.status,200);
    return response.json();
  };
  const status = (await get('project-progress')).statuses[0];
  assert.equal(status.studyActivities.length,6);
  assert.match(status.studyActivities.at(-1).text,/打开《Parameter Estimation.pdf》/);
  assert.equal(status.accomplishments.length,1);
  assert.match(status.accomplishments[0].text,/已作答.*25 分钟/u);
  assert.equal(status.percent,null);
  assert.deepEqual((await get('project-progress')).statuses[0],status);
  const review = await get('focus-review?date=2026-11-21');
  assert.deepEqual(review.aiSessions.map(s=>s.taskId),['statistics','statistics','statistics',undefined,'statistics','statistics']);
  assert.equal(review.observations[0].taskId,'statistics');
  assert.equal(review.workActivities.find(x=>x.title==='用 GPT 学习应用统计').events.length,6);
  assert.equal(await readFile(dataPath+'.checkpoints.json','utf8'),source);
});

test('a newly recorded lesson reply appears on the task with no cache delay', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'focusdesk-new-study-reply-'));
  const dataPath = path.join(dir,'tasks.json');
  const at = Date.parse('2026-11-21T10:11:00Z');
  const task = {id:'statistics',title:'学习应用统计 Chapter Six',status:'todo',due_at:null};
  const events = [];
  const projects = createProjectProgress(dataPath, createCheckpointStore(dataPath),
    async () => ({tasks:[task],timezone:'Asia/Shanghai'}), undefined, () => at, async () => events.slice());
  const server = createServer(projects.handle);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/project-progress';
  const status = async () => {
    const response = await fetch(url);
    assert.equal(response.status,200);
    return (await response.json()).statuses[0];
  };
  const first = {runId:'lesson',conversationId:'stats',appName:'Codex',title:'课件讲解',state:'finished',
    from:new Date(at-4000).toISOString(),to:new Date(at-3000).toISOString(),
    userExcerpt:'讲解《6. Parameter Estimation (1).pdf》',assistantExcerpt:'## 参数估计'};
  events.push(first);
  assert.equal((await status()).studyActivities.length,1);
  events.push({...first,runId:'next',from:new Date(at-2000).toISOString(),to:new Date(at-1000).toISOString(),
    userExcerpt:'继续',assistantExcerpt:'## 知识点三：点估计与矩估计法'});
  const updated = await status();
  assert.equal(updated.studyActivities.length,2);
  assert.match(updated.studyActivities[0].text,/矩估计法/u);
  assert.equal(updated.percent,null);
  assert.deepEqual(updated.accomplishments,[]);
});
