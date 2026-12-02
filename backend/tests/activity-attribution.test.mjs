import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDemoServer } from '../src/service.ts';
import { createActivityAttribution } from '../src/activity-attribution.ts';

const day = '2026-11-21';
const midnight = Date.parse(day+'T00:00:00Z');
const tasks = [
  {id:'math',title:'学习应用统计',status:'todo',due_at:null},
  {id:'archive',title:'整理窗口资料',status:'todo',due_at:null},
];
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),'focusdesk-attribution-'));
  const file = join(dir,'tasks.json');
  let current = midnight+120_000;
  await writeFile(file,JSON.stringify({date:day,timezone:'UTC',tasks}));
  const id = randomUUID();
  const screen = {id, source:'automatic',taskId:null,appName:'Preview',pageTitle:'参数估计.pdf',summary:'查看参数估计原理。',
    activityEvidence:{kind:'reading',title:'参数估计.pdf',section:'点估计',position:{page:3,total:8}},
    capturedAt:new Date(midnight+1000).toISOString(),progress:null,nextStep:''};
  await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:[screen]}));
  const spans = ['r1','r2','other','unrelated'].map((runId,i) => ({
    runId,appName:'ChatGPT',title:'学习讨论',conversationId:i===2?'other-chat':'first-chat',conversationTurnId:i<3?'turn-1':'turn-2',
    userExcerpt:i===3 ? '请推荐一个午餐地点' : '请讲解应用统计的点估计方法',assistantExcerpt:i===3?'餐厅在街角。':'讨论样本均值。',
    state:'finished',from:midnight+2000+i*2000,to:midnight+3000+i*2000
  }));
  await writeFile(file+'.ai-activity.json',JSON.stringify({version:1,spans}));
  let server, origin;
  async function start() {
    server=createDemoServer({dataPath:file,distPath:dir,now:()=>current});
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
  }
  async function stop() {
    server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  }
  await start();
  t.after(async()=>{await stop(); await rm(dir,{recursive:true,force:true});});
  const request = (path,method,body) => fetch(origin+'/api/v1/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})});
  async function get(path) {const r=await request(path,'GET');assert.equal(r.status,200);return r.json();}
  return {id,file,get,request,write:(target,body)=>request('activity-attribution','PATCH',{target,...body}),
    async nextDay(){current+=86_400_000;await stop();await start();}};
}

test('one historical checkpoint can be moved, left unmatched, and undone without rewriting the captured evidence',async t=>{
  const h=await setup(t);
  const before=await readFile(h.file+'.checkpoints.json','utf8');
  const target={kind:'checkpoint',id:h.id};
  assert.equal((await h.get('checkpoints')).records[0].taskId,'math');
  const [left,right]=await Promise.all([h.write(target,{action:'assign',taskId:'archive',revision:null}),
    h.write(target,{action:'assign',taskId:'archive',revision:null})]);
  assert.deepEqual([left.status,right.status].sort(),[200,409]);
  const [a]= (await h.get('checkpoints')).records;
  assert.equal(a.taskId,'archive');assert.equal(a.attribution.manual,true);
  assert.equal((await h.get('focus-review?date='+day)).observations[0].taskId,'archive');
  let projects=(await h.get('project-progress')).statuses;
  assert.equal(projects.find(p=>p.taskId==='archive').readingPosition.page,3);
  assert.equal(projects.find(p=>p.taskId==='math').readingPosition,undefined);
  assert.equal((await readFile(h.file+'.checkpoints.json','utf8')),before);
  const clear=await h.write(target,{action:'assign',taskId:null,revision:a.attribution.revision});
  assert.equal(clear.status,200);
  assert.equal((await h.get('checkpoints')).records[0].taskId,null);
  const daily=await h.get('focus-review?date='+day);
  assert.equal(daily.observations[0].attribution.manual,true);
  assert.equal(daily.observations[0].taskId,null);
  const cleared=await clear.json();
  await h.nextDay();
  assert.equal((await h.get('checkpoints')).records[0].taskId,null);
  assert.equal((await h.write(target,{action:'undo',revision:cleared.revision})).status,200);
  assert.equal((await h.get('checkpoints')).records[0].taskId,'archive');
  assert.equal((await h.write(target,{action:'undo',revision:cleared.revision})).status,409);
  assert.equal((await createActivityAttribution(h.file).protectedCheckpointIds()).has(h.id),true);
  assert.equal((await h.request('checkpoints','PATCH',{id:h.id,readingSection:'点估计'})).status,200);
  projects=(await h.get('project-progress')).statuses;
  assert.equal(projects.find(p=>p.taskId==='archive').readingBookmark.current.confirmed,true);
  assert.equal((await h.get('checkpoints')).records[0].taskId,'archive');
});

