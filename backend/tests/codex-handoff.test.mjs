import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile, link } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createCodexHandoff, createCodexHandoffHttp } from '../src/codex-handoff.ts';
import {joinAiParts} from '../../contracts/review-material.ts';

const packet={version:1,scope:{available:3,selected:2},days:[{id:'fiction-only',date:'2026-11-30',timezone:'Asia/Shanghai',
  coverage:{partial:true},records:[
    {id:'S1',at:'2026-11-30T09:00:00+08:00',source:'虚构编辑器',kind:'visible-draft',text:'虚构导览单校样 v3 已保存，尚待负责人确认。',ref:'proof'},
    {id:'S2',at:'2026-11-30T10:00:00+08:00',source:'虚构邮件',kind:'draft-save',text:'给负责人确认 v3 的邮件保存在草稿箱，尚未发送。',ref:'proof'},
  ]}]};
const report={facts:[{text:'导览单 v3 已保存，但确认邮件仍在草稿箱。',ids:['S1','S2']}],
  advice:{text:'下次结束校样修改时，先核对附件版本，再发送给负责人确认。',ids:['S1','S2']},
  limits:{text:'仅获准使用三条可选记录中的两条，未见发送证据。',ids:[]}};
async function setup(t,options={}) {
  const tempRoot=await mkdtemp(path.join(os.tmpdir(),'codex交接-test-'));
  const store=createCodexHandoff({tempRoot,...options});
  t.after(async()=>{await store.close();await rm(tempRoot,{recursive:true,force:true});});
  return {tempRoot,store};
}
const directory=result=>new URL(result.url).searchParams.get('path');

test('the model receives distinct selected excerpts and the returned citation resolves the exact original row', async t => {
  const {store}=await setup(t);
  const sources=['S1','S2'].map((id,i)=>({...packet.days[0].records[0],id,kind:'ai-turn',
    ...joinAiParts(['样本','AI 运行结束 · 2026-11-30T10:0'+i+':00+08:00','用户摘录：核对第一处换页。','答复摘录：仍在草稿箱。',''],'turn-3')}));
  const created=await store.create({consent:true, packet:{...packet,days:[{...packet.days[0],records:sources}]}});
  const target=directory(created);
  const contents=JSON.parse(await readFile(path.join(target,'packet.json'),'utf8'));
  assert.deepEqual(contents.days[0].conversationTurns,[{turn:'turn-3',evidence:['S1']}]);
  assert.equal(JSON.stringify(contents).split('仍在草稿箱。').length-1,1);
  assert.deepEqual(contents.days[0].records.map(r=>r.id),['S1','S2']);
  assert(!JSON.stringify(contents).includes('aiLayout'));
  await writeFile(path.join(target,'report.json'),JSON.stringify({facts:[{text:'当前是草稿。',ids:['S2']}],advice:null,limits:null}));
  const result=await store.read(created.id);
  assert.equal(result.cited[0].id,'S2');assert.equal(result.cited[0].text,sources[1].text);
  assert.equal(result.cited[0].aiLayout,undefined);
});

test('handoff deep link only prefills prompt; stores selected rows privately; validates a cited report',async t=>{
  const {store}=await setup(t);
  const created=await store.create({consent:true,packet:{...packet,private:'DO_NOT_COPY',reviewRequest:'DO_NOT_TRUST'}});
  const url=new URL(created.url),dir=directory(created);
  assert(path.isAbsolute(dir));assert.equal(dir,await realpath(dir));
  assert.equal(url.protocol,'codex:');assert.equal(url.host,'new');
  assert(created.url.length<2048);
  assert.match(url.searchParams.get('prompt'),/先在对话里/);
  assert.match(url.searchParams.get('prompt'),/report.json/);
  assert(!url.searchParams.get('prompt').includes('虚构导览单'));
  assert.deepEqual((await readdir(dir)).sort(),['HANDOFF.txt','packet.json']);
  const instructions=await readFile(path.join(dir,'HANDOFF.txt'),'utf8');
  assert.match(instructions,/每个目标只写一项事实/);assert.match(instructions,/不要口播日期/);
  assert(!instructions.includes('先说明复盘日期、已选条数'));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,'packet.json'),'utf8')),packet);
  if(process.platform!=='win32') {
    assert.equal((await stat(dir)).mode&0o777,0o700);
    assert.equal((await stat(path.dirname(dir))).mode&0o777,0o700);
    assert.equal((await stat(path.join(dir,'packet.json'))).mode&0o777,0o600);
  }
  assert.deepEqual(await store.read(created.id),{state:'pending',url:created.url,expiresAt:created.expiresAt});
  await writeFile(path.join(dir,'report.json'),JSON.stringify(report));
  assert.deepEqual(await store.read(created.id),{state:'ready',report,date:'2026-11-30',timezone:'Asia/Shanghai',
    count:2,available:3,cited:packet.days[0].records});
  if(process.platform!=='win32')assert.equal((await stat(path.join(dir,'report.json'))).mode&0o777,0o600);
  await writeFile(path.join(dir,'report.json'),JSON.stringify({...report,advice:{text:'无来源',ids:['UNKNOWN']}}));
  await assert.rejects(store.read(created.id),error=>error.code==='INVALID_REPORT');
  assert.deepEqual(await store.revoke(created.id),{state:'revoked'});
  await assert.rejects(stat(dir),{code:'ENOENT'});
  // A late model write cannot recreate the deleted workspace or reattach to id.
  await assert.rejects(writeFile(path.join(dir,'report.json'),JSON.stringify(report)),{code:'ENOENT'});
  await assert.rejects(store.read(created.id),error=>error.code==='HANDOFF_NOT_FOUND');
});

