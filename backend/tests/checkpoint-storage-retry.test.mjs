import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createCheckpointStore} from '../src/checkpoint-store.ts';
import {createForegroundRecorder} from '../src/foreground-recorder.ts';
const supported=async()=>({supported:true,message:''});
async function until(predicate){const end=Date.now()+5000;while(!await predicate()){if(Date.now()>end)throw Error('Storage retry did not reach expected state');await delay(3);}}
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'focusdesk-storage-retry-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'tasks.json'),store=createCheckpointStore(file);return{dir,file,store};}
const frame={app:'Fixture Reader',pageKey:'same-page',pageTitle:'Fiction Notes.pdf',image:'fixture-image',document:{title:'Fiction Notes.pdf',section:'Original Section',position:{page:2,total:20}}};

test('real store ENOSPC retains exactly one original observation, keeps timing/AI live and retries its original ID/time/task',async t=>{
 const {file,store}=await fixture(t);let now=4000,appThrough=0,aiThrough=0,fail=true;const attempts=[];const rename=fs.rename;
 fs.rename=async(source,destination)=>{if(fail&&destination===file+'.checkpoints.json')throw Object.assign(Error('fiction no space'),{code:'ENOSPC'});return rename(source,destination);};syncBuiltinESMExports();t.after(()=>{fs.rename=rename;syncBuiltinESMExports();});
 const recorder=createForegroundRecorder({platform:'linux',support:supported,pollMs:2,now:()=>now,open:async()=>({capture:async()=>frame,close(){}}),identifyDocument:async()=> 'original-task',analyze:async()=>{throw Error('not used');},save:async(row,signal)=>{attempts.push(structuredClone(row));await store.add(row,signal);},recordAppSpan:async(_app,_from,to)=>{appThrough=to;},monitorAi:async signal=>{while(!signal.aborted){aiThrough=now;await delay(2);}}});t.after(()=>recorder.close());recorder.start();
 await until(async()=>(await recorder.readStatus()).pendingWrites===1);const original=attempts[0];assert.equal((await recorder.readStatus()).savedCount,0);assert.equal((await store.read()).records.length,0);
 now=8000;await until(()=>appThrough===now&&aiThrough===now);assert.equal((await recorder.readStatus()).state,'recording');
 now=64000;await until(()=>attempts.length===2);assert.ok(attempts.every(r=>r.id===original.id&&r.capturedAt===original.capturedAt&&r.taskId===original.taskId));assert.equal((await recorder.readStatus()).pendingWrites,1);
 fail=false;now=124000;await until(async()=>(await recorder.readStatus()).savedCount===1);const records=(await store.read()).records;assert.equal(records.length,1);assert.equal(records[0].id,original.id);assert.equal(records[0].capturedAt,original.capturedAt);assert.equal(records[0].taskId,'original-task');assert.equal((await recorder.readStatus()).pendingWrites,undefined);
});

test('a real rename committed before EIO response loss retries the same ID without storing a second checkpoint',async t=>{
 const {file,store}=await fixture(t);let now=4000,fail=true;const attempts=[],rename=fs.rename;
 fs.rename=async(source,destination)=>{await rename(source,destination);if(fail&&destination===file+'.checkpoints.json'){fail=false;throw Object.assign(Error('fiction response lost after rename'),{code:'EIO'});}};syncBuiltinESMExports();t.after(()=>{fs.rename=rename;syncBuiltinESMExports();});
 const recorder=createForegroundRecorder({platform:'linux',support:supported,pollMs:2,now:()=>now,open:async()=>({capture:async()=>frame,close(){}}),identifyDocument:async()=> 'original-task',analyze:async()=>null,save:async(row,signal)=>{attempts.push(structuredClone(row));await store.add(row,signal);}});t.after(()=>recorder.close());recorder.start();
 await until(async()=>(await recorder.readStatus()).pendingWrites===1);assert.equal((await store.read()).records.length,1);assert.equal((await recorder.readStatus()).savedCount,0);
 now=64000;await until(async()=>(await recorder.readStatus()).savedCount===1);assert.equal(attempts.length,2);assert.deepEqual(attempts[1],attempts[0]);assert.equal((await createCheckpointStore(file).read()).records.length,1);
});

for(const failure of ['EACCES','corrupt-read'])test(`${failure} is reported truthfully and is never counted as saved or disguised as a transient queue`,async t=>{
 const {file,store}=await fixture(t),rename=fs.rename;
 if(failure==='corrupt-read')await writeFile(file+'.checkpoints.json','{invalid checkpoint');else{fs.rename=async(source,destination)=>{if(destination===file+'.checkpoints.json')throw Object.assign(Error('fiction permission denial'),{code:'EACCES'});return rename(source,destination);};syncBuiltinESMExports();t.after(()=>{fs.rename=rename;syncBuiltinESMExports();});}
 const recorder=createForegroundRecorder({platform:'linux',support:supported,pollMs:2,open:async()=>({capture:async()=>frame,close(){}}),identifyDocument:async()=> 'original-task',analyze:async()=>null,save:(row,signal)=>store.add(row,signal)});t.after(()=>recorder.close());recorder.start();await until(async()=>(await recorder.readStatus()).state==='error');const status=await recorder.readStatus();assert.equal(status.savedCount,0);assert.equal(status.pendingWrites,undefined);assert.match(status.message,failure==='EACCES'?/权限/:/无法读取/);
});

