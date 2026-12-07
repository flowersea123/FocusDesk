import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDayModelSettings as createSettings } from '../src/day-model-settings.ts';
// Configuration fixtures have a fixed, invented member; they never depend on
// the developer machine being signed in or inspect its real authorization.
const createDayModelSettings=dataPath=>createSettings(dataPath,undefined,async()=> '1'.repeat(64));

async function workspace(t) {
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-connection-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return join(dir,'tasks.json');
}
const example={provider:'openai-compatible',label:'虚构模型',model:'fiction-model',baseUrl:'http://127.0.0.1:19099/v1'};
test('settings survive restart, omit secrets in all public states, and bind keys to the complete destination',async t=>{
  const path=await workspace(t), store=createDayModelSettings(path);
  const initial=await store.read();
  assert.equal(initial.selected,'codex'); assert.equal(initial.profiles.length,4);
  const saved=await store.update({...example,revision:initial.revision,apiKey:'fictional-secret'});
  assert.equal(saved.profiles.at(-1).hasApiKey,true);
  assert.ok(!JSON.stringify(saved).includes('fictional-secret'));
  assert.deepEqual(await createDayModelSettings(path).read(),saved);
  if (process.platform!=='win32') assert.equal((await stat(path+'.day-models.json')).mode & 0o777,0o600);
  const changed=await store.update({...example,id:saved.selected,revision:saved.revision,baseUrl:example.baseUrl+'/another'});
  assert.equal(changed.profiles.at(-1).hasApiKey,false);
  assert.ok(!(await readFile(path+'.day-models.json','utf8')).includes('fictional-secret'));
  const reset=await store.update({id:changed.selected,revision:changed.revision},true);
  assert.equal(reset.selected,'codex'); assert.equal(reset.profiles.length,4);
});
test('two concurrent saves cannot overwrite each other or send to a new default by accident',async t=>{
  const store=createDayModelSettings(await workspace(t));
  const {revision}=await store.read();
  const replies=await Promise.allSettled(['one','two'].map(label=>store.update({...example,label,revision})));
  assert.equal(replies.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(replies.find(x=>x.status==='rejected').reason.status,409);
  await assert.rejects(store.resolve(revision),{status:409});
});
test('configuration validation and recovery fail locally before an answer is attempted',async t=>{
  const path=await workspace(t), store=createDayModelSettings(path);
  const {revision}=await store.read();
  for (const baseUrl of ['http://gateway.example/v1','https://user:pass@example.org','https://example.org/v1?key=fiction','https://example.org/v1/chat/completions']) {
    await assert.rejects(store.update({...example,baseUrl,revision}),{status:400});
  }
  await assert.rejects(store.resolve(revision,'gemini'),{status:400});
  await writeFile(path+'.day-models.json','{"profiles":[]}');
  await assert.rejects(createDayModelSettings(path).read(),{status:503});
});
test('credential changes isolate account history while labels and normal restarts retain their scope',async t=>{
  const path=await workspace(t), store=createDayModelSettings(path);
  let state=await store.read();
  assert.ok(state.profiles.every(p=>p.conversationScope));
  state=await store.update({...example,revision:state.revision,apiKey:'account-a'});
  const original=state.profiles.at(-1).conversationScope;
  state=await store.update({...example,id:state.selected,revision:state.revision,label:'renamed'});
  assert.equal(state.profiles.at(-1).conversationScope,original);
  assert.deepEqual(await createDayModelSettings(path).read(),state);
  state=await store.update({...example,id:state.selected,revision:state.revision,apiKey:'account-b'});
  const second=state.profiles.at(-1).conversationScope;
  assert.notEqual(second,original);
  assert.ok(!JSON.stringify(state).includes('account-b'));
  state=await store.update({...example,id:state.selected,revision:state.revision,clearKey:true});
  assert.notEqual(state.profiles.at(-1).conversationScope,second);
});
test('legacy settings gain stable private scopes before the first read returns',async t=>{
  const path=await workspace(t), store=createDayModelSettings(path);
  const state=await store.read();
  const legacy=JSON.parse(await readFile(path+'.day-models.json','utf8'));
  for (const row of legacy.profiles) delete row.conversationScope;
  await writeFile(path+'.day-models.json',JSON.stringify(legacy));
  const migrated=await createDayModelSettings(path).read();
  assert.equal(migrated.selected,state.selected);
  assert.ok(migrated.profiles.every(p=>p.conversationScope));
  assert.deepEqual(await createDayModelSettings(path).read(),migrated);
  const both=await Promise.all([createDayModelSettings(await workspace(t)).read(),createDayModelSettings(await workspace(t)).read()]);
  assert.notEqual(both[0].profiles[0].conversationScope,both[1].profiles[0].conversationScope);
});
