import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createDemoServer } from '../src/service.ts';

const id = '1706.03762';
const title = 'Attention Is All You Need';

async function setup(t,tasks) {
  const directory = await mkdtemp(path.join(os.tmpdir(),'focusdesk-public-paper-'));
  const dataPath = path.join(directory,'tasks.json');
  const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
  await writeFile(dataPath,JSON.stringify({date,timezone:'Asia/Shanghai',tasks:tasks.map((title,i)=>({id:'task-'+i,title,status:'todo',due_at:null}))}));
  const localFetch = fetch;
  let upstreamCount = 0;
  t.mock.method(globalThis,'fetch',async (url,options) => {
    if (!String(url).startsWith('https://arxiv.org/')) return localFetch(url,options);
    upstreamCount++;
    assert.equal(options.redirect,'error');
    if (String(url) === 'https://arxiv.org/abs/' + id)
      return new Response('<meta name="citation_title" content="' + title + '"><meta content="' + id + '" name="citation_arxiv_id">',
        {headers:{'Content-Type':'text/html; charset=utf-8'}});
    if (String(url) === 'https://arxiv.org/pdf/' + id)
      return new Response('%PDF-1.7\n%test',{headers:{'Content-Type':'application/pdf'}});
    throw Error('Unexpected URL');
  });
  const hub = createDemoServer({dataPath,distPath:directory,aiSourceFactory:()=>({poll:async()=>[]}),
    recorderDriver:{pollMs:20,support:async()=>({supported:true,message:''}),open:async()=>({capture:async()=>({kind:'unavailable',reason:'secure-input'}),close(){}})}});
  hub.listen(0,'127.0.0.1');
  await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve)); await rm(directory,{recursive:true,force:true});});
  const origin = 'http://127.0.0.1:' + hub.address().port;
  async function call(route,body,headers) {
    return localFetch(origin + route,{method:body ? 'POST' : 'GET',headers:{'Origin':origin,'Content-Type':'application/json','User-Agent':'Chrome/140',...headers},
      ...(body ? {body:JSON.stringify(body)} : {})});
  }
  async function recorder(action,extra) {
    const route = '/api/v1/recorder';
    const r = await call(route,{action,...extra}); assert.equal(r.status,200);
    if (action === 'stop' || action === 'start' || action === 'start-ai') {
      for (let i=0;i<100;i++) {
        const state = await (await call(route)).json();
        if (state.state === (action === 'stop' ? 'idle' : 'recording')) return;
        await delay(10);
      }
      assert.fail('Recorder never settled');
    }
  }
  async function open() {
    const opened = await call('/api/v1/paper-reader/open',{id});
    assert.equal(opened.status,200);
    return opened.json();
  }
  return {call,recorder,open,count:()=>upstreamCount};
}

