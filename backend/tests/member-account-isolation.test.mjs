import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDayModelSettings} from '../src/day-model-settings.ts';
import {createDayConversations} from '../src/day-assistant-conversations.ts';
import {createDayAssistantHttp} from '../src/day-assistant-http.ts';
import {buildDayContext} from '../src/day-context.ts';

const date='2026-12-02';
const fingerprint=(user,workspace='fiction-workspace')=>createHash('sha256').update(JSON.stringify([user,workspace])).digest('hex');
const emptyDay=(count=1)=>buildDayContext({date,today:date,timezone:'UTC',trackingSince:date+'T00:00:00Z',partial:false,
  totalSeconds:0,sessions:[],summary:'',suggestion:null,experiment:null,previousExperimentDate:null,
  observations:Array.from({length:count},(_,i)=>({id:'fixture-'+i,at:date+'T09:'+String(i).padStart(2,'0')+':00Z',source:'manual',summary:'虚构现场观察。'+(count>1?'河岸观测仪器的编号与采样位置需要在每日清单中逐项核对。'.repeat(10):'样品已摆放在台面上。')}))},[]);
async function setup(t,{count=1,fixed=false}={}) {
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-member-isolation-')),path=join(dir,'tasks.json');
  const state={identity:fingerprint('fiction-user-a'),calls:[],beforeRead:undefined,beforeSend:undefined,afterSend:undefined};
  const member=async input=>{
    await state.beforeSend?.();await input.beforeMemberExecute?.();
    state.calls.push({question:input.question,history:input.history,phase:input.phase});
    await state.afterSend?.();
    const doc=JSON.parse(input.context),source=doc.pages?.flatMap(p=>p.evidence ?? [])[0];
    return {paragraphs:[{text:'虚构答复。',sourceIds:source ? [source.id] : []}]};
  };
  if(count>1)member.requestBudget=8000;
  const probe=async()=>state.identity;
  const models=createDayModelSettings(path,member,fixed ? undefined : probe),conversations=createDayConversations(path);
  const handler=createDayAssistantHttp(async()=>{await state.beforeRead?.();return emptyDay(count);},{model:member,models,conversations});
  const server=createServer(handler);server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,base=origin+'/api/v1/day-assistant';
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const request=async(route='',method='GET',body)=>{
    const response=await fetch(base+route,{method,headers:{origin,'Content-Type':'application/json'},...(body ? {body:JSON.stringify(body)} : {})});
    return {status:response.status,body:await response.json()};
  };
  const settings=async()=>(await request('/models')).body;
  const binding=settings=>({modelRevision:settings.revision,conversationScope:settings.profiles[0].conversationScope});
  const readConversation=settings=>request('/conversation?'+new URLSearchParams({date,...binding(settings)}));
  const post=(settings,fields={})=>request('','POST',{date,question:'虚构问题',history:[],...binding(settings),...fields});
  return {state,models,conversations,path,member,probe,request,settings,binding,readConversation,post};
}

test('external member/workspace switches rotate both revision and generation, including A to B to A',async t=>{
  const f=await setup(t),a=await f.settings();assert.equal(a.profiles[0].memberIdentity,'verified');
  const value=(await f.readConversation(a)).body;
  const privateText='fiction-user-a-only-history';
  assert.equal((await f.request('/conversation','PUT',{date,...f.binding(a),conversation:{...value,draft:'fiction-user-a-only-draft',
    exchanges:[{question:privateText,answer:{date,paragraphs:[{text:'fiction-user-a-only-answer',sourceIds:[]}],sources:[]}}]}})).status,200);
  assert.equal((await f.readConversation(a)).body.exchanges[0].question,privateText);
  assert.deepEqual(await f.settings(),a);
  assert.deepEqual(await createDayModelSettings(f.path,f.member,f.probe).read(),a);
  let previousState=a;
  for(const next of [fingerprint('fiction-user-b'),fingerprint('fiction-user-b','another-workspace'),fingerprint('fiction-user-a')]) {
    f.state.identity=next;
    const current=await f.settings();
    assert.notEqual(current.revision,a.revision);assert.notEqual(current.profiles[0].conversationScope,a.profiles[0].conversationScope);
    assert.notEqual(current.revision,previousState.revision);assert.notEqual(current.profiles[0].conversationScope,previousState.profiles[0].conversationScope);
    const stale=await f.readConversation(a);assert.equal(stale.status,409);assert.equal(stale.body.code,'MODEL_CONNECTION_CHANGED');
    assert.equal((await f.readConversation(current)).body.exchanges.length,0);
    const previous=f.state.calls.length;
    const rejected=await f.post(a,{history:[{role:'user',text:privateText},{role:'assistant',text:'old answer'}]});
    assert.equal(rejected.status,409);assert.equal(f.state.calls.length,previous);
    assert.equal((await f.post(current)).status,200);
    assert.deepEqual(f.state.calls.at(-1).history,[]);
    assert.doesNotMatch(JSON.stringify(current),/fiction-user|fiction-workspace|only-history|only-draft/);
    previousState=current;
  }
  assert.match(JSON.stringify(await f.conversations.read(date,a.profiles[0].conversationScope)),/fiction-user-a-only-history/,'old scope stays private without deletion or rebinding');
});

