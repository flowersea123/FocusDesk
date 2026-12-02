import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCodexHandoff } from '../src/codex-handoff.ts';
import { createToolLookup, createToolLookupHttp } from '../src/tool-lookup.ts';
import { parseCodexReport } from '../../contracts/codex-report.ts';
import { parseToolLookupResult } from '../../contracts/tool-lookup.ts';
import { publicToolTerms } from '../../contracts/review-tools.ts';

const claim={text:'虚构的原始任务名称。',ids:['S1']};
const packet={version:1,scope:{available:1,selected:1},days:[{
  id:'synthetic',date:'2026-12-01',timezone:'UTC',records:[
    {id:'S1',kind:'note',source:'手动',at:'2026-12-01T01:00:00Z',text:'SYNTHETIC_PRIVATE_note'},
  ],
}]};
const source={title:'文档比较',url:'https://help.libreoffice.org/latest/en-US/text/shared/guide/redlining_doccompare.html'};
const found={status:'found',name:'文稿比较',summary:'定位正文修改。',conditions:'需要两份可编辑文稿。',steps:['分别打开两个副本。','逐处检查正文的增删。'],sources:[source]};
const dir=ticket=>new URL(ticket.url).searchParams.get('path');
async function fixture(t,options={}) {
  const tempRoot=await mkdtemp(path.join(os.tmpdir(),'focusdesk-tool-test-'));
  const store=createToolLookup({tempRoot,...options});
  t.after(async()=>{await store.close();await rm(tempRoot,{recursive:true,force:true});});
  return {store,tempRoot};
}

test('unfamiliar work generates editable generic terms only from recognized material/action pairs',()=>{
  const need={category:'other',...claim,check:'SYNTHETIC_PRIVATE_CHECK'};
  const base={facts:[claim],advice:null,limits:null};
  const read=facets=>parseCodexReport({...base,toolNeed:{...need,searchFacets:facets}},new Set(['S1'])).toolNeed;
  const facets=['scanned-pdf','compare-visual','local-only'];
  const valid=read(facets);
  assert.deepEqual(valid.searchFacets,facets);
  assert.equal(publicToolTerms('other',undefined,valid.searchFacets),'扫描 PDF，比较图面并标出差异，文件须留在本机');
  for(const bad of [['scanned-pdf','SYNTHETIC_PRIVATE_CHECK'],['local-only','offline'],null,undefined,Array(8).fill('csv')]) {
    assert.deepEqual(read(bad),need);
    assert.equal(publicToolTerms('other',undefined,bad),'');
  }
  assert.equal(publicToolTerms('batch-file-names','add-prefix',facets),publicToolTerms('batch-file-names','add-prefix'));
});

test('a found answer needs conditions, two nonempty steps and at least one public HTTPS page',()=>{
  assert.deepEqual(parseToolLookupResult(found),found);
  for(const change of [{sources:[]},{steps:['确认']},{name:''},{conditions:null},{steps:['', '确认']},{status:'complete'}]) {
    assert.equal(parseToolLookupResult({...found,...change}),null);
  }
  for(const url of ['http://127.0.0.1/','https://localhost/','https://example.internal/','file:///tmp/notes']) {
    assert.equal(parseToolLookupResult({...found,sources:[{...source,url}]}),null);
  }
  const uncertain={status:'uncertain',summary:'需要可独立对照的原件。',sources:[]};
  assert.deepEqual(parseToolLookupResult({...found,...uncertain}),uncertain);
});

