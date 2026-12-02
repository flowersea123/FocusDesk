import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVisibleReplyRequests } from '../src/visible-reply.ts';
import { createScreenObservationService } from '../src/screen-observation.ts';
import { validActivityEvidence } from '../../contracts/screen-checkpoint.ts';
import { croppedLesson, appearsInCrop } from '../src/visible-lesson.ts';

const controller = () => new AbortController();
const frame = {app:'Google Chrome',pageTitle:'Lesson – Google Chrome',pageKey:'aa',image:'ignored'};
const reply = {topic:'应用统计：样本均值',excerpt:'这段应用统计讲解说明样本均值如何估计总体均值。均值可以通过对多个样本取平均来得到。'};

test('exposed course paragraphs support a learning activity, while navigation and ambiguous chapters do not establish ownership',async()=>{
  const six = {id:'six',title:'学习应用统计Chapter Six',status:'todo'};
  const seven = {...six,id:'seven',title:'学习应用统计Chapter Seven'};
  const lines = ['用样本方差估计总体方差时，自由度为 n−1。','样本均值的标准误取决于样本量。'];
  const out = croppedLesson(lines,[six],'six');
  assert.equal(out.taskId,'six');
  assert.match(out.summary,/样本方差、自由度、样本均值、标准误/);
  assert.equal(out.activityEvidence.readingSource,'visible-topic');
  assert.equal(validActivityEvidence(out.activityEvidence),true);
  assert.equal(out.progress,null);
  assert.deepEqual(out.completedParts,[]);
  assert.equal(out.readingDocument,undefined);
  assert.equal(croppedLesson(lines,[six]).taskId,null);
  assert.equal(croppedLesson(lines,[six,seven],'six').taskId,null);
  assert.equal(croppedLesson(['Chapter Seven',...lines],[six],'six').taskId,null);
  assert.equal(croppedLesson(['Chapter Seven',...lines],[six,seven],'six').taskId,'seven');
  assert.equal(croppedLesson(['样本均值','标准误'],[six],'six'),undefined);
  assert.equal(appearsInCrop('样本方差', ['样本','方差']),false);
  const service = createScreenObservationService({getTasks:async()=>[six,seven],
    fetcher:()=>assert.fail('ambiguous chapters must not be handed to a model to guess')});
  assert.equal((await service.visibleReply({topic:'标准误',excerpt:lines.join('')},controller().signal,'six')).taskId,null);
});

test('only an eligible native foreground window can request a reply; correct tab answers once',async()=>{
  const source=createVisibleReplyRequests(),stop=controller();
  const pending=source.wait('alpha','Lesson',stop.signal);
  assert.equal(await source.capture({...frame,app:'Mail'},stop.signal),undefined);
  assert.equal(await source.capture({...frame,pageTitle:'Different tab'},stop.signal),undefined);
  const captured=source.capture(frame,stop.signal),ticket=await pending;
  assert.ok(ticket);
  assert.equal(source.authorized('alpha',ticket,'Lesson'),true);
  assert.equal(source.authorized('other',ticket,'Lesson'),false);
  assert.equal(source.answer('other',ticket,'Lesson',reply),false);
  assert.equal(source.answer('alpha',ticket,'New page',reply),false);
  assert.equal(source.answer('alpha',ticket,'Lesson',reply),true);
  assert.deepEqual(await captured,reply);
  assert.equal(source.answer('alpha',ticket,'Lesson',reply),false);

  const next=source.wait('alpha','Lesson',stop.signal);
  const outstanding=source.capture(frame,stop.signal);
  const oldTicket=await next;
  stop.abort(); source.reset();
  assert.equal(source.authorized('alpha',oldTicket,'Lesson'),false);
  assert.equal(source.answer('alpha',oldTicket,'Lesson',reply),false);
  assert.equal(await outstanding,undefined);
});

test('two matching window captions are ambiguous; stop closes outstanding subscriptions',async()=>{
  const source=createVisibleReplyRequests(),stop=controller();
  const tabs=[source.wait('a','Lesson',stop.signal),source.wait('b','Lesson',stop.signal)];
  assert.equal(await source.capture(frame,stop.signal),undefined);
  stop.abort();
  assert.deepEqual(await Promise.all(tabs),[null,null]);
});

test('stored viewing evidence attaches only to a unique task, without generation, completion, or a document bookmark',async()=>{
  const tasks=[{id:'stats',title:'学习应用统计',status:'todo'}];
  const service=createScreenObservationService({getTasks:async()=>tasks,fetcher:()=>assert.fail('an explicit course needs no inference')});
  const observed=await service.visibleReply(reply,controller().signal);
  assert.equal(observed.taskId,'stats');
  assert.equal(observed.activityEvidence.readingSource,'ai-reply');
  assert.equal(validActivityEvidence(observed.activityEvidence),true);
  assert.equal(observed.progress,null);
  assert.deepEqual(observed.completedParts,[]);
  assert.equal(observed.readingDocument,undefined);
  const unrelated=await service.visibleReply({topic:'Other',excerpt:'A different shopping topic altogether'},controller().signal);
  assert.equal(unrelated.taskId,null);
});