test('the first-party reader records displayed pages in the actual review and task projection without duplicate, stale, or completion events',async t=>{
  const {call,open,recorder}=await setup(t,['实测：精读 Attention Is All You Need','精读 BERT 论文']);
  const {visitId,title:official,pdfUrl}=await open();
  assert.equal(official,title);
  const page=(sequence,p)=>call('/api/v1/paper-reader/page',{visitId,page:p,total:15,sequence});
  assert.equal((await page(1,1)).status,409);
  assert.equal(await (await call(pdfUrl)).text(),'%PDF-1.7\n%test');
  assert.deepEqual(await (await page(1,1)).json(),{recorded:false,reason:'paused'});
  await recorder('start');
  const first=await Promise.all([page(1,1),page(1,1)]);
  const results=await Promise.all(first.map(r=>r.json()));
  assert.equal(results.filter(r=>r.recorded && r.taskId==='task-0').length,1);
  assert.equal(results.filter(r=>r.reason==='duplicate').length,1);
  assert.equal((await (await page(3,3)).json()).recorded,true);
  assert.equal((await (await call('/api/v1/recorder')).json()).observedVia,'paper-reader');
  assert.equal((await (await page(2,2)).json()).reason,'duplicate');
  assert.equal((await (await page(4,3)).json()).reason,'duplicate');
  await recorder('set-capture-mode',{app:'Google Chrome',mode:'time-only'});
  assert.equal((await (await call('/api/v1/recorder')).json()).observedVia,undefined);
  assert.equal((await (await page(5,4)).json()).reason,'policy');
  await recorder('set-capture-mode',{app:'Google Chrome',mode:'detail'});
  await recorder('set-capture-mode',{app:'chrome.exe',mode:'skip'});
  assert.equal((await (await page(5,4)).json()).reason,'policy');
  await recorder('set-capture-mode',{app:'chrome.exe',mode:'detail'});
  await recorder('set-capture-mode',{app:'FocusDesk 论文阅读器',mode:'skip'});
  assert.equal((await (await page(5,4)).json()).reason,'policy');
  await recorder('set-capture-mode',{app:'FocusDesk 论文阅读器',mode:'detail'});
  await recorder('stop');
  await recorder('start-ai');
  assert.equal((await (await page(5,4)).json()).reason,'paused');
  await recorder('stop');
  const review=await (await call('/api/v1/focus-review')).json();
  assert.deepEqual(review.observations.map(o=>[o.paper.title,o.paper.position.page,o.taskId]),[[title,1,'task-0'],[title,3,'task-0']]);
  assert.equal(review.appSessions.length,0);
  assert.match(review.summary,/论文阅读器记录/);
  assert.doesNotMatch(review.summary,/屏幕观察/);
  const projects=await (await call('/api/v1/project-progress')).json();
  const target=projects.statuses.find(s=>s.taskId==='task-0');
  assert.equal(target.latestObservation.via,'paper-reader');
  assert.equal(target.latestPaper.title,title);
  assert.deepEqual(target.latestPaper.position,{page:3,total:15});
  assert.deepEqual(target.completed,[]);
  assert.equal(target.percent,null);
  assert.equal(projects.statuses.find(s=>s.taskId==='task-1').latestPaper,undefined);
});

test('public PDF routes reject foreign origins, arbitrary addresses, invalid pages and retain an unassigned visit',async t=>{
  const {call,open,recorder,count}=await setup(t,['复习应用统计','精读 BERT 论文']);
  assert.equal((await call('/api/v1/paper-reader/open',{id:'https://example.com/anything'})).status,400);
  assert.equal((await call('/api/v1/paper-reader/open',{id},{Origin:'http://unrelated.example'})).status,403);
  assert.equal(count(),0);
  const {visitId,pdfUrl}=await open();
  assert.equal((await call(pdfUrl,{},{Origin:'http://unrelated.example'})).status,403);
  await (await call(pdfUrl)).arrayBuffer();
  await recorder('start');
  const route='/api/v1/paper-reader/page';
  assert.equal((await call(route,{visitId,page:20,total:15,sequence:1})).status,400);
  assert.equal((await call(route,{visitId,page:1,total:15,sequence:1,taskId:'task-0'})).status,400);
  assert.deepEqual(await (await call(route,{visitId,page:2,total:15,sequence:2})).json(),{recorded:true,taskId:null});
  assert.equal((await call(route,{visitId,page:3,total:17,sequence:3})).status,409);
  await recorder('stop');
  const review=await (await call('/api/v1/focus-review')).json();
  assert.equal(review.observations[0].paper.position.page,2);
  assert.equal(review.observations[0].taskId,null);
});

