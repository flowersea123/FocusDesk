import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,stat,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDayConversations} from '../src/day-assistant-conversations.ts';
test('private conversations restore exact citations and drafts by date and account, rejecting stale writers',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-chat-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'tasks.json'),store=createDayConversations(path),date='2026-12-01';
  const value={...(await store.read(date,'account-a')),draft:'A only draft',expanded:['0:0','0:0:source:note'],exchanges:[{question:'A only question',answer:{date,paragraphs:[{text:'quote',sourceIds:['note']}],sources:[{id:'note',source:'手动记录',text:'quote'}]}}]};
  const saved=await store.update(date,'account-a',value);
  assert.deepEqual(await createDayConversations(path).read(date,'account-a'),saved);
  assert.equal((await store.read(date,'account-b')).exchanges.length,0);
  assert.equal((await store.read('2026-11-30','account-a')).draft,'');
  await assert.rejects(store.update(date,'account-a',{...value,draft:'stale overwrite'}),{status:409});
  assert.equal((await store.read(date,'account-a')).draft,'A only draft');
  if (process.platform!=='win32') {
    assert.equal((await stat(path+'.day-conversations')).mode&0o777,0o700);
    for(const file of await readdir(path+'.day-conversations'))assert.equal((await stat(join(path+'.day-conversations',file))).mode&0o777,0o600);
  }
});

test('large legacy histories migrate lazily and editing today changes only its private recipient/day file',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'focusdesk-chat-shards-'));t.after(()=>rm(dir,{recursive:true,force:true}));const path=join(dir,'tasks.json'),legacy={};
 for(let i=0;i<180;i++){const date=new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);legacy[JSON.stringify([date,'old-recipient'])]={version:'old-'+i,draft:'',expanded:[],exchanges:[{question:'Old question '+i,answer:{date,paragraphs:[{text:'Historical detail '.repeat(3000),sourceIds:[]}],sources:[]}}]};}
 legacy[JSON.stringify(['2026-12-02','current-recipient'])]={version:'preserved-legacy-version',draft:'Old current draft',pendingQuestion:'Old pending question',exchanges:[],expanded:[]};
 const original=JSON.stringify(legacy);await writeFile(path+'.day-conversations.json',original);const store=createDayConversations(path);
 let current=await store.read('2026-12-02','current-recipient');assert.equal(current.version,'preserved-legacy-version');assert.equal(current.pendingQuestion,'Old pending question');
 const old=await store.read('2026-01-01','old-recipient'),files=await readdir(path+'.day-conversations'),before=new Map(await Promise.all(files.map(async file=>[file,await readFile(join(path+'.day-conversations',file),'utf8')])));
 current=await store.update('2026-12-02','current-recipient',{...current,draft:'Only today changed'});const changed=[];for(const file of files)if((await readFile(join(path+'.day-conversations',file),'utf8'))!==before.get(file))changed.push(file);
 assert.equal(changed.length,1);assert.ok(changed[0].startsWith('2026-12-02-'));assert.equal(await readFile(path+'.day-conversations.json','utf8'),original);assert.deepEqual(await createDayConversations(path).read('2026-01-01','old-recipient'),old);assert.equal((await createDayConversations(path).read('2026-12-02','current-recipient')).draft,'Only today changed');
});

test('explicit recovery atomically merges latest history and the chosen local draft without a read-then-write gap',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'focusdesk-chat-recover-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=createDayConversations(join(dir,'tasks.json')),date='2026-12-02',scope='recipient';
 const original=await store.read(date,scope),answer={date,paragraphs:[{text:'latest answer',sourceIds:[]}],sources:[]};
 await store.update(date,scope,{...original,draft:'Other window draft',exchanges:[{question:'Other window question',answer}]});
 const restored=await store.recover(date,scope,{...original,draft:'Chosen local draft'});assert.equal(restored.draft,'Chosen local draft');assert.equal(restored.exchanges[0].question,'Other window question');
 assert.deepEqual(await createDayConversations(join(dir,'tasks.json')).read(date,scope),restored);
});