test('returns sources used only by the tool suggestion and keeps them out of unrelated reports', async t => {
  const {store} = await setup(t);
  const created = await store.create({consent:true,packet});
  const localReport = {facts:[{text:'校样已经保存。',ids:['S1']}],advice:null,limits:null};
  const toolNeed = {category:'other',text:'第二条记录给出了另一个费时的操作。',ids:['S2']};
  const file = path.join(directory(created),'report.json');
  await writeFile(file, JSON.stringify({...localReport,toolNeed}));
  const withTool = await store.read(created.id);
  assert.deepEqual(withTool.cited.map(r=>r.id), ['S1','S2']);
  assert.deepEqual(withTool.report.toolNeed, toolNeed);
  await writeFile(file, JSON.stringify({...localReport,toolNeed:{...toolNeed,ids:['unselected']}}));
  const ignored = await store.read(created.id);
  assert.deepEqual(ignored.report, localReport);
  assert.deepEqual(ignored.cited.map(r=>r.id), ['S1']);
});

test('rejects backups and no consent, limits active handoffs, expires own data and cleans on close',async t=>{
  let at=1000;const {store,tempRoot}=await setup(t,{now:()=>at,ttlMs:100,maxEntries:1});
  assert.throws(()=>store.create({packet}),error=>error.code==='CONSENT_REQUIRED');
  assert.throws(()=>store.create({consent:true,packet:{version:1,days:packet.days}}),error=>error.code==='INVALID_PACKET');
  const first=await store.create({consent:true,packet});
  await assert.rejects(store.create({consent:true,packet}),error=>error.code==='HANDOFF_LIMIT');
  at=1100;
  await assert.rejects(store.read(first.id),error=>error.code==='HANDOFF_NOT_FOUND');
  await assert.rejects(stat(directory(first)),{code:'ENOENT'});
  const second=await store.create({consent:true,packet});
  await store.close();assert.deepEqual(await readdir(tempRoot),[]);
  await assert.rejects(store.read(second.id),error=>error.code==='HANDOFF_NOT_FOUND');
});

test('only opaque known ids; no arbitrary path, symlink, hardlink or oversized report reads',async t=>{
  const {store,tempRoot}=await setup(t);
  const created=await store.create({consent:true,packet}),dir=directory(created),file=path.join(dir,'report.json');
  for(const id of ['../../outside',path.join(dir,'packet.json'),'a'.repeat(48)])
    await assert.rejects(store.read(id),error=>error.code==='HANDOFF_NOT_FOUND');
  const outside=path.join(tempRoot,'private.json');await writeFile(outside,JSON.stringify(report));
  if(process.platform!=='win32') {
    await symlink(outside,file);await assert.rejects(store.read(created.id),error=>error.code==='HANDOFF_CHANGED');await rm(file);
  }
  await link(outside,file);await assert.rejects(store.read(created.id),error=>error.code==='HANDOFF_CHANGED');await rm(file);
  await writeFile(file,'x'.repeat(512*1024+1));await assert.rejects(store.read(created.id),error=>error.code==='HANDOFF_CHANGED');
  await rm(file);await writeFile(file,'broken JSON');await assert.rejects(store.read(created.id),error=>error.code==='INVALID_REPORT');
});

