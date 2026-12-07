import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCheckpointStore } from '../src/checkpoint-store.ts';
import { projectCheckpointAttributions } from '../src/activity-attribution.ts';

test('a desktop-visible record round-trips without guessing its app, document, task or results',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'focusdesk-desktop-excerpt-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tasks.json'),store=createCheckpointStore(file);
  const row={id:randomUUID(),source:'automatic',sourceScope:'visible-desktop',taskId:null,appName:'桌面可见材料（应用未定）',
    capturedAt:'2026-12-06T09:00:00.000Z',summary:'桌面可见原文。',nextStep:'',progress:null,
    activityEvidence:{kind:'reading',title:'画面摘录',titleSource:'fragment-label',readingSource:'visible-content',
      visibleLines:['三角桁架在荷载作用下达到静力平衡。','两个支点的反力可以用力矩平衡求得。']}};
  await store.add(row);
  const restored=(await createCheckpointStore(file).read()).records;
  assert.equal(restored[0].sourceScope,'visible-desktop');
  assert.equal(restored[0].summary,'桌面可见原文：'+row.activityEvidence.visibleLines.join(' · '));
  assert.equal(projectCheckpointAttributions(restored,[{id:'bridge',title:'三角桁架',status:'todo'}],new Map())[0].taskId,null);
  for(const invalid of [{appName:'Chrome'},{sourceScope:undefined},{sourceScope:'guessed'},{pageTitle:'三角桁架'},{taskId:'bridge'},
    {activityEvidence:{...row.activityEvidence,section:'完成全部'}},{activityEvidence:{...row.activityEvidence,visibleLines:[row.activityEvidence.visibleLines[0]]}}]){
    assert.throws(()=>store.add({...row,...invalid,id:randomUUID()}),{status:400});
  }
});

test('opaque neutral-material visits survive restart without changing legacy or owned records',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'focusdesk-visit-store-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tasks.json'),visit=randomUUID().toUpperCase();
  const row={id:randomUUID(),capturedAt:'2026-12-03T01:00:00.000Z',source:'automatic',taskId:null,appName:'Chrome',
    summary:'画面显示能量转换原理。',nextStep:'',progress:null,completedParts:[],screenVisitId:visit,
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:'能量转换原理',visibleLines:['输入能量通过系统转换为机械能','不同阶段的损耗分别列入平衡式']}};
  const store=createCheckpointStore(file);
  await store.add(row);
  const {screenVisitId:_,...legacy}=row;legacy.id=randomUUID();await store.add(legacy);
  const rows=(await createCheckpointStore(file).read()).records;
  assert.equal(rows.find(r=>r.id===row.id).screenVisitId,visit.toLowerCase());
  assert.equal(rows.find(r=>r.id===legacy.id).screenVisitId,undefined);
  for(const bad of [{screenVisitId:'https://example.test/one'},{screenVisitId:'Energy conversion'},
    {source:'manual'},{taskId:'owned'},{readingDocument:'Another material'},
    {activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'能量转换原理'}},
    {paper:{id:'2211.00123',view:'pdf'}}])
    assert.throws(()=>store.add({...row,id:randomUUID(),...bad}),{status:400});
});

test('confirmed observations survive restart and concurrent saves, and contain no original image', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-observations-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const file = path.join(dir, 'tasks.json');
  const store = createCheckpointStore(file);
  const row = { id: randomUUID(), capturedAt: new Date().toISOString(), taskId: 'a', summary: '编译了三个模块', nextStep: '检查第四个模块', progress: { percent:75, evidence:'Modules compiled: 3/4' } };
  await Promise.all([store.add({ ...row, image:'SECRET_RAW_PIXELS' }), store.add(row), store.add({ ...row, id:randomUUID(), taskId:null, progress:null })]);
  assert.equal((await createCheckpointStore(file).read()).records.length,2);
  assert.doesNotMatch(await readFile(file+'.checkpoints.json','utf8'),/SECRET_RAW_PIXELS/);
  await assert.rejects(store.add({ ...row, summary: '不同内容' }), {status:409});
  await store.remove(row.id);
  await store.remove(row.id);
  assert.equal((await store.read()).records.length,1);
  assert.throws(()=>store.add({ ...row, taskId:null }), {status:400});
  await writeFile(file+'.checkpoints.json','broken');
  await assert.rejects(store.read(), {status:503});
  await assert.rejects(store.add(row), {status:503});
  assert.equal(await readFile(file+'.checkpoints.json','utf8'), 'broken');
});