test('unverified identity exposes no scope and accepts only a single question with no prior history',async t=>{
  const f=await setup(t),a=await f.settings();f.state.identity=null;
  const unknown=await f.settings();assert.equal(unknown.profiles[0].memberIdentity,'unverified');assert.equal(unknown.profiles[0].conversationScope,undefined);
  assert.notEqual(unknown.revision,a.revision);assert.equal((await f.readConversation(a)).status,409);
  const single={date,question:'单次虚构问题',history:[],modelRevision:unknown.revision};
  assert.equal((await f.request('','POST',{...single,history:[{role:'user',text:'old secret'},{role:'assistant',text:'old reply'}]})).status,409);
  assert.equal((await f.request('','POST',{...single,conversationScope:a.profiles[0].conversationScope})).status,409);
  assert.equal(f.state.calls.length,0);
  assert.equal((await f.request('','POST',single)).status,200);assert.deepEqual(f.state.calls[0].history,[]);
  assert.equal((await f.request('','POST',{date,question:'legacy single question',history:[]})).status,200);
  assert.equal((await f.request('','POST',{date,question:'legacy history',history:[{role:'user',text:'old secret'},{role:'assistant',text:'old reply'}]})).status,409);
  await assert.rejects(f.conversations.read(date,undefined),{status:400});
  f.state.identity=fingerprint('fiction-user-a');const returned=await f.settings();assert.notEqual(returned.profiles[0].conversationScope,a.profiles[0].conversationScope);
});

test('identity changes during day loading or immediate execution reject before any material crosses the member boundary',async t=>{
  for(const edge of ['beforeRead','beforeSend'])await t.test(edge,async t=>{
    const f=await setup(t),a=await f.settings();
    f.state[edge]=async()=>{f.state.identity=fingerprint('fiction-user-b');};
    const response=await f.post(a);assert.equal(response.status,409);assert.equal(response.body.code,'MODEL_CONNECTION_CHANGED');assert.equal(f.state.calls.length,0);
  });
});

test('switching members after the first chronological batch stops all following batches and hides the old response',async t=>{
  const f=await setup(t,{count:36}),a=await f.settings();
  f.state.afterSend=async()=>{f.state.identity=fingerprint('fiction-user-b');};
  const response=await f.post(a);assert.equal(response.status,409);assert.equal(response.body.code,'MODEL_CONNECTION_CHANGED');
  assert.equal(f.state.calls.length,1);assert.equal(f.state.calls[0].phase,'chapter');
});

test('a member change while reading or writing persistent chat cannot return old-scope material to the new member',async t=>{
  for(const method of ['read','update'])await t.test(method,async t=>{
    const f=await setup(t),a=await f.settings(),value=(await f.readConversation(a)).body;
    const original=f.conversations[method];
    f.conversations[method]=async(...args)=>{const result=await original(...args);f.state.identity=fingerprint('fiction-user-b');return result;};
    const response=method==='read' ? await f.readConversation(a) : await f.request('/conversation','PUT',{date,...f.binding(a),conversation:{...value,draft:'private old draft'}});
    assert.equal(response.status,409);assert.equal(response.body.code,'MODEL_CONNECTION_CHANGED');
    assert.doesNotMatch(JSON.stringify(response.body),/private old draft|exchanges|pendingQuestion/);
  });
});

test('a deliberately injected fixed receiver retains legacy history semantics without claiming an external account',async t=>{
  const f=await setup(t,{fixed:true});
  const history=[{role:'user',text:'fixed receiver prior question'},{role:'assistant',text:'fixed receiver prior answer'}];
  assert.equal((await f.request('','POST',{date,question:'follow-up',history})).status,200);
  assert.deepEqual(f.state.calls[0].history,history);
});
