import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createDemoServer} from '../../backend/src/service.ts';
async function until(fn){const end=Date.now()+8000;while(!await fn()){if(Date.now()>end)throw Error('real Hub storage recovery timed out');await delay(5);}}
for(const mode of ['before-commit','after-commit'])test(`real Hub preserves captured task/time/ID through ${mode} storage failure, task removal and automatic retry`,async t=>{
 const dir=await mkdtemp(join(tmpdir(),'focusdesk-hub-storage-')),file=join(dir,'tasks.json');t.after(()=>rm(dir,{recursive:true,force:true}));
 const day='2026-12-02',stamp=Date.parse(day+'T09:00:00Z');let now=stamp,fail=true,capture={app:'Preview',pageKey:'fiction',pageTitle:'Fiction Notes.pdf',image:'synthetic-frame',document:{title:'Fiction Notes.pdf',section:'Original Section',position:{page:2,total:20}}};
 await writeFile(file,JSON.stringify({date:day,timezone:'UTC',tasks:[{id:'original-task',title:'阅读 Fiction Notes.pdf',status:'todo',due_at:null}]}));
 const original=Array.from({length:999},(_,i)=>({id:randomUUID(),capturedAt:new Date(stamp-1000-i).toISOString(),source:'manual',taskId:null,summary:'Fiction old '+i,nextStep:'',progress:null}));await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:original}));
 const rename=fs.rename;let attempted;
 fs.rename=async(source,destination)=>{
  if(fail&&destination===file+'.checkpoints.json'){
    const data=JSON.parse(await readFile(source,'utf8'));const captured=data.records.find(r=>r.source==='automatic');if(captured)attempted=structuredClone(captured);
    if(mode==='after-commit'){await rename(source,destination);fail=false;}throw Object.assign(Error('fiction storage failure'),{code:mode==='after-commit'?'EIO':'ENOSPC'});
  }return rename(source,destination);
 };syncBuiltinESMExports();t.after(()=>{fs.rename=rename;syncBuiltinESMExports();});
 const server=createDemoServer({dataPath:file,distPath:dir,now:()=>now,recorderDriver:{support:async()=>({supported:true,message:''}),pollMs:5,open:async()=>({capture:async()=>capture,close(){}})},aiSourceFactory:()=>({poll:async()=>[]})});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{await server.stopRecording();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});const origin='http://127.0.0.1:'+server.address().port;
 const request=(route,method='GET',body)=>fetch(origin+'/api/v1/'+route,{method,headers:{origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const get=async route=>(await request(route)).json();
 await request('recorder','POST',{action:'start'});await until(async()=>(await get('recorder')).pendingWrites===1);let status=await get('recorder');assert.equal(status.state,'recording');assert.equal(status.savedCount,0);assert.equal(attempted.taskId,'original-task');assert.equal(attempted.capturedAt,new Date(stamp).toISOString());
 if(mode==='before-commit'){const response=await request('checkpoints','POST',{id:randomUUID(),capturedAt:new Date(stamp).toISOString(),source:'manual',taskId:null,summary:'Not accepted',nextStep:'',progress:null});assert.equal(response.status,503);assert.equal((await get('checkpoints?limit=2000')).records.length,999);}
 capture=null;const overview=await get('daily-overview');assert.equal((await request('daily-overview/tasks','PUT',{revision:overview.revision,tasks:[]})).status,200);fail=false;now=stamp+60_000;
 await until(async()=>(await get('recorder')).savedCount===1);status=await get('recorder');assert.equal(status.state,'recording');assert.equal(status.pendingWrites,undefined);const history=await get('checkpoints?limit=2000');assert.equal(history.records.length,1000);const recovered=history.records.find(r=>r.id===attempted.id);assert.ok(recovered);assert.equal(recovered.taskId,'original-task');assert.equal(recovered.capturedAt,attempted.capturedAt);assert.equal(new Set(history.records.map(r=>r.id)).size,1000);
 const disk=JSON.parse(await readFile(file+'.checkpoints.json','utf8'));assert.equal(disk.records.filter(r=>r.id===attempted.id).length,1);console.log(JSON.stringify({storageFault:mode,state:status.state,savedCount:status.savedCount,records:1000,originalIdTimeTaskPreserved:true,noDuplicateCommittedRecord:true,manualWriteFailureNotAcknowledged:mode==='before-commit'}));
});
