import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {askDayModel} from '../src/day-assistant-model.ts';
import {createDayModelSettings} from '../src/day-model-settings.ts';
import {createMemberIdentityProbe} from '../src/member-identity.ts';

const token=(user,workspace)=>'fixture.'+Buffer.from(JSON.stringify({sub:user,'https://api.openai.com/auth':{chatgpt_user_id:user,chatgpt_account_id:workspace}})).toString('base64url')+'.signature';
const auth=user=>({auth_mode:'chatgpt',tokens:{id_token:token(user,'fiction-workspace'),account_id:'fiction-workspace'}});
const input={context:JSON.stringify({pages:[{evidence:[{id:'E1111111111111111',text:'An invented source.'}]}]}),question:'An invented question',history:[]};

async function fixture(t,switchDuringSetup=false) {
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-member-execution-')),authPath=join(dir,'auth.json'),capture=join(dir,'capture.json'),exe=join(dir,'codex.js');
  await writeFile(authPath,JSON.stringify(auth('fiction-user-a')),{mode:0o600});
  await writeFile(exe,`const fs=require('node:fs');const args=process.argv.slice(2);if(args[0]==='sandbox'){${switchDuringSetup ? `fs.writeFileSync(${JSON.stringify(authPath)},${JSON.stringify(JSON.stringify(auth('fiction-user-b')))});` : ''}process.exit(0);}let text='';process.stdin.on('data',chunk=>text+=chunk);process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({args,text,hasApiKey:!!process.env.OPENAI_API_KEY}));fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify({paragraphs:[{text:'Invented result.',sourceIds:['E1111111111111111']}]}));});`);
  await chmod(exe,0o700);
  const previous=process.env.FOCUSDESK_CODEX_EXECUTABLE,previousKey=process.env.OPENAI_API_KEY;
  process.env.FOCUSDESK_CODEX_EXECUTABLE=exe;process.env.OPENAI_API_KEY='synthetic-api-key-never-forward';
  t.after(async()=>{if(previous===undefined)delete process.env.FOCUSDESK_CODEX_EXECUTABLE;else process.env.FOCUSDESK_CODEX_EXECUTABLE=previous;
    if(previousKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=previousKey;
    await rm(dir,{recursive:true,force:true});});
  const settings=createDayModelSettings(join(dir,'tasks.json'),askDayModel,createMemberIdentityProbe(authPath));
  const state=await settings.read();
  return {settings,state,capture};
}

test('official-CLI boundary pins the verified workspace, forces ChatGPT and excludes API credentials',async t=>{
  const f=await fixture(t),model=await f.settings.resolve(f.state.revision);
  await model(input);
  const call=JSON.parse(await readFile(f.capture,'utf8'));
  assert.ok(call.args.includes('forced_login_method="chatgpt"'));
  assert.ok(call.args.includes('forced_chatgpt_workspace_id="fiction-workspace"'));
  assert.equal(call.hasApiKey,false);
  assert.doesNotMatch(call.text,/fiction-workspace|fiction-user|synthetic-api-key/);
});

test('a member change during CLI containment/setup aborts before the dossier or question reaches exec',async t=>{
  const f=await fixture(t,true),model=await f.settings.resolve(f.state.revision);
  await assert.rejects(model(input),error=>error.status===409 && error.code==='MODEL_CONNECTION_CHANGED');
  await assert.rejects(readFile(f.capture),{code:'ENOENT'});
  assert.notEqual((await f.settings.read()).revision,f.state.revision);
});
