import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createDemoServer} from '../../backend/src/service.ts';
const day='2026-12-02',start=Date.parse(day+'T00:00:00Z');
const item=(i,source='automatic')=>({id:randomUUID(),source,capturedAt:new Date(start+i*1000).toISOString(),taskId:null,summary:'Fiction checkpoint '+i,nextStep:'',progress:null,completedParts:[],...(source==='automatic'?{appName:'Fixture Editor'}:{})});
async function until(predicate) {const end=Date.now()+10000;while(!await predicate()) {if(Date.now()>end)throw Error('isolated recorder did not reach expected state');await delay(10);}}
for(const protectedOnly of [false,true]) test(`real Hub manual POST and automatic recorder share ${protectedOnly?'protected overflow':'normal archive'} rollover without loss across restart`,async t=>{
 const dir=await mkdtemp(join(tmpdir(),'focusdesk-hub-rollover-')),file=join(dir,'tasks.json');t.after(()=>rm(dir,{recursive:true,force:true}));
 const tasks=[{id:'book',title:'Fiction Notes.pdf',status:'todo',due_at:null},{id:'last',title:'Last task',status:'todo',due_at:null}];
 await writeFile(file,JSON.stringify({date:day,timezone:'UTC',tasks}));
 const original=Array.from({length:protectedOnly?1000:999},(_,i)=>item(i,protectedOnly?'manual':'automatic'));
 if(protectedOnly){original[1]={...item(1),taskId:'book',readingSection:'Confirmed',readingConfirmed:true};original[2]=item(2);original[3]={...item(3),taskId:'book'};original[4]={...item(4),taskId:'last'};}
 await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:original}));
 let server,origin,position=2;
 async function launch(){server=createDemoServer({dataPath:file,distPath:dir,now:()=>start+3_600_000,recorderDriver:{support:async()=>({supported:true,message:''}),pollMs:5,open:async()=>({capture:async()=>({app:'Preview',image:'fixture-'+position,pageKey:'fiction-notes',pageTitle:'Fiction Notes.pdf',document:{title:'Fiction Notes.pdf',section:'Methods',position:{page:position,total:20},passages:['This fictional document describes a controlled storage experiment.','Every synthetic page is isolated from personal data.']}}),close(){}})},aiSourceFactory:()=>({poll:async()=>[]})});server.listen(0,'127.0.0.1');await once(server,'listening');origin='http://127.0.0.1:'+server.address().port;}
 async function shutdown(){await server.stopRecording();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await launch();t.after(()=>server.listening?shutdown():undefined);
 const request=(route,method='GET',body)=>fetch(origin+'/api/v1/'+route,{method,headers:{origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const get=async(route)=>(await request(route)).json();
 if(protectedOnly){assert.equal((await request('activity-attribution','PATCH',{target:{kind:'checkpoint',id:original[2].id},action:'assign',taskId:null,revision:null})).status,200);const {config}=await get('project-progress');assert.equal((await request('project-progress','PUT',{action:'pin',taskId:'book',revision:config.revision})).status,200);}
 assert.equal((await request('recorder','POST',{action:'start'})).status,200);
 const newManual=Array.from({length:11},(_,i)=>item(1100+i,'manual'));
 const replies=await Promise.all([...newManual,...newManual.slice(0,3)].map(row=>request('checkpoints','POST',row)));
 assert.ok(replies.every(response=>response.status===200));
 await until(async()=>(await get('recorder')).savedCount>=1);position=3;await until(async()=>(await get('recorder')).savedCount>=2);await server.stopRecording();
 const status=await get('recorder'),before=await get('checkpoints?limit=2000');assert.equal(status.savedCount,2);assert.equal(before.records.length,original.length+13);assert.equal(new Set(before.records.map(r=>r.id)).size,before.records.length);assert.ok(before.records.some(r=>r.source==='automatic'&&(r.readingPosition?.page ?? r.activityEvidence?.position?.page)===3));
 assert.ok(!status.message.includes('已满'));assert.ok(before.capacity.used<=1000);
 const active=JSON.parse(await readFile(file+'.checkpoints.json','utf8'));
 if(protectedOnly){assert.deepEqual(active.records,original);assert.equal(before.capacity.overflow,13);for(const key of active.overflow){const path=file+'.checkpoints.json.overflow-'+key+'.json';assert.ok(JSON.parse(await readFile(path,'utf8')).records.length<=100);if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o777,0o600);}}
 else {assert.ok(before.capacity.archived>=100);assert.ok(active.archives.length>=1);}
 const context=await get('day-assistant?date='+day);const evidence=context.pages.flatMap(p=>p.evidence);assert.ok(evidence.some(e=>e.text.includes(original[5].summary)));assert.ok(evidence.some(e=>e.text.includes(newManual[0].summary)));
 await shutdown();await launch();const after=await get('checkpoints?limit=2000');assert.deepEqual(new Set(after.records.map(r=>r.id)),new Set(before.records.map(r=>r.id)));
 for(const row of [original[5],newManual[0]])assert.equal((await request('checkpoints','POST',row)).status,200);
 assert.equal((await get('checkpoints?limit=2000')).records.length,before.records.length);
 if(!protectedOnly){const preview=await get('checkpoints?archive=preview');assert.ok(preview.count>0);assert.equal((await request('checkpoints','POST',{action:'archive',key:preview.key})).status,200);assert.equal((await request('checkpoints','POST',{action:'archive',key:preview.key})).status,200);assert.equal((await get('checkpoints?limit=2000')).records.length,before.records.length);}
 const files=await readdir(dir);console.log(JSON.stringify({case:protectedOnly?'all-protected':'normal',records:before.records.length,autoSaved:status.savedCount,manualSaved:11,capacity:before.capacity,archiveFiles:files.filter(p=>p.includes('.archive-')).length,overflowFiles:files.filter(p=>p.includes('.overflow-')).length,restartNoLoss:true,retriesNoDuplicates:true,oldAndNewEvidenceReachable:true}));
});