test('a paused session retains the one original pending checkpoint for resume, while a privacy change cancels it',async t=>{
 const {file,store}=await fixture(t);let now=4000,fail=true,capture=frame;const attempts=[],rename=fs.rename;
 fs.rename=async(source,destination)=>{if(fail&&destination===file+'.checkpoints.json')throw Object.assign(Error('fiction busy'),{code:'EBUSY'});return rename(source,destination);};syncBuiltinESMExports();t.after(()=>{fs.rename=rename;syncBuiltinESMExports();});
 const recorder=createForegroundRecorder({platform:'linux',support:supported,pollMs:2,now:()=>now,open:async()=>({capture:async()=>capture,close(){}}),identifyDocument:async()=> 'original-task',analyze:async()=>null,save:async(row,signal)=>{attempts.push(structuredClone(row));await store.add(row,signal);}});t.after(()=>recorder.close());recorder.start();await until(async()=>(await recorder.readStatus()).pendingWrites===1);await recorder.close();assert.match((await recorder.readStatus()).message,/退出应用会丢失/);
 capture=null;fail=false;now=64000;recorder.start();await until(async()=>(await recorder.readStatus()).savedCount===1);assert.equal((await store.read()).records[0].id,attempts[0].id);assert.deepEqual(attempts[1],attempts[0]);
 await recorder.close();capture={...frame,pageKey:'other'};fail=true;now=128000;recorder.start();await until(async()=>(await recorder.readStatus()).pendingWrites===1);await recorder.setCaptureMode(frame.app,'time-only');await until(async()=>(await recorder.readStatus()).pendingWrites===undefined);fail=false;now=256000;await delay(30);assert.equal((await store.read()).records.length,1);
});

for(const committed of [false,true])test(`raw checkpoint commit followed by ${committed?'committed':'uncommitted'} attribution failure retries the same ID and frozen owner exactly once`,async t=>{
 const {file,store}=await fixture(t);const {createActivityAttribution,projectCheckpointAttributions}=await import('../src/activity-attribution.ts');const {saveCheckpoint}=await import('../src/checkpoint-http.ts');
 const attribution=createActivityAttribution(file),overview={date:'2026-12-02',timezone:'UTC',tasks:[{id:'original-owner',title:'学习应用统计',status:'todo',due_at:null}]};
 let now=4000,fail=true;const attempts=[],rename=fs.rename;
 fs.rename=async(source,destination)=>{if(fail&&destination===file+'.attribution.json'){if(committed){await rename(source,destination);fail=false;}throw Object.assign(Error('fiction attribution write failure'),{code:committed?'EIO':'ENOSPC'});}return rename(source,destination);};syncBuiltinESMExports();t.after(()=>{fs.rename=rename;syncBuiltinESMExports();});
 const recorder=createForegroundRecorder({platform:'linux',support:supported,pollMs:2,now:()=>now,open:async()=>({capture:async()=>({app:'Preview',pageKey:'statistics',pageTitle:'参数估计.pdf',image:'fiction-statistics'}),close(){}}),
  analyze:async()=>({taskId:null,summary:'查看参数估计原理。',nextStep:'',progress:null,completedParts:[],activityEvidence:{kind:'reading',title:'参数估计.pdf',section:'点估计',position:{page:3,total:8}}}),
  save:async(row,signal)=>{attempts.push(structuredClone(row));await saveCheckpoint(store,row,async()=>overview,attribution,async()=>null,signal);}});t.after(()=>recorder.close());recorder.start();
 await until(async()=>(await recorder.readStatus()).pendingWrites===1);assert.equal((await store.read()).records.length,1);assert.equal((await recorder.readStatus()).savedCount,0);const originalId=attempts[0].id;
 fail=false;now=64000;await until(async()=>(await recorder.readStatus()).savedCount===1);assert.deepEqual(attempts[1],attempts[0]);const records=(await store.read()).records;assert.equal(records.length,1);assert.equal(records[0].id,originalId);
 const projected=projectCheckpointAttributions(records,[{id:'new-task',title:'其它任务',status:'todo',due_at:null}],await attribution.read());assert.equal(projected[0].taskId,'original-owner');
});

test('a real checkpoint file fsync failure keeps the original observation pending until the same ID can commit',async t=>{
 const {file,store}=await fixture(t);let now=4000,fail=true;const attempts=[],open=fs.open;
 fs.open=async(path,...options)=>{const handle=await open(path,...options);if(fail&&String(path).startsWith(file+'.checkpoints.json.')){handle.sync=async()=>{fail=false;throw Object.assign(Error('fiction fsync EIO'),{code:'EIO'});};}return handle;};syncBuiltinESMExports();t.after(()=>{fs.open=open;syncBuiltinESMExports();});
 const recorder=createForegroundRecorder({platform:'linux',support:supported,pollMs:2,now:()=>now,open:async()=>({capture:async()=>frame,close(){}}),identifyDocument:async()=> 'original-task',analyze:async()=>null,save:async(row,signal)=>{attempts.push(structuredClone(row));await store.add(row,signal);}});t.after(()=>recorder.close());recorder.start();await until(async()=>(await recorder.readStatus()).pendingWrites===1);assert.equal((await store.read()).records.length,0);now=64000;await until(async()=>(await recorder.readStatus()).savedCount===1);assert.deepEqual(attempts[1],attempts[0]);assert.equal((await store.read()).records[0].id,attempts[0].id);
});