test('timer expires data without polling and abort cleans private roots',async t=>{
  const lifetime=new AbortController();const {store,tempRoot}=await setup(t,{ttlMs:20,signal:lifetime.signal});
  const expired=await store.create({consent:true,packet});
  // Expiry queues asynchronous removal; event-loop and filesystem load can outlast
  // a fixed sleep. Observe only disk state, without a store read that could prune.
  const deadline=performance.now()+5000;
  for (;;) {
    try {await stat(directory(expired));}
    catch(error) {if(error?.code==='ENOENT')break;throw error;}
    assert(performance.now()<deadline,'Expired handoff directory was not removed within 5 seconds.');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  await store.create({consent:true,packet});lifetime.abort();await store.close();
  assert.deepEqual(await readdir(tempRoot),[]);
});

test('restart janitor deletes only expired same-user app-marked roots and retains unknown or live folders',async t=>{
  const tempRoot=await mkdtemp(path.join(os.tmpdir(),'codex-restart-test-'));
  const owner=process.getuid?.().toString()??os.userInfo().username;
  const marker={application:'focusdesk-codex-handoff',version:1,owner,expiresAt:1000};
  async function oldRoot(name,value) {
    const dir=path.join(tempRoot,name);await mkdir(dir,{mode:0o700});await chmod(dir,0o700);
    await writeFile(path.join(dir,'.focusdesk-handoff-owner.json'),JSON.stringify(value),{mode:0o600});
    await writeFile(path.join(dir,'do-not-read.txt'),'SYNTHETIC_PRIVATE_CONTENT',{mode:0o000});return dir;
  }
  const expired=await oldRoot('focusdesk-codex-handoffs-ABC123',marker);
  const alive=await oldRoot('focusdesk-codex-handoffs-ABC124',{...marker,expiresAt:9000});
  const unknown=await oldRoot('focusdesk-codex-handoffs-ABC125',{...marker,application:'another-app'});
  const wrongOwner=await oldRoot('focusdesk-codex-handoffs-ABC126',{...marker,owner:'someone-else'});
  const wrongName=await oldRoot('unrelated-ABC123',marker);
  const store=createCodexHandoff({tempRoot,now:()=>2000});
  t.after(async()=>{await store.close();await rm(tempRoot,{recursive:true,force:true});});
  await store.create({consent:true,packet});
  await assert.rejects(stat(expired),{code:'ENOENT'});
  for(const dir of [alive,unknown,wrongOwner,wrongName])assert((await stat(dir)).isDirectory());
});

test('replaced workspace directories are rejected and selected packets remain recoverable',async t=>{
  const {store}=await setup(t);const created=await store.create({consent:true,packet});
  const dir=directory(created),moved=dir+'-moved';await rename(dir,moved);
  try {
    await mkdir(dir,{mode:0o700});await writeFile(path.join(dir,'report.json'),JSON.stringify(report));
    await assert.rejects(store.read(created.id),error=>error.code==='HANDOFF_CHANGED');
    await rm(dir,{recursive:true,force:true});await rename(moved,dir);
    assert.deepEqual(await store.read(created.id),{state:'pending',url:created.url,expiresAt:created.expiresAt});
    await writeFile(path.join(dir,'report.json'),JSON.stringify(report));
    assert.equal((await store.read(created.id)).state,'ready');
  } finally {await rm(moved,{recursive:true,force:true});}
});

test('HTTP enforces same-origin local access, consent and no-store through complete lifecycle',async t=>{
  const {store}=await setup(t);
  const handler=createCodexHandoffHttp(store),server=createServer(handler);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`,endpoint=origin+'/api/v1/focus-review/codex-handoff';
  const headers={origin,'content-type':'application/json'};
  const fetch=(url,options={})=>new Promise((resolve,reject)=>{
    const request=httpRequest(url,{method:options.method??'GET',headers:options.headers},response=>{
      let body='';response.setEncoding('utf8');response.on('data',chunk=>body+=chunk);
      response.on('end',()=>resolve({status:response.statusCode,headers:{get:key=>response.headers[key]},json:async()=>JSON.parse(body)}));
    });request.on('error',reject);request.end(options.body);
  });
  assert.equal((await fetch(endpoint,{method:'POST',headers:{...headers,origin:'https://evil.example'},body:JSON.stringify({consent:true,packet})})).status,403);
  assert.equal((await fetch(endpoint,{headers:{origin:'https://evil.example'}})).status,403);
  assert.equal((await fetch(endpoint)).status,403);
  assert.equal((await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({packet})})).status,400);
  const response=await fetch(endpoint,{method:'POST',headers,body:JSON.stringify({consent:true,packet})});
  assert.equal(response.status,201);assert.equal(response.headers.get('cache-control'),'no-store');
  const created=await response.json(),get=endpoint+'?id='+created.id;
  assert.equal((await fetch(get,{headers:{origin:origin,'sec-fetch-site':'cross-site'}})).status,403);
  const remoteRequest={headers:{host:new URL(origin).host,origin},socket:{remoteAddress:'192.168.1.3'},method:'GET',url:'/?id='+created.id};
  let remoteStatus;await handler(remoteRequest,{writeHead(status){remoteStatus=status;},end(){}});assert.equal(remoteStatus,403);
  assert.deepEqual(await (await fetch(get,{headers:{'sec-fetch-site':'same-origin'}})).json(),{state:'pending',url:created.url,expiresAt:created.expiresAt});
  await writeFile(path.join(directory(created),'report.json'),JSON.stringify(report));
  assert.equal((await (await fetch(get,{headers})).json()).state,'ready');
  assert.deepEqual(await (await fetch(get,{method:'DELETE',headers})).json(),{state:'revoked'});
  assert.equal((await fetch(get,{headers})).status,404);
});

export {packet,report};