test('keeps manual and automatic origin after restart and deletion, treating old records as reviewed', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-sources-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const file = path.join(dir, 'tasks.json');
  const old = { id:randomUUID(), capturedAt:'2026-11-16T01:00:00.000Z', taskId:'paper', summary:'Reading the paper', nextStep:'', progress:null };
  await writeFile(file + '.checkpoints.json', JSON.stringify({version:1, records:[old]}));
  const store = createCheckpointStore(file);
  await store.add({...old, source:'manual'});
  const auto = {...old, id:randomUUID(), source:'automatic', completedParts:['Introduction']};
  await store.add(auto);
  const restarted = createCheckpointStore(file);
  assert.deepEqual((await restarted.read()).records.map(r => r.source), ['manual','automatic']);
  assert.throws(() => store.add({...auto, source:'unknown'}), {status:400});
  assert.throws(() => store.add({...auto, taskId:null}), {status:400});
  await restarted.remove(auto.id);
  assert.deepEqual((await store.read()).records.map(r => r.id), [old.id]);
});

test('reading confirmations require a saved matching bookmark, survive retries and preserve the original source', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-reading-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'tasks.json');
  const store = createCheckpointStore(file);
  const input = {id:randomUUID(),capturedAt:'2026-11-16T00:00:00.000Z',source:'automatic',taskId:'paper',
    summary:'阅读论文正文',nextStep:'',completedParts:[],progress:null,readingDocument:'A Paper',readingSection:'Introduction'};
  await store.add(input);
  assert.throws(() => store.add({...input,readingConfirmed:true}), {status:400});
  assert.throws(() => store.add({...input,readingSection:''}), {status:400});
  assert.throws(() => store.add({...input,readingDocument:'A\nPaper'}), {status:400});
  assert.throws(() => store.add({...input,source:'manual',taskId:null}), {status:400});
  await assert.rejects(store.confirmReading(input.id,'Different section'), {status:409});
  await Promise.all([store.confirmReading(input.id,'Introduction'),store.confirmReading(input.id,'Introduction')]);
  await store.add(input);
  const rows = (await createCheckpointStore(file).read()).records;
  assert.equal(rows.length,1);
  assert.deepEqual(rows[0],{...input,readingConfirmed:true});
  await store.remove(input.id);
  await assert.rejects(store.confirmReading(input.id,'Introduction'), {status:409});
});

test('page position survives restart with its document and never counts as completed work', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-reading-page-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'tasks.json');
  const row = {id:randomUUID(), capturedAt:new Date().toISOString(), source:'automatic', taskId:'paper',
    summary:'正在阅读论文正文', nextStep:'', progress:null, readingDocument:'A paper', readingPosition:{page:6,total:12}};
  const store = createCheckpointStore(file);
  for (const bad of [{page:0,total:10}, {page:10,total:8}, {page:1.5,total:2}, {page:1,total:100001}, {}]) {
    assert.throws(() => store.add({...row,readingPosition:bad}), {status:400});
  }
  assert.throws(() => store.add({...row,readingDocument:undefined}), {status:400});
  assert.throws(() => store.add({...row,taskId:null,appName:'Preview'}), {status:400});
  await store.add(row);
  const [saved] = (await createCheckpointStore(file).read()).records;
  assert.deepEqual(saved.readingPosition, {page:6,total:12}); assert.deepEqual(saved.completedParts, []);
  assert.equal(saved.progress, null); assert.equal(saved.readingConfirmed, undefined);
});


test('unassigned activity evidence survives restart independently of task achievements', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'focusdesk-daily-work-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tasks.json'), store=createCheckpointStore(file);
  const row={id:randomUUID(),capturedAt:new Date().toISOString(),source:'automatic',appName:'Browser',taskId:null,
    summary:'作业状态',progress:null,nextStep:'',activityEvidence:{kind:'work',title:'Problem Set 4',subject:'Discrete Mathematics',answeredItems:['Q3'],completedItems:['Q1','Q2']}};
  await store.add(row);
  const {records:[saved]}=await createCheckpointStore(file).read();
  assert.deepEqual(saved.activityEvidence,row.activityEvidence);
  assert.deepEqual(saved.completedParts,[]);
  assert.throws(()=>store.add({...row,detailSource:'window-title'}),{status:400});
  assert.throws(()=>store.add({...row,activityEvidence:{...row.activityEvidence,kind:'reading'}}),{status:400});
  assert.throws(()=>store.add({...row,activityEvidence:{...row.activityEvidence,completedItems:['']}}),{status:400});
  assert.throws(()=>store.add({...row,activityEvidence:{...row.activityEvidence,answeredItems:[{value:'not an item'}]}}),{status:400});
  assert.throws(()=>store.add({...row,activityEvidence:{...row.activityEvidence,extra:'unbounded data'}}),{status:400});
  const draft={...row,id:randomUUID(),activityEvidence:{kind:'work',workSource:'visible-draft',title:'中英对照文稿'}};
  await store.add(draft);
  const restored=(await createCheckpointStore(file).read()).records.find(r=>r.id===draft.id);
  assert.deepEqual(restored.activityEvidence,draft.activityEvidence);
  assert.throws(()=>store.add({...draft,nextStep:'发送草稿'}),{status:400});
  assert.throws(()=>store.add({...draft,activityEvidence:{...draft.activityEvidence,completedItems:['已发送']}}),{status:400});
});

