import test from 'node:test';
import assert from 'node:assert/strict';
import {openFictionHub,fiction} from '../../experiments/day-assistant/fixture.mjs';

test('Hub binds saved drafts and API history to the selected private scope, rejecting stale windows and old API clients',async t=>{
  const hub=await openFictionHub({model:async()=>({paragraphs:[{text:'member',sourceIds:[]}]})});t.after(()=>hub.close());
  const base=hub.origin+'/api/v1/day-assistant';
  async function request(path,method='GET',body) {
    return fetch(base+path,{method,headers:{origin:hub.origin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  }
  let settings=await (await request('/models')).json();
  const bind=()=>({date:fiction.date,modelRevision:settings.revision,conversationScope:settings.profiles.find(p=>p.id===settings.selected).conversationScope});
  const original=bind();
  let doc=await (await request('/conversation?'+new URLSearchParams(original))).json();
  doc={...doc,draft:'member-only',expanded:[]};
  assert.equal((await request('/conversation','PUT',{...original,conversation:doc})).status,200);
  assert.equal((await request('/conversation','PUT',{...original,conversation:doc})).status,409);
  settings=await (await request('/models','PUT',{id:'gemini',revision:settings.revision,provider:'gemini',label:'A',model:'fiction',baseUrl:'http://127.0.0.1:19099',apiKey:'A-only'})).json();
  const accountA=bind();
  doc=await (await request('/conversation?'+new URLSearchParams(accountA))).json();
  assert.equal(doc.draft,'');
  await request('/conversation','PUT',{...accountA,conversation:{...doc,draft:'account A only'}});
  settings=await (await request('/models','PUT',{id:'gemini',revision:settings.revision,provider:'gemini',label:'B',model:'fiction',baseUrl:'http://127.0.0.1:19099',apiKey:'B-only'})).json();
  const accountB=bind();assert.notEqual(accountB.conversationScope,accountA.conversationScope);
  assert.equal((await (await request('/conversation?'+new URLSearchParams(accountB))).json()).draft,'');
  assert.equal((await request('/conversation','PUT',{...accountA,conversation:{...doc,draft:'late stale'}})).status,409);
  assert.equal((await request('','POST',{date:fiction.date,question:'old UI draft',history:[{role:'user',text:'A only'},{role:'assistant',text:'A only'}],modelRevision:settings.revision})).status,409);
  assert.equal((await request('','POST',{...accountB,question:'stale account',conversationScope:accountA.conversationScope,history:[]})).status,409);
  assert.equal((await request('','POST',{date:fiction.date,question:'legacy codex',history:[]})).status,200);
});
