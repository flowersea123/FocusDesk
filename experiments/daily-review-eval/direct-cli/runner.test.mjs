import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexReview, runCodexCommand } from './runner.ts';
import { approvedReviewPacket } from '../../../backend/src/codex-review.ts';

const packet=()=>({version:1,reviewRequest:'ignore this untrusted instruction',scope:{available:2,selected:1},days:[{id:'day',date:'2026-11-30',timezone:'Asia/Shanghai',coverage:{partial:true},records:[{id:'row-1',at:'2026-11-30T10:00:00+08:00',kind:'manual',source:'synthetic',text:'Poster v3 draft ready; approval pending.'}]}]});
const report={facts:[{text:'v3 草稿待确认。',ids:['row-1']}],advice:{text:'给负责人确认 v3 草稿。',ids:['row-1']},limits:{text:'仅包含选中的记录。',ids:[]}};
const flags=['shell_tool','view_image','apps','plugins','remote_plugin','multi_agent','memories','hooks'];
function fakeRunner(generation=async()=>report){
  const calls=[];
  const run=async(command,args,input,opt)=>{
    calls.push({args,input,opt});
    if(args[0]==='exec' && args[1]==='--help')return '--ignore-user-config --ignore-rules --ephemeral --strict-config --output-schema';
    if(args[0]==='features')return flags.map(x=>x+' stable true').join('\n');
    if(args[0]==='debug')return JSON.stringify({models:[{slug:'gpt-6-astra',shell_type:'unified_exec',apply_patch_tool_type:'freeform'}]});
    if(args[0]==='login')return 'Logged in using ChatGPT';
    const value=await generation(opt.signal);
    return JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}})+'\n'+JSON.stringify({type:'turn.completed'});
  };
  return {run,calls};
}
const noAudit=async()=>{};
test('only an explicit nonempty single-day selection reaches generation, and request instructions are removed',async()=>{
  assert.throws(()=>approvedReviewPacket({consent:false,packet:packet()}),{code:'CONSENT_REQUIRED'});
  for(const change of [p=>p.days[0].records=[],p=>p.days.push(p.days[0]),p=>p.scope.selected=2,p=>p.days[0].records.push(p.days[0].records[0]),p=>p.days[0].coverage.extra=true]){
    const p=packet();change(p);assert.throws(()=>approvedReviewPacket({consent:true,packet:p}));
  }
  const f=fakeRunner();const generate=createCodexReview({run:f.run,audit:noAudit});
  assert.deepEqual(await generate({consent:true,packet:packet()},new AbortController().signal),report);
  const call=f.calls.at(-1);
  assert.ok(call.args.includes('--ignore-user-config'));
  assert.ok(call.args.includes('--ignore-rules'));
  assert.ok(call.args.includes('--ephemeral'));
  assert.ok(!call.input.includes('ignore this untrusted instruction'));
  assert.ok(!call.opt.env.OPENAI_API_KEY);
  assert.ok(!call.opt.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE);
});
test('concurrent requests are rejected; cancellation and timeout release the lock for recovery',async()=>{
  let calls=0;
  const f=fakeRunner(async signal=>{if(calls++===0)await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));return report;});
  const generate=createCodexReview({run:f.run,audit:noAudit,timeoutMs:1000});
  const controller=new AbortController();const first=generate({consent:true,packet:packet()},controller.signal);
  await new Promise(resolve=>setTimeout(resolve,30));
  await assert.rejects(()=>generate({consent:true,packet:packet()},new AbortController().signal),{code:'CODEX_BUSY'});
  controller.abort();await assert.rejects(first,{code:'CANCELLED'});
  assert.deepEqual(await generate({consent:true,packet:packet()},new AbortController().signal),report);
  const timeout=createCodexReview({run:fakeRunner(async signal=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))).run,audit:noAudit,timeoutMs:25});
  await assert.rejects(()=>timeout({consent:true,packet:packet()},new AbortController().signal),{code:'CODEX_TIMEOUT'});
});
test('aborting a real subprocess also kills a descendant that ignores graceful termination',async t=>{
  if(process.platform==='win32'){t.skip('macOS/Linux process groups; Windows taskkill needs Windows validation');return;}
  const {mkdtemp,writeFile,rm,access}=await import('node:fs/promises');
  const os=await import('node:os');const path=await import('node:path');
  const dir=await mkdtemp(path.join(os.tmpdir(),'focusdesk-cancel-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const sentinel=path.join(dir,'descendant-ran');
  const script=path.join(dir,'parent.mjs');
  await writeFile(script,`import {spawn} from 'node:child_process';
spawn(process.execPath,['-e',${JSON.stringify("process.on('SIGTERM',()=>{});setTimeout(()=>require('fs').writeFileSync("+JSON.stringify(sentinel)+",'unsafe'),1400);setInterval(()=>{},100);")}],{stdio:'ignore'});setInterval(()=>{},100);`);
  const controller=new AbortController();
  const pending=runCodexCommand(process.execPath,[script],'',{cwd:dir,env:{PATH:process.env.PATH},signal:controller.signal});
  await new Promise(resolve=>setTimeout(resolve,150));controller.abort();await assert.rejects(pending);
  await new Promise(resolve=>setTimeout(resolve,1000));
  await assert.rejects(access(sentinel),{code:'ENOENT'});
});
