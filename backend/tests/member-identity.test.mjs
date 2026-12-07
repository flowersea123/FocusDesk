import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,chmod,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createMemberIdentityProbe,memberIdentityFromAuth} from '../src/member-identity.ts';

const token=claims=>'fixture.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.synthetic';
const auth=(user='fiction-user-a',workspace='fiction-workspace-a',extra={})=>({auth_mode:'chatgpt',tokens:{
  id_token:token({sub:'subject-'+user,'https://api.openai.com/auth':{chatgpt_user_id:user,chatgpt_account_id:workspace},...extra}),
  account_id:workspace,refresh_token:'synthetic-never-log'},last_refresh:'fiction'});

test('private member fingerprint uses user and workspace, survives token refresh, and rejects unclear/billing identities',()=>{
  const first=memberIdentityFromAuth(auth());
  assert.match(first,/^[a-f0-9]{64}$/);
  assert.equal(memberIdentityFromAuth({...auth('fiction-user-a','fiction-workspace-a',{exp:9999999,iat:22}),last_refresh:'changed'}),first);
  assert.notEqual(memberIdentityFromAuth(auth('fiction-user-b')),first);
  assert.notEqual(memberIdentityFromAuth(auth('fiction-user-a','fiction-workspace-b')),first);
  for(const value of [null,{}, {auth_mode:'apikey',OPENAI_API_KEY:'synthetic-api-key'},
    {...auth(),auth_mode:'apikey'},{...auth(),OPENAI_API_KEY:'synthetic-api-key'},
    {...auth(),tokens:{...auth().tokens,account_id:'different-workspace'}},
    {...auth(),tokens:{account_id:'fiction-workspace-a',id_token:'broken'}},
    {...auth(),tokens:{...auth().tokens,access_token:auth('fiction-user-b').tokens.id_token}}]) {
    assert.equal(memberIdentityFromAuth(value),null);
  }
  assert.doesNotMatch(first,/fiction|synthetic|subject/);
});

test('the default probe reads only bounded, owned local authorization and never refreshes tokens',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-member-probe-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const filename=join(dir,'auth.json'),probe=createMemberIdentityProbe(filename);
  assert.equal(await probe(),null);
  await writeFile(filename,JSON.stringify(auth()),{mode:0o600});
  const first=await probe();assert.ok(first);assert.equal(await probe(),first);
  assert.equal((await probe.executionBinding()).fingerprint,first);
  await writeFile(filename,JSON.stringify(auth('fiction-user-b')));assert.notEqual(await probe(),first);
  await writeFile(filename,'broken');assert.equal(await probe(),null);
  await writeFile(filename,' '.repeat(1_000_001));assert.equal(await probe(),null);
  if(process.platform!=='win32') {
    await writeFile(filename,JSON.stringify(auth()));await chmod(filename,0o666);assert.equal(await probe(),null);
  }
});