test('recorded turns and documents keep established owners across completion, rename, restart and same-name replacement',async t=>{
  const h=await setup(t);
  let review=await h.get('focus-review?date='+day);
  assert.deepEqual(review.aiSessions.map(row=>row.taskId),['math','math','math',undefined]);
  const original=await stat(h.file+'.attribution.json',{bigint:true});
  await h.get('project-progress');await h.get('focus-review?date='+day);await h.get('checkpoints');
  assert.equal((await stat(h.file+'.attribution.json',{bigint:true})).mtimeNs,original.mtimeNs,'refresh should not rewrite an unchanged journal');
  const target={kind:'ai',appName:'ChatGPT',runId:'r1'};
  let r=await h.write(target,{action:'assign',taskId:'archive',revision:null});
  assert.equal(r.status,200);const moved=await r.json();
  review=await h.get('focus-review?date='+day);
  assert.deepEqual(review.aiSessions.map(row=>row.taskId),['archive','archive','math',undefined]);
  assert.ok((await h.get('project-progress')).statuses.find(p=>p.taskId==='archive').studyActivities.some(a=>a.source==='ChatGPT'));
  const edit=await h.get('daily-overview');
  const rename=await h.request('daily-overview/tasks','PUT',{revision:edit.revision,tasks:[
    {...tasks[0],title:'旧课程归档',status:'done'},{...tasks[1],title:'资料归档（完成）',status:'done'},{...tasks[0],id:'new-course'}
  ]});
  assert.equal(rename.status,200);
  await h.nextDay();
  review=await h.get('focus-review?date='+day);
  assert.deepEqual(review.aiSessions.map(row=>row.taskId),['archive','archive','math',undefined]);
  assert.equal(review.aiSessions[2].taskTitle,'旧课程归档');
  assert.equal(review.observations[0].taskId,'math');
  assert.ok(review.workActivities.find(a=>a.title==='旧课程归档').events.some(e=>e.kind==='reading'));
  assert.equal((await h.write(target,{action:'undo',revision:moved.revision})).status,200);
  review=await h.get('focus-review?date='+day);
  assert.equal(review.aiSessions[0].taskId,'math');
  assert.equal(review.aiSessions[0].attribution.manual,false);
  r=await h.write(target,{action:'assign',taskId:null,revision:review.aiSessions[0].attribution.revision});
  assert.equal(r.status,200);
  review=await h.get('focus-review?date='+day);
  assert.deepEqual(review.aiSessions.map(row=>row.taskId),[undefined,undefined,'math',undefined]);
  assert.equal((await h.write({...target,runId:'not-a-source'},{action:'assign',taskId:'math',revision:null})).status,409);
  assert.equal((await h.write(target,{action:'assign',taskId:'missing-task',revision:(await r.json()).revision})).status,409);
});

test('archive uses the same frozen task ownership as the project and protects a newly corrected record from an old preview',async t=>{
  const h=await setup(t);
  const {records:[sample]}=JSON.parse(await readFile(h.file+'.checkpoints.json','utf8'));
  const another={...sample,id:randomUUID(),capturedAt:new Date(midnight+2000).toISOString()};
  const spare={...sample,id:randomUUID(),appName:'Editor',pageTitle:'Editor',summary:'打开编辑器。',
    capturedAt:new Date(midnight+3000).toISOString(),activityEvidence:undefined};
  await writeFile(h.file+'.checkpoints.json',JSON.stringify({version:1,records:[sample,another,spare]}));
  assert.deepEqual((await h.get('checkpoints')).records.map(r=>r.taskId),[null,'math','math']);
  const config=(await h.get('project-progress')).config;
  assert.equal((await h.request('project-progress','PUT',{action:'pin',taskId:'math',revision:config.revision})).status,200);
  const edit=await h.get('daily-overview');
  assert.equal((await h.request('daily-overview/tasks','PUT',{revision:edit.revision,tasks:[
    {...tasks[0],title:'已结课的旧课',status:'done'},tasks[1],{...tasks[0],id:'new-course'}
  ]})).status,200);
  const projected=await h.get('project-progress');
  assert.equal(projected.config.pinned,'math');
  assert.equal(projected.statuses.find(row=>row.taskId==='math').readingPosition.page,3);
  const preview=await h.get('checkpoints?archive=preview');
  assert.equal(preview.count,1);
  assert.equal(preview.firstAt,spare.capturedAt);
  const target={kind:'checkpoint',id:spare.id};
  assert.equal((await h.write(target,{action:'assign',taskId:null,revision:null})).status,200);
  assert.equal((await h.request('checkpoints','POST',{action:'archive',key:preview.key})).status,409);
  assert.equal((await h.get('checkpoints?archive=preview')).count,0);
});

test('a paper window freezes its original owner on capture, before any dashboard reads it',async t=>{
  const h=await setup(t);
  const task={...tasks[0],title:'读论文'};
  const edit=await h.get('daily-overview');
  const change=rows=>h.request('daily-overview/tasks','PUT',{revision:rows.revision,tasks:rows.tasks});
  const created=await change({revision:edit.revision,tasks:[task,tasks[1]]});
  assert.equal(created.status,200);
  const taskState=await h.get('daily-overview');
  const row={id:randomUUID(),source:'automatic',appName:'Safari',taskId:null,pageTitle:'Learning From Interrupted Design Work | alphaXiv',
    capturedAt:new Date(midnight+5000).toISOString(),detailSource:'window-title',progress:null,nextStep:'',summary:'窗口标题'};
  assert.equal((await h.request('checkpoints','POST',{...row,id:row.id.toUpperCase()})).status,200);
  assert.equal((await change({revision:taskState.revision,tasks:[{...task,status:'done',title:'阅读归档'},{...task,id:'new'}]})).status,200);
  await h.nextDay();
  const current=(await h.get('checkpoints')).records.find(r=>r.id===row.id);
  assert.equal(current.taskId,task.id);assert.equal(current.progress,null);
  const dayReview=await h.get('focus-review?date='+day);
  assert.equal(dayReview.observations.find(r=>r.id===row.id).taskId,task.id);
  assert.deepEqual(dayReview.workActivities.find(r=>r.title==='阅读归档').completedItems,[]);
});