test('stopping a session waits for an in-flight reader save and prevents a late identification from writing',async()=>{
  const {createForegroundRecorder} = await import('../src/foreground-recorder.ts');
  let resolveSave, resolveMatch;
  let slowMatch = false;
  const rows=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:async()=>({supported:true,message:''}),
    open:async()=>({capture:async()=>null,close(){}}),analyze:async()=>{throw new Error('no frame')},
    identifyPaper:async()=>{if (slowMatch) await new Promise(resolve=>{resolveMatch=resolve});return {taskId:null}},
    save:async row=>{await new Promise(resolve=>{resolveSave=resolve});rows.push(row)}});
  recorder.start();
  while ((await recorder.readStatus()).state !== 'recording') await delay(1);
  const paper={id,title,position:{page:1,total:15}};
  const saving=recorder.recordReaderPage(paper);
  while (!resolveSave) await delay(1);
  slowMatch=true;
  const identifying=recorder.recordReaderPage({...paper,position:{page:2,total:15}});
  while (!resolveMatch) await delay(1);
  recorder.stop();
  resolveMatch();
  assert.deepEqual(await identifying,{recorded:false,reason:'paused'});
  await delay(10);
  assert.equal((await recorder.readStatus()).state,'stopping');
  resolveSave();
  await saving;
  await recorder.close();
  assert.equal((await recorder.readStatus()).state,'idle');
  assert.deepEqual(rows.map(row=>row.paper.position.page),[1]);
});

test('official abstract matching caches only the current paper and task set and requires the second model judgment to agree',async()=>{
  const {createScreenObservationService} = await import('../src/screen-observation.ts');
  let calls = 0, agree = true;
  const service = createScreenObservationService({getTasks:async()=>[], fetcher:async(_url,init)=>{
    calls++;
    const body=JSON.parse(init.body);
    const audit=body.response_format.json_schema.name === 'audit_reading_evidence';
    const matches=!audit || agree ? [{task:1,passage:1}] : [];
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({matches})}}]});
  }});
  const abstract='Seismic tomography mapped crustal layers beneath the basin using an array of geophones. Refining arrival time estimates revealed the basement structure and changes in layer depth.';
  const tasks=[{id:'earth',title:'Study how seismic tomography maps crustal layers',status:'todo'},{id:'space',title:'Compare orbital resonances in stellar systems',status:'todo'}];
  const lookup=t=>service.publicPaperOwners('1706.03762','An analysis of basin structure',abstract,t,new AbortController().signal);
  assert.deepEqual(await lookup(tasks),['earth']);
  assert.equal(calls,2);
  assert.deepEqual(await lookup(tasks),['earth']);
  assert.equal(calls,2);
  agree=false;
  assert.deepEqual(await lookup([{...tasks[0],id:'replacement'},tasks[1]]),[]);
  assert.equal(calls,4);
});


test('official references within a reading task survive prefixes, but another edition, a longer title and an ambiguous pair do not win',async()=>{
  const {paperVisitCandidates,paperVisitOwner} = await import('../src/reading-attribution.ts');
  const paper={id:'1706.03762v4',title:'Attention Is All You Need'};
  const candidates=(...names)=>names.map((title,i)=>({id:String(i),title}));
  const one=(name)=>paperVisitOwner(paper,candidates(name))?.id;
  for (const name of ['实测：精读 Attention Is All You Need','组会前读《Attention Is All You Need》并整理笔记','这周把 Attention Is All You Need 读完',
    '课程安排 — Attention Is All You Need：研读方法','本周安排阅读 arXiv:1706.03762']) assert.equal(one(name),'0',name);
  for (const name of ['不读《Attention Is All You Need》','对比《Attention Is All You Need》和《BERT》',
    'Read Attention Is All You Needles','Read Attention Is All You Need for Video','阅读《Attention Is All You Need: Part II》',
    '精读 arXiv:1706.03762v2','本周阅读 arXiv:1706.037620']) assert.equal(one(name),undefined,name);
  const competing=candidates('周一：阅读《Attention Is All You Need》','周五：精读 arXiv:1706.03762');
  assert.equal(paperVisitCandidates(paper,competing).length,2);
  assert.equal(paperVisitOwner(paper,competing),undefined);
});