test('archives previewed automatic observations without losing history or occupying active slots', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'focusdesk-archive-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = path.join(dir,'tasks.json'), store = createCheckpointStore(file);
  const base = {taskId:null,summary:'Observed',source:'automatic',appName:'Editor',nextStep:'',progress:null};
  const rows = Array.from({length:1000},(_,i)=>({...base,id:randomUUID(),capturedAt:new Date(1_800_000_000_000+i).toISOString()}));
  rows[0] = {...rows[0],source:'manual',appName:undefined};
  rows[1] = {...rows[1],taskId:'pinned'};
  rows[2] = {...rows[2],taskId:'book',readingConfirmed:true,readingSection:'Method'};
  rows[3] = {...rows[3],taskId:'active'};
  await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:rows}));
  const protectedIds = new Set([rows[4].id]);
  const preview = await store.previewArchive(protectedIds,'pinned',[]);
  assert.equal(preview.count,100);
  assert.equal(preview.firstAt,rows[5].capturedAt);
  const extra = {...base,id:randomUUID(),capturedAt:new Date().toISOString()};
  await assert.rejects(store.archive(preview.key,new Set([rows[5].id]),'pinned',[]),{status:409});
  await store.archive(preview.key,protectedIds,'pinned',[]);
  await store.archive(preview.key,protectedIds,'pinned',[]);
  const hist = await createCheckpointStore(file).history();
  assert.deepEqual(hist.capacity,{used:900,limit:1000,archived:100});
  assert.equal(hist.records.length,1000);
  await store.add(rows[5]); // Retried save of an archived checkpoint stays idempotent.
  await store.add(extra);
  assert.equal((await store.history()).capacity.used,901);
  await store.remove(rows[5].id);
  const after=await createCheckpointStore(file).history();
  assert.equal(after.capacity.archived,99);
  assert(!after.records.some(row=>row.id===rows[5].id));
});

test('grounded screen content round-trips without a task and rejects unsupported progress or unsafe quotations', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'focusdesk-grounded-screen-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = path.join(dir,'tasks.json'), store = createCheckpointStore(file);
  const evidence = {kind:'reading',readingSource:'visible-content',title:'Tidal Basin Profiles',
    visibleLines:['Surface salinity varies over the spring tide.','Density increases below the transition layer.']};
  const row = {id:randomUUID(),capturedAt:new Date().toISOString(),source:'automatic',appName:'Viewer',
    taskId:null,summary:'画面显示潮汐剖面。',nextStep:'',progress:null,activityEvidence:evidence};
  await store.add(row);
  assert.deepEqual((await createCheckpointStore(file).history()).records[0].activityEvidence,evidence);
  for (const change of [{taskId:'tides'},{nextStep:'Email results'},{readingConfirmed:true},{completedParts:['done']}]) {
    assert.throws(()=>store.add({...row,...change}),{status:400});
  }
  for (const change of [{visibleLines:[evidence.title,evidence.visibleLines[0]]},{visibleLines:[evidence.visibleLines[1]]},
    {visibleLines:[...evidence.visibleLines,'password: fictitious123']},{visibleLines:[evidence.visibleLines[0],evidence.visibleLines[0]]},
    {section:'unseen chapter'}]) {
    assert.throws(()=>store.add({...row,activityEvidence:{...evidence,...change}}),{status:400});
  }
});