test('daily and public workspaces have separate files, tickets, expiry and cleanup',async t=>{
  let now=10000;
  const {store,tempRoot}=await fixture(t,{now:()=>now,ttlMs:2000,maxEntries:1});
  const days=createCodexHandoff({tempRoot,now:()=>now,ttlMs:6000});
  try {
    const day=await days.create({consent:true,packet});
    const question='比较扫描页面中新增的图形';
    const ticket=await store.create({consent:true,query:question});
    assert.notEqual(path.dirname(dir(day)),path.dirname(dir(ticket)));
    assert.deepEqual(await readdir(dir(ticket)),['LOOKUP.txt']);
    assert(!(await readFile(path.join(dir(ticket),'LOOKUP.txt'),'utf8')).includes('SYNTHETIC_PRIVATE_note'));
    assert(new URL(ticket.url).searchParams.get('prompt').endsWith(question));
    assert(!(decodeURIComponent(ticket.url)).includes('SYNTHETIC_PRIVATE_note'));
    assert.throws(()=>store.create({consent:true,query:question,packet}),{code:'INVALID_QUESTION'});
    assert.throws(()=>store.create({query:question}),{code:'CONSENT_REQUIRED'});
    assert.throws(()=>store.create({consent:true,query:'词'.repeat(101)}),{code:'INVALID_QUESTION'});
    await assert.rejects(store.read(day.id),{code:'HANDOFF_NOT_FOUND'});
    await assert.rejects(days.read(ticket.id),{code:'HANDOFF_NOT_FOUND'});
    await assert.rejects(store.create({consent:true,query:question}),{code:'HANDOFF_LIMIT'});
    await writeFile(path.join(dir(ticket),'result.json'),JSON.stringify(found));
    assert.deepEqual(await store.read(ticket.id),{state:'ready',result:found});
    now+=2000;
    await assert.rejects(store.read(ticket.id),{code:'HANDOFF_NOT_FOUND'});
    assert.equal((await days.read(day.id)).state,'pending');
  } finally { await days.close(); }
});

test('public tool HTTP only prepares locally, rejects a partial result, revokes independently',async t=>{
  const {store}=await fixture(t);
  const server=createServer(createToolLookupHttp(store));server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port,base=origin+'/api/v1/focus-review/tool-lookup';
  const headers={origin,'content-type':'application/json'};
  const body=JSON.stringify({consent:true,query:'扫描图面 比较变化'});
  assert.equal((await fetch(base,{method:'POST',headers:{...headers,origin:'https://example.org'},body})).status,403);
  const resp=await fetch(base,{method:'POST',headers,body});assert.equal(resp.status,201);
  assert.equal(resp.headers.get('cache-control'),'no-store');
  const ticket=await resp.json(),url=base+'?id='+ticket.id;
  assert.equal((await (await fetch(url,{headers})).json()).state,'pending');
  const output=path.join(dir(ticket),'result.json');
  await writeFile(output,'{');assert.equal((await fetch(url,{headers})).status,502);
  await writeFile(output,JSON.stringify({...found,sources:[]}));assert.equal((await fetch(url,{headers})).status,502);
  const uncertain={status:'uncertain',summary:'两份材料不能确定哪一行对应原件。',sources:[]};
  await writeFile(output,JSON.stringify(uncertain));
  assert.deepEqual(await (await fetch(url,{headers})).json(),{state:'ready',result:uncertain});
  assert.equal((await fetch(url,{method:'DELETE',headers})).status,200);
  assert.equal((await fetch(url,{headers})).status,404);
});

test('a local research draft only survives under an unknown task without expressible public terms',()=>{
  const base={facts:[claim],advice:null,limits:null};
  const need={...claim,category:'other'};
  const parse=fields=>parseCodexReport({...base,toolNeed:{...need,...fields}},new Set(['S1'])).toolNeed;
  const draft='能否依据明确范围导出多个文件，同时排除范围外内容？';
  assert.equal(parse({lookupDraft:draft}).lookupDraft,draft);
  assert.equal(publicToolTerms('other',undefined,parse({lookupDraft:draft}).searchFacets),'');
  for(const text of ['https://example.org/a','/Users/example/x','send@example.org','词'.repeat(101)]) {
    assert.deepEqual(parse({lookupDraft:text}),need);
  }
  assert.equal(parse({lookupDraft:draft,searchFacets:['csv','import-columns']}).lookupDraft,undefined);
  assert.equal(parseToolLookupResult({...found,trial:'用副本做一次可核对的尝试。'}).trial,'用副本做一次可核对的尝试。');
  assert.equal(parseToolLookupResult({...found,trial:'词'.repeat(101)}).trial,undefined);
});