test('a reopened answer goes through the recorder and disk into the same task and review without a generation run',async t=>{
  const {mkdtemp,writeFile,rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {once} = await import('node:events');
  const {randomUUID} = await import('node:crypto');
  const {setTimeout:delay} = await import('node:timers/promises');
  const {createDemoServer} = await import('../src/service.ts');
  const {createCheckpointStore} = await import('../src/checkpoint-store.ts');
  const {BROWSER_ACTIVITY_ORIGIN} = await import('../src/ai-activity-sources.ts');
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-visible-reply-')), file=join(dir,'tasks.json');
  const oldHistory=process.env.CODEX_HOME,oldModel=process.env.FOCUSDESK_MODEL_URL;
  process.env.CODEX_HOME=dir;
  process.env.FOCUSDESK_MODEL_URL='http://127.0.0.1:1';
  const fixedAt=new Date('2026-11-24T04:00:00Z');
  await writeFile(file,JSON.stringify({date:'2026-11-24',timezone:'Asia/Shanghai',
    tasks:[{id:'stats',title:'学习应用统计',device_title:'Statistics',status:'todo',due_at:null}]}));
  let captured=null;
  const hub=createDemoServer({dataPath:file,distPath:dir,now:()=>+fixedAt,
    recorderDriver:{support:async()=>({supported:true,message:''}),pollMs:20,
      open:async()=>({capture:async()=>captured,close(){}})}});
  hub.listen(0,'127.0.0.1'); await once(hub,'listening');
  t.after(async()=>{
    await hub.stopRecording(); hub.closeAllConnections(); await new Promise(resolve=>hub.close(resolve));
    if (oldHistory===undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME=oldHistory;
    if (oldModel===undefined) delete process.env.FOCUSDESK_MODEL_URL; else process.env.FOCUSDESK_MODEL_URL=oldModel;
    await rm(dir,{recursive:true,force:true});
  });
  const url='http://127.0.0.1:'+hub.address().port;
  const post=(path,body,origin=url)=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)});
  const browser=body=>post('/api/v1/ai-browser',body,BROWSER_ACTIVITY_ORIGIN);
  const waitFor=async fn=>{for(let i=0;i<100;i++){const value=await fn();if(value)return value;await delay(15);}throw Error('timed out');};
  const id=randomUUID();
  const subscribe=session=>browser({action:'view-wait',id,session,title:'Lesson'});
  const token=()=>waitFor(async()=>(await (await browser({action:'status'})).json()).session);
  await post('/api/v1/recorder',{action:'start-ai'});
  const aiToken=await token();
  assert.equal((await subscribe(aiToken)).status,409);
  assert.deepEqual(await (await browser({action:'view-status'})).json(),{session:null});
  await hub.stopRecording();
  await post('/api/v1/recorder',{action:'start'});
  const session=await token();
  const waiting=subscribe(session);
  await delay(50);
  captured=frame;
  const {ticket}=await (await waiting).json();
  assert.ok(ticket);
  assert.deepEqual(await (await browser({action:'view-ready',id,session,title:'Lesson',ticket})).json(),{accepted:true});
  assert.equal((await browser({action:'view-answer',id,session,title:'Lesson',ticket,...reply})).status,200);
  const row=await waitFor(async()=>(await createCheckpointStore(file).read()).records.find(r=>r.activityEvidence?.readingSource==='ai-reply'));
  await hub.stopRecording();
  assert.equal(row.taskId,'stats');
  assert.equal(row.progress,null);
  assert.deepEqual(row.completedParts,[]);
  assert.equal((await subscribe(session)).status,409);
  assert.equal((await browser({action:'view-ready',id,session,title:'Lesson',ticket})).status,409);
  const review=await (await fetch(url+'/api/v1/focus-review')).json();
  assert.equal(review.aiSessions?.length ?? 0,0);
  assert.equal(review.observations.find(r=>r.id===row.id).activityEvidence.readingSource,'ai-reply');
  assert.ok(review.workActivities.find(g=>g.title==='学习应用统计')?.events.some(e=>e.text.includes(reply.topic)));
  const digestResponse=await post('/api/v1/focus-review/synthesis',{date:review.date});
  assert.equal(digestResponse.status,200);
  const digest=await digestResponse.json();
  assert.equal(digest.method,'recorded');
  assert.equal(digest.summary,'屏幕显示 AI 讲解《'+reply.topic+'》。');
  const progress=await (await fetch(url+'/api/v1/project-progress')).json();
  const task=progress.statuses.find(s=>s.taskId==='stats');
  assert.ok(task.studyActivities.some(e=>e.text.includes(reply.topic)));
  assert.equal(task.percent,null);
});