test('two- and three-frame source times survive disk restart without changing legacy records or accepting forged time coverage',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'focusdesk-frame-sources-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tasks.json'),store=createCheckpointStore(file),visit=randomUUID();
  const lines=['The harbor pressure changes before the next coastal storm.',
    'The harbor pressure rises as a storm moves toward the shore.',
    'The harbor pressure falls when the storm leaves the coast.'];
  const frames=lines.map((line,index)=>({capturedAt:new Date(Date.parse('2026-12-06T01:00:00.000Z')+index*15_000).toISOString(),lines:[line]}));
  const base={source:'automatic',taskId:null,appName:'Gemini',summary:'连续画面中可见关于harbor pressure的摘录。',nextStep:'',progress:null,completedParts:[],screenVisitId:visit};
  const evidence={kind:'reading',readingSource:'visible-content',title:'harbor pressure',visibleLines:lines};
  const legacy={...base,id:randomUUID(),capturedAt:frames[0].capturedAt,activityEvidence:evidence};
  delete legacy.screenVisitId;await store.add(legacy);
  const pair={...base,id:randomUUID(),capturedAt:frames[1].capturedAt,
    activityEvidence:{...evidence,visibleLines:lines.slice(0,2),visibleFrames:frames.slice(0,2)}};
  const triple={...base,id:randomUUID(),capturedAt:frames[2].capturedAt,activityEvidence:{...evidence,visibleFrames:frames}};
  await store.add(pair);await store.add(triple);
  const rows=(await createCheckpointStore(file).read()).records;
  assert.deepEqual(rows.find(row=>row.id===pair.id).activityEvidence.visibleFrames,frames.slice(0,2));
  assert.deepEqual(rows.find(row=>row.id===triple.id).activityEvidence.visibleFrames,frames);
  assert.equal(rows.find(row=>row.id===legacy.id).activityEvidence.visibleFrames,undefined);
  assert.deepEqual(rows.find(row=>row.id===legacy.id).activityEvidence,evidence);
  const before=await readFile(file+'.checkpoints.json','utf8');
  for(const changes of [{screenVisitId:undefined},{screenVisitId:'a guessed page key'},
    {capturedAt:frames[0].capturedAt},{capturedAt:'2026-12-06T01:00:31.000Z'},
    {taskId:'an unrelated task'},{source:'manual'},{readingDocument:'An inferred document'},
    {activityEvidence:{...triple.activityEvidence,visibleFrames:[{...frames[0],lines:['A made-up hidden sentence.']},...frames.slice(1)]}},
    {activityEvidence:{...triple.activityEvidence,visibleFrames:[frames[0],{...frames[1],image:'forbidden raw pixels'},frames[2]]}}
  ]) assert.throws(()=>store.add({...triple,id:randomUUID(),...changes}),{status:400});
  assert.equal(await readFile(file+'.checkpoints.json','utf8'),before);
});

test('title source survives restart while absent legacy provenance stays absent and invalid sources never alter disk',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'focusdesk-title-sources-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tasks.json'),store=createCheckpointStore(file);
  const base={source:'automatic',appName:'Gemini',capturedAt:'2026-12-06T01:00:00.000Z',taskId:null,
    summary:'可见原句摘录。',nextStep:'',progress:null,activityEvidence:{kind:'reading',readingSource:'visible-content',
      title:'harbor pressure',visibleLines:['The harbor pressure changes before a coastal storm.','The harbor pressure rises during the storm.']}};
  const legacy={...base,id:randomUUID()};await store.add(legacy);
  const ids=[];
  for(const titleSource of ['visible-heading','excerpt-topic','fragment-label']) {
    const row={...base,id:randomUUID(),activityEvidence:{...base.activityEvidence,titleSource}};
    ids.push([row.id,titleSource]);await store.add(row);
  }
  const rows=(await createCheckpointStore(file).read()).records;
  assert.equal(Object.hasOwn(rows.find(row=>row.id===legacy.id).activityEvidence,'titleSource'),false);
  for(const [id,titleSource] of ids)assert.equal(rows.find(row=>row.id===id).activityEvidence.titleSource,titleSource);
  const before=await readFile(file+'.checkpoints.json','utf8');
  assert.throws(()=>store.add({...base,id:randomUUID(),activityEvidence:{...base.activityEvidence,titleSource:'a guessed original document'}}),{status:400});
  assert.equal(await readFile(file+'.checkpoints.json','utf8'),before);
});

test('one complete weak quotation survives restart as a generic excerpt and cannot be reinterpreted as strong content',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'focusdesk-single-weak-source-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tasks.json'),store=createCheckpointStore(file),row={id:randomUUID(),source:'automatic',appName:'Gemini',
    screenVisitId:randomUUID(),capturedAt:'2026-12-06T01:00:00.000Z',taskId:null,summary:'画面原句，未确认工作对象。',nextStep:'',progress:null,
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:'可见画面摘录',titleSource:'fragment-label',
      visibleLines:['A complete visible sentence describes the changing harbor pressure.']}};
  await store.add(row);const saved=(await createCheckpointStore(file).read()).records[0];
  assert.deepEqual(saved.activityEvidence,row.activityEvidence);assert.equal(saved.capturedAt,row.capturedAt);
  for(const change of [{taskId:'harbor'},{nextStep:'A guessed goal'},{progress:{percent:100,evidence:'made up'}},
    {activityEvidence:{...row.activityEvidence,titleSource:'excerpt-topic'}},
    {activityEvidence:{...row.activityEvidence,visibleFrames:[{capturedAt:row.capturedAt,lines:row.activityEvidence.visibleLines}]}},
    {activityEvidence:{...row.activityEvidence,visibleLines:['An incomplete clipped phrase']}}])
    assert.throws(()=>store.add({...row,id:randomUUID(),...change}),{status:400});
});
