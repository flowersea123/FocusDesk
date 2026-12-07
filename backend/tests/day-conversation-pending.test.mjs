import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDayConversations} from '../src/day-assistant-conversations.ts';
import {createDayModelSettings} from '../src/day-model-settings.ts';
test('pending questions survive private-store restart beside a separate next draft and clear independently on success',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'focusdesk-pending-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'tasks.json');
 const store=createDayConversations(file),date='2026-12-02';let doc=await store.read(date,'account-a');
 doc=await store.update(date,'account-a',{...doc,pendingQuestion:'Awaiting answer',draft:'Next draft'});
 assert.deepEqual(await createDayConversations(file).read(date,'account-a'),doc);assert.equal((await store.read(date,'account-b')).pendingQuestion,undefined);
 doc=await store.update(date,'account-a',{...doc,pendingQuestion:undefined});assert.equal(doc.draft,'Next draft');assert.equal((await createDayConversations(file).read(date,'account-a')).pendingQuestion,undefined);
});
test('keyless self-hosted HTTPS compatible connections resolve while official presets require a key',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'focusdesk-keyless-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=createDayModelSettings(join(dir,'tasks.json'));
 let state=await store.read();for(const id of ['gemini','anthropic','openai-compatible'])await assert.rejects(store.resolve(state.revision,id),{status:400});
 state=await store.update({revision:state.revision,provider:'openai-compatible',label:'Anonymous self-hosted',model:'fixture-model',baseUrl:'https://anonymous.fixture.test/v1'});
 assert.equal(state.profiles.at(-1).hasApiKey,false);assert.equal(typeof await store.resolve(state.revision),'function');
});
