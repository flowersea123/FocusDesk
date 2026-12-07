import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createCheckpointStore,CHECKPOINT_LIMIT,CHECKPOINT_OVERFLOW_CHUNK} from '../src/checkpoint-store.ts';
const row=(i,source='automatic')=>({id:randomUUID(),capturedAt:new Date(1_800_000_000_000+i).toISOString(),source,taskId:null,summary:'Fiction record '+i,nextStep:'',progress:null,completedParts:[],...(source==='automatic'?{appName:'Fixture Editor'}:{})});
async function setup(t,rows) {const dir=await mkdtemp(join(tmpdir(),'focusdesk-rollover-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'tasks.json');await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:rows}));return {dir,file,store:createCheckpointStore(file)};}

test('concurrent writes cross 1000 through archive rollover, with old and archived IDs remaining idempotent after restart',async t=>{
 const original=Array.from({length:999},(_,i)=>row(i));const {file,store}=await setup(t,original);
 const arrivals=Array.from({length:21},(_,i)=>row(1000+i));await Promise.all([...arrivals,...arrivals.slice(0,5),original[0]].map(item=>store.add(item)));
 const disk=JSON.parse(await readFile(file+'.checkpoints.json','utf8'));assert.equal(disk.records.length,920);assert.equal(disk.archives.length,1);
 let restarted=createCheckpointStore(file),history=await restarted.history();assert.equal(history.records.length,1020);assert.equal(new Set(history.records.map(r=>r.id)).size,1020);
 await restarted.add(original[0]);await assert.rejects(restarted.add({...original[0],summary:'changed'}),{status:409});
 assert.equal((await restarted.history()).records.length,1020);assert.ok((await restarted.read()).records.some(r=>r.id===original[0].id));
});

test('all protected active records remain in place while manual and automatic additions continue in bounded durable pages',async t=>{
 const original=Array.from({length:CHECKPOINT_LIMIT},(_,i)=>row(i,'manual'));
 original[1]={...row(1),taskId:'book',readingSection:'Method',readingConfirmed:true};original[2]=row(2);original[3]={...row(3),taskId:'pinned'};original[4]={...row(4),taskId:'last'};
 const {dir,file,store}=await setup(t,original),policy={protectedIds:new Set([original[2].id]),pinned:'pinned',tasks:[]};
 const arrivals=Array.from({length:205},(_,i)=>row(2000+i,i===204?'manual':'automatic'));
 await Promise.all([...arrivals,...arrivals.slice(0,10)].map(item=>store.add(item,undefined,policy)));
 const disk=JSON.parse(await readFile(file+'.checkpoints.json','utf8'));assert.deepEqual(disk.records,original);assert.equal(disk.overflow.length,3);
 const lengths=[];for(const name of await readdir(dir)) if(name.includes('.overflow-')) {const path=join(dir,name),chunk=JSON.parse(await readFile(path,'utf8'));lengths.push(chunk.records.length);assert.ok(chunk.records.length<=CHECKPOINT_OVERFLOW_CHUNK);if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o777,0o600);}
 assert.deepEqual(lengths.sort((a,b)=>b-a),[100,100,5]);
 const restarted=createCheckpointStore(file),history=await restarted.history();assert.equal(history.records.length,1205);assert.deepEqual(history.capacity,{used:1000,limit:1000,archived:0,overflow:205});
 await restarted.add(arrivals[0]);assert.equal((await restarted.read()).records.length,1205);await restarted.remove(arrivals[0].id);assert.equal((await restarted.read()).records.length,1204);
});

for(const protectedOnly of [false,true]) test(`failed final index commit preserves all previous records and retry reuses its durable ${protectedOnly?'overflow':'archive'} page`,async t=>{
 const original=Array.from({length:1000},(_,i)=>row(i,protectedOnly?'manual':'automatic'));
 const {dir,file,store}=await setup(t,original),arrival=row(1001);
 const rename=fs.rename;let fail=true;
 fs.rename=async(source,destination)=>{if(fail&&destination===file+'.checkpoints.json') {fail=false;throw Error('fiction disk fault before atomic switch');}return rename(source,destination);};syncBuiltinESMExports();
 try {await assert.rejects(store.add(arrival),{status:503});}finally{fs.rename=rename;syncBuiltinESMExports();}
 const old=await createCheckpointStore(file).read();assert.equal(old.records.length,1000);assert.ok(original.every(r=>old.records.some(x=>x.id===r.id)));
 await createCheckpointStore(file).add(arrival);const restarted=createCheckpointStore(file);await restarted.add(arrival);assert.equal((await restarted.read()).records.length,1001);
 assert.equal((await readdir(dir)).filter(name=>name.includes(protectedOnly?'.overflow-':'.archive-')).length,1);
});

test('failure reported after an overflow tail rename stays idempotent on retry and restart',async t=>{
 const original=Array.from({length:1000},(_,i)=>row(i,'manual'));const {file,store}=await setup(t,original);await store.add(row(1001));const arrival=row(1002),rename=fs.rename;
 fs.rename=async(source,destination)=>{await rename(source,destination);if(destination.includes('.overflow-'))throw Error('fiction response lost after durable commit');};syncBuiltinESMExports();
 try {await assert.rejects(store.add(arrival),{status:503});}finally{fs.rename=rename;syncBuiltinESMExports();}
 const restarted=createCheckpointStore(file);assert.equal((await restarted.read()).records.length,1002);await restarted.add(arrival);assert.equal((await restarted.read()).records.length,1002);
});

test('explicit deletion and later reuse of an overflow page first ID cannot overwrite its other records',async t=>{
 const original=Array.from({length:1000},(_,i)=>row(i,'manual')),{file,store}=await setup(t,original);
 const cold=Array.from({length:200},(_,i)=>row(2000+i));
 const first='a'.repeat(64),last='b'.repeat(64);
 await writeFile(file+'.checkpoints.json.overflow-'+first+'.json',JSON.stringify({version:1,records:cold.slice(1,100)}));
 await writeFile(file+'.checkpoints.json.overflow-'+last+'.json',JSON.stringify({version:1,records:cold.slice(100)}));
 await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:original,overflow:[first,last]}));
 await store.add(cold[0]);const restored=await createCheckpointStore(file).read();assert.equal(restored.records.length,1200);assert.ok(cold.every(r=>restored.records.some(x=>x.id===r.id)));
});
