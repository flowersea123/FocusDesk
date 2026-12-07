import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckpointStore } from '../src/checkpoint-store.ts';
import { once } from 'node:events';
import { createScreenObservationHandler, createScreenObservationService } from '../src/screen-observation.ts';
import { cropFromText } from '../src/visible-lesson.ts';
import { attributedTask, namedReadingOwner, paperVisitOwner } from '../src/reading-attribution.ts';
import { createDemoServer } from '../src/service.ts';
import { createForegroundRecorder } from '../src/foreground-recorder.ts';
import { setTimeout as delay } from 'node:timers/promises';

// A two-pixel square re-encoded by the browser's JPEG encoder.
const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ+AD//Z';
const output = { summary: '正在核对报告。', nextStep: '继续讨论部分。', taskLabel: 'Lab Report',
  evidence: 'Progress: 3/4 sections completed', completedParts: [] };
function completion(result = output) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] });
}

test('an updater button is never a next action; a named pending workspace step can be',async () => {
  let page = {...output, surfaceKind:'other', readingPage:'other', taskLabel:'Microsoft AutoUpdate',
    summary:'正在检查更新。', nextStep:'点击高级…', evidence:'', workLine:'',bodyQuote:'',completedParts:[]};
  const observer = createScreenObservationService({getTasks:async()=>[{id:'report',title:'Lab Report'}],
    fetcher:async(_url,options) => JSON.parse(options.body).response_format.json_schema.name === 'row_marks'
      ? completion({context:'workspace',fileTitle:'Lab Report',headerText:'Lab Report',
          rows:[{name:'Methods',mark:'[x]'},{name:'Review results',mark:'pending'}]}) : completion(page)});
  const see = () => observer.foreground(image,new AbortController().signal);
  const updater = await see();
  assert.equal(updater.taskId,null);
  assert.equal(updater.nextStep,'');
  page = {...page,surfaceKind:'work',taskLabel:'Lab Report',nextStep:'Review results',
    completedParts:[{name:'Methods',line:'[x] Methods'}]};
  assert.equal((await see()).nextStep,'Review results');
  page.nextStep = 'Click the settings button';
  assert.equal((await see()).nextStep,'');
});

test('foreground inference links only a unique visible task or reviewed paper and never extrapolates unrelated progress', async () => {
  const article = { ...output, taskLabel: 'Paper Title', readingPage: 'body', sectionHeading: 'Method',
    bodyQuote: 'We compare the results of three independent training runs.' };
  let seen = article, tasks = [{ id: 'paper', title: 'Read paper' }];
  const observer = createScreenObservationService({ getTasks: async () => tasks, getDocumentOwners: async s => s === 'Paper Title' ? ['paper'] : [],
    fetcher: async () => completion(seen) });
  const inspect = () => observer.foreground(image, new AbortController().signal);
  assert.equal((await inspect()).readingSection, 'Method');
  assert.equal((await inspect()).taskId, 'paper');
  seen = { ...article, taskLabel: 'Unrelated report' };
  assert.equal((await inspect()).taskId, null);
  assert.equal((await inspect()).readingSection, undefined);
  seen = { ...output, taskLabel: 'Read paper', completedParts: [{name: 'Method', line: '[x] Method'}] };
  assert.equal((await inspect()).progress.percent, 75);
  tasks = [...tasks, { id: 'duplicate', title: ' read  PAPER ' }];
  const ambiguous = await inspect();
  assert.equal(ambiguous.taskId, null);
  assert.equal(ambiguous.progress, null);
  assert.deepEqual(ambiguous.completedParts, []);
});

test('real Hub recorder follows two supplied applications, enforces local control and persists only text for the daily review', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'focusdesk-record-http-'));
  const dataPath = join(dir, 'tasks.json');
  const today = new Date().toISOString().slice(0, 10);
  await writeFile(dataPath, JSON.stringify({ date: today, timezone: 'UTC',
    tasks: [{ id: 'report', title: 'Lab Report', status: 'todo', due_at: null }] }));
  let modelOutput = output;
  const model = createServer(async (req, res) => {
    for await (const chunk of req) { /* drain the synthetic image body */ }
    res.end(await completion(modelOutput).text());
  });
  model.listen(0, '127.0.0.1'); await once(model, 'listening');
  const oldEndpoint = process.env.FOCUSDESK_MODEL_URL;
  process.env.FOCUSDESK_MODEL_URL = 'http://127.0.0.1:' + model.address().port;
  let current = { app: 'Fixture Browser', image, pageKey: 'tab-1', pageTitle: 'Lab Report' }, opens = 0;
  const server = createDemoServer({ dataPath, distPath: dir, recorderDriver: {
    support: async () => ({ supported: true, message: '' }), pollMs: 5, samePageMs: 10,
    open: async () => { opens++; return { capture: async () => current, close() {} }; },
  } });
  if (oldEndpoint === undefined) delete process.env.FOCUSDESK_MODEL_URL; else process.env.FOCUSDESK_MODEL_URL = oldEndpoint;
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => {
    await server.stopRecording();
    for (const s of [server, model]) { s.closeAllConnections(); await new Promise(resolve => s.close(resolve)); }
    await rm(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/api/v1/recorder';
  const control = (action, origin = base, fields = {}) => fetch(url, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...fields }) });
  const status = () => fetch(url).then(r => r.json());
  async function waitFor(condition) {
    for (let i = 0; i < 300; i++) { if (condition(await status())) return; await delay(5); }
    assert.fail('Recorder did not reach expected state');
  }
  assert.equal((await status()).state, 'idle');
  assert.equal((await control('start', 'https://example.org')).status, 403);
  const foreignStatus = await new Promise((resolve, reject) => {
    get(url, {headers: {Host: 'foreign.test'}}, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(foreignStatus, 403);
  assert.equal((await control('other')).status, 400);
  assert.equal((await control('target', base, {taskId:'report'})).status, 409);
  assert.equal((await control('target')).status, 400);
  assert.equal((await control('start', base, {taskId:42})).status, 400);
  assert.equal((await control('start', base, {taskId:'missing'})).status, 409);
  assert.equal((await control('stop', base, {taskId:'report'})).status, 400);
  assert.equal(opens, 0);
  assert.equal((await control('start')).status, 200);
  await waitFor(s => s.savedCount === 1);
  assert.equal((await status()).observedTaskId, 'report');
  modelOutput = { ...output, taskLabel: 'Unrelated paper', summary: '正在阅读其他论文。' };
  current = { ...current, app: 'PDF Viewer', pageKey: 'pdf-2' };
  await waitFor(s => s.savedCount === 2);
  current = null;
  assert.equal((await (await control('target', base, {taskId:'report'})).json()).targetTaskId, 'report');
  assert.equal((await (await control('target', base, {taskId:null})).json()).targetTaskId, null);
  await control('stop');
  await waitFor(s => s.state === 'idle');
  const { records } = await fetch(base + '/api/v1/checkpoints').then(r => r.json());
  assert.deepEqual(records.map(r => [r.appName, r.taskId]), [['PDF Viewer', null], ['Fixture Browser', 'report']]);
  assert.equal(records[1].progress.percent, 75); assert.equal(records[0].progress, null);
  const one = await fetch(base + '/api/v1/checkpoints?limit=1').then(r => r.json());
  assert.equal(one.hasMore, true); assert.equal(one.records.length, 1);
  const review = await fetch(base + '/api/v1/focus-review?date=' + today).then(r => r.json());
  assert.equal(review.observations.length, 2); assert.equal(review.totalSeconds, 0);
  assert.equal((await createCheckpointStore(dataPath).read()).records.length, 2);
  assert.doesNotMatch(await readFile(dataPath + '.checkpoints.json', 'utf8'), /data:image|tab-1|pdf-2/);
});
async function setup(t, options = {}) {
  const server = createServer(createScreenObservationHandler({ getTasks: async () => [{id:'a', title:'Lab Report'}],
    fetcher: async () => completion(), ...options }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/api/v1/screen-observation';
  return { url, post: (data = {image, taskId:'a'}, headers = {}) => fetch(url, {method: 'POST',
    headers:{'Content-Type':'application/json',Origin:base,...headers}, body:JSON.stringify(data)}) };
}

test('returns task-bound evidence and checked named rows only; pictures and task titles do not enter the result/prompt text', async t => {
  const { post } = await setup(t, { fetcher: async (url, options) => {
    assert.equal(url,'http://127.0.0.1:18187/v1/chat/completions'); assert.equal(options.redirect,'error');
    const payload = JSON.parse(options.body);
    assert.equal(payload.model,'focusdesk-mail');
    assert.equal(payload.messages[1].content[1].image_url.url,image);
    assert.ok(!payload.messages[1].content[0].text.includes('Lab Report'));
    return completion({...output,completedParts:[
      {name:'Introduction',line:'✓ Introduction'}, {name:'Method',line:'Method — completed'},
      {name:'Method',line:'✓ Method'}, {name:'Results',line:'☐ Results'}, {name:'Notes',line:'Read Notes'},
      {name:'Review',line:'Review — not completed'}, {name:'Debrief',line:'✓ unrelated row'}, {name:'10',line:'10'},
    ]});
  }});
  const res=await post(); assert.equal(res.status,200); assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual(await res.json(),{summary:output.summary,nextStep:output.nextStep,completedParts:['Introduction','Method'],
    progress:{percent:75,evidence:output.evidence}});
});

test('keeps explicit parts without a denominator, rejects unbound or conflicting progress and unrelated percentages', async t => {
  let result = output;
  const {post}=await setup(t,{fetcher: async()=>completion(result)});
  for (const [taskId, label, evidence, expected] of [
    [null,'Lab Report','Progress: 1/4',null], ['a','A different report','Progress: 3/4',null],
    ['a','Lab Report','Battery: 50%',null], ['a','Lab Report','Page 3/4',null],
    ['a','Lab Report','Progress 6/5',null], ['a','Lab Report','Progress 1/0',null],
    ['a','Lab Report','Progress 3/4 completed (80%)',null], ['a','Lab Report','Progress unknown',null],
    ['a','Lab Report','Progress: 2/3 completed',67], ['a','LAB report','进度 80%',80],
  ]) {
    result={...output,taskLabel:label,evidence,completedParts:[{name:'Introduction',line:'[x] Introduction'}]};
    const data=await (await post({image,taskId})).json();
    assert.equal(data.progress?.percent ?? null,expected); assert.deepEqual(data.completedParts,['Introduction']);
  }
});

test('rejects invalid/oversized image bytes, unknown tasks, nonlocal origins and method before inference', async t => {
  const {url,post}=await setup(t,{fetcher: async()=>assert.fail('invalid image or request reached inference')});
  assert.equal((await fetch(url)).status,405);
  assert.equal((await post(undefined,{Origin:'https://example.org'})).status,403);
  assert.equal((await post(undefined,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await post({image,taskId:'gone'})).status,409);
  for (const invalid of ['data:image/png;base64,aaaa',image.slice(0,-4),image+'!']) {
    assert.equal((await post({image:invalid,taskId:null})).status,400);
  }
  const corrupt=Buffer.from(image.split(',')[1],'base64');
  const sof=corrupt.indexOf(Buffer.from([0xff,0xc0])); corrupt.writeUInt16BE(16000,sof+5);
  assert.equal((await post({image:'data:image/jpeg;base64,'+corrupt.toString('base64'),taskId:null})).status,400);
  const oversized = await post({image:'a'.repeat(1_405_000),taskId:null});
  assert.equal(oversized.status,413);
  assert.equal((await oversized.json()).error.code,'IMAGE_TOO_LARGE');
  async function* chunks() {
    for (let i = 0; i < 24; i++) yield Buffer.alloc(64 * 1024, 97);
  }
  const chunked = await fetch(url, {method:'POST', headers:{Origin:new URL(url).origin,'Content-Type':'application/json'},
    body:chunks(), duplex:'half'});
  assert.equal(chunked.status,413);
  assert.equal((await chunked.json()).error.code,'IMAGE_TOO_LARGE');
});

test('limits CPU inference to one active request and releases the slot after errors and timeout', async t => {
  let finish, started, block = true;
  const entered = new Promise(resolve => { started=resolve; });
  const {post}=await setup(t,{timeoutMs:500,fetcher: async (_url,{signal})=>{
    if (!block) return completion();
    started(); return new Promise((resolve,reject)=>{
      finish=()=>resolve(new Response('fail',{status:500})); signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
  }});
  const first=post(); await entered;
  assert.equal((await post()).status,429);
  finish(); assert.equal((await first).status,503);
  assert.equal((await post()).status,504);
  block=false; assert.equal((await post()).status,200);
});

test('refuses remote model hosts and incomplete model output', async t => {
  const remote=await setup(t,{endpoint:'http://example.org',fetcher:async()=>assert.fail('remote model contacted')});
  assert.equal((await remote.post()).status,503);
  const incomplete=await setup(t,{fetcher:async()=>Response.json({ choices:[{finish_reason:'length'}] })});
  assert.equal((await incomplete.post()).status,502);
});

test('automatic capture attributes completion only to a visible, matching task title', async t => {
  let taskLabel = 'Another report';
  const {post} = await setup(t, {fetcher: async () => completion({...output, taskLabel,
    completedParts:[{name:'Method',line:'✓ Method'}]})});
  const automatic = () => post({image, taskId:'a', automatic:true}).then(r => r.json());
  let seen = await automatic();
  assert.deepEqual(seen.completedParts, []);
  assert.equal(seen.progress, null);
  assert.equal(seen.summary, output.summary);
  taskLabel = ' LAB   REPORT ';
  seen = await automatic();
  assert.deepEqual(seen.completedParts, ['Method']);
  assert.equal(seen.progress.percent, 75);
  assert.equal((await post({image, taskId:null, automatic:true})).status, 400);
});

test('binds a bookmark to document prose, excludes outlines and ambiguities, and never infers reading completion', async t => {
  const candidate = { ...output, readingPage:'body', sectionHeading:'2. Method',
    bodyQuote:'Participants reviewed one article before returning to the experimental task.',
    completedParts:[{name:'Method',line:'Method completed'}] };
  let response = candidate;
  const {post} = await setup(t, {fetcher:async () => completion(response)});
  const observe = async (taskId = 'a', automatic = true) => (await post({image,taskId,automatic})).json();
  const section = await observe();
  assert.equal(section.readingSection, 'Method');
  assert.equal(section.readingDocument, 'Lab Report');
  assert.deepEqual(section.completedParts, []);
  assert.equal(section.progress, null);
  for (const change of [{readingPage:'contents'}, {readingPage:'other'}, {bodyQuote:''},
    {bodyQuote:'Introduction .... 4'}, {sectionHeading:'A Very Long Heading',bodyQuote:'A Very Long Heading'},
    {taskLabel:'An Example Very Long Document Title',bodyQuote:'An Example Very Long Document Title'}, {sectionHeading:'Contents'}, {sectionHeading:'Lab Report'}, {taskLabel:'Different Paper'}]) {
    response = {...candidate, ...change};
    const found = await observe();
    assert.equal(found.readingSection, undefined, JSON.stringify(change));
    assert.equal(found.readingDocument, undefined);
    if (change.readingPage === 'contents') assert.equal(found.summary,'正在查看《Lab Report》的目录。');
  }
  response = {...candidate, taskLabel:'Different Paper'};
  assert.equal((await observe('a',false)).readingDocument, 'Different Paper');
  assert.equal((await observe(null,false)).readingSection, undefined);
});

test('automatic reading under a short task label requires an existing manually reviewed document for that same task', async t => {
  const dir = await mkdtemp(join(tmpdir(),'focusdesk-reviewed-paper-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const store = createCheckpointStore(join(dir,'tasks.json'));
  const title = 'A Long Paper Title About Returning to a Task After an Interruption';
  const sample = {readingPage:'body',sectionHeading:'Method',
    bodyQuote:'Participants read the long article before working on a secondary task.'};
  let visibleTitle = title;
  const {post} = await setup(t,{getTasks:async () => [{id:'a',title:'Read paper'},{id:'b',title:'Another task'}],
    getKnownDocuments:store.reviewedDocuments,fetcher:async () => completion({...output,...sample,taskLabel:visibleTitle})});
  const observed = async (taskId='a',automatic=true) => (await post({taskId,image,automatic})).json();
  const record = taskId => ({taskId,id:randomUUID(),capturedAt:new Date().toISOString(),source:'manual',
    readingSection:'Introduction',readingDocument:title,summary:'正在阅读。',nextStep:'',completedParts:[],progress:null});
  assert.equal((await observed()).readingSection,undefined);
  assert.equal((await observed('a',false)).readingDocument,title);
  const automatic = {...record('a'),source:'automatic'};
  await store.add(automatic);
  await store.confirmReading(automatic.id,'Introduction');
  await store.add(record('b'));
  assert.equal((await observed()).readingSection,undefined);
  const first = record('a'),second = record('a');
  await store.add(first);
  await store.add(second);
  visibleTitle = '  '+ title.replace('Long','LONG  ')+'  ';
  assert.equal((await observed()).readingSection,'Method');
  visibleTitle = title+' Appendix';
  assert.equal((await observed()).readingSection,undefined);
  visibleTitle = title;
  await store.remove(first.id);
  assert.equal((await observed()).readingSection,'Method');
  await store.remove(second.id);
  assert.equal((await observed()).readingSection,undefined);
  assert.equal((await observed('b')).readingSection,'Method');
});

test('rereads unlabeled status marks once for an evidenced percentage; unmarked, empty or conflicting rows do not count', async t => {
  const candidates = ['Input','Draft','Edited'].map(name=>({name,line:name}));
  let variant = output;
  let marks = [{name:'Input',mark:'[x]'}, {name:'Draft',mark:'[ ]'}, {name:'Edited',mark:''}, {name:'Other',mark:'[x]'}];
  let rereads = 0;
  const {post} = await setup(t,{fetcher: async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.response_format.json_schema.name === 'observation') return completion({...variant, completedParts:candidates});
    rereads++;
    assert.ok(!body.messages[1].content[0].text.includes('Edited'));
    return marks ? completion({rows:marks}) : new Response('',{status:503});
  }});
  const inspect=async()=>(await post()).json();
  variant={...output,summary:'Input, Draft and Edited are done.',nextStep:'Submit all three.'};
  const partial = await inspect();
  assert.deepEqual(partial.completedParts,['Input']);
  assert.match(partial.summary,/75%.*Input/);assert.doesNotMatch(partial.summary,/Draft|Edited/);assert.equal(partial.nextStep,'');
  marks.push({name:'Input',mark:''});
  assert.deepEqual((await inspect()).completedParts,[]);
  marks = null;
  const unavailable = await inspect();assert.deepEqual(unavailable.completedParts,[]);assert.equal(unavailable.progress.percent,75);
  assert.equal(unavailable.summary,'《Lab Report》显示整体进度为 75%。');assert.equal(unavailable.nextStep,'');
  variant={...output,readingPage:'contents'}; assert.deepEqual((await inspect()).completedParts,[]);
  variant={...output,taskLabel:'Other'}; assert.deepEqual((await inspect()).completedParts,[]);
  assert.equal(rereads,3);
});

const scholarly = { ...output, taskLabel:'Retrieving a Goal After an Interruption', surfaceKind:'paper',
  workLine:'Journal of Cognitive Systems, Volume 12', readingPage:'body', sectionHeading:'3. Method',
  bodyQuote:'We recruited forty participants for an experiment on resuming interrupted tasks.', pageCounter:'Page 4 of 12',
  completedParts:[{name:'Method',line:'Method completed'}], evidence:'Reading progress: 4/12' };

test('recognizes a paper task without setup and keeps observed PDF position independent of completed work', async t => {
  let page = scholarly;
  const options = { getTasks:async()=>[{id:'paper',title:'Read a research paper'},{id:'code',title:'Make a class'}],
    fetcher:async()=>completion(page) };
  const observer = createScreenObservationService(options);
  const inspect = () => observer.foreground(image,new AbortController().signal);
  const result = await inspect();
  assert.equal(result.taskId,'paper'); assert.equal(result.readingDocument,scholarly.taskLabel);
  assert.equal(result.readingSection,'Method'); assert.deepEqual(result.readingPosition,{page:4,total:12});
  assert.equal(result.progress,null); assert.deepEqual(result.completedParts,[]);
  const {post} = await setup(t,options);
  assert.deepEqual((await (await post({taskId:'paper',image,automatic:true})).json()).readingPosition,{page:4,total:12});
  assert.equal((await (await post({taskId:'code',image,automatic:true})).json()).readingPosition,undefined);
  for (const counter of ['3', '1/0','0 / 12','13/12','Page 1 of 100001','Section 4/12','Zoom 40%','4/12 complete','2 / 12 and 3 / 12']) {
    page = {...scholarly,pageCounter:counter};
    const found=await inspect();
    assert.equal(found.readingPosition,undefined,counter); assert.equal(found.readingSection,'Method'); assert.equal(found.progress,null);
  }
  page={...scholarly,sectionHeading:'',pageCounter:'第 6 页，共 12 页'};
  const withoutHeading = await inspect();
  assert.deepEqual(withoutHeading.readingPosition,{page:6,total:12}); assert.equal(withoutHeading.readingSection,undefined);
  assert.equal(withoutHeading.readingDocument,scholarly.taskLabel);
  page={...scholarly,taskLabel:'',pageCounter:'2 / 12'};
  assert.equal((await inspect()).readingPosition,undefined);
});

test('resolves exact, reviewed and named documents before generic tasks and uses only supported tie-breakers', async () => {
  const generic = {id:'generic',title:'Read paper'}, named = {id:'named',title:'Read “Retrieving a Goal After an Interruption”'};
  const chinese = {id:'chinese',title:'阅读一篇论文'}, walk = {id:'walk',title:'Go for a walk'};
  let tasks = [generic,named,chinese,walk], focus = 'generic', owners = [];
  const observer = createScreenObservationService({getTasks:async()=>tasks, getFocusTaskId:async()=>focus,
    getDocumentOwners:async()=>owners, fetcher:async()=>completion(scholarly)});
  const match = async target => (await observer.foreground(image,new AbortController().signal,target)).taskId;
  assert.equal(await match('generic'),'named');
  tasks = [...tasks,{id:'exact',title:scholarly.taskLabel}];
  assert.equal(await match('named'),'exact');
  tasks = tasks.filter(t=>t.id!=='exact'); owners = ['chinese'];
  assert.equal(await match('generic'),'chinese');
  owners = []; tasks = [generic,chinese,walk];
  assert.equal(await match(),'generic'); assert.equal(await match('chinese'),'chinese');
  focus='walk'; assert.equal(await match('walk'),null);
  tasks=[{...chinese,status:'done'},generic,{id:'finished',title:scholarly.taskLabel,status:'done'}];
  owners=['chinese','finished']; assert.equal(await match('finished'),'generic');
  tasks=[{id:'finished',title:scholarly.taskLabel,status:'done'}]; assert.equal(await match(),null);
  owners=[]; tasks=[{id:'other-paper',title:'Read “Diffusion for Medical Images”'},walk];
  assert.equal(await match('other-paper'),null);
});

test('a useful paper title or Method heading on a tutorial, README or code screen does not bind a reading task', async () => {
  const tasks=[{id:'paper',title:'Read paper'},{id:'named',title:'Read Retrieving a Goal After an Interruption'}];
  let page = scholarly;
  const observer = createScreenObservationService({getTasks:async()=>tasks, getFocusTaskId:async()=>'paper',fetcher:async()=>completion(page)});
  for (const edit of [{surfaceKind:'other'}, {surfaceKind:'code'}, {surfaceKind:'work'}, {readingPage:'contents'},
    {workLine:'Method',bodyQuote:'Follow these steps to install and run the software package.'},
    {workLine:'[1] Installation',bodyQuote:'This tutorial shows how to compile an example from the documentation.'},
    {bodyQuote:'Contents .... 42'},{taskLabel:'Tutorial: Retrieving a Goal After an Interruption'}]) {
    page={...scholarly,...edit};
    const result=await observer.foreground(image,new AbortController().signal,'paper');
    assert.equal(result.taskId,null,JSON.stringify(edit)); assert.equal(result.readingSection,undefined); assert.equal(result.readingPosition,undefined);
    assert.equal(result.progress,null); assert.deepEqual(result.completedParts,[]);
  }
});

test('an opened technical reference can bind a named reading task but a search or sidebar cannot', async () => {
  const generic = {id:'generic',title:'读一篇论文'};
  const named = {id:'reference',title:'查阅 Python asyncio Task Groups'};
  const base = {...output, taskLabel:'Task Groups', subject:'Python asyncio',
    surfaceKind:'reading', readingPage:'body', sectionHeading:'Cancellation',
    workLine:'Task groups combine the creation and waiting of tasks.',
    bodyQuote:'A task group will wait for all tasks upon exiting.'};
  let tasks = [generic,named], observed = base, context = 'material';
  const service = createScreenObservationService({getTasks:async()=>tasks, fetcher:async(_url,init)=>{
    const type = JSON.parse(init.body).response_format.json_schema.name;
    return completion(type === 'observation' ? observed :
      type === 'row_marks' ? {context,fileTitle:observed.taskLabel,rows:[]} : {matches:[]});
  }});
  const inspect = target => service.foreground(image,new AbortController().signal,target);
  const match = await inspect('generic');
  assert.equal(match.taskId,named.id);
  assert.equal(match.readingDocument,base.taskLabel);
  assert.equal(match.readingSection,base.sectionHeading);
  assert.equal(match.activityEvidence.kind,'reading');
  assert.equal(match.progress,null);
  assert.deepEqual(match.completedParts,[]);

  tasks.push({...named,id:'second'});
  assert.equal((await inspect()).taskId,null);
  assert.equal((await inspect('second')).taskId,'second');
  tasks = [generic,named];
  observed = {...base,taskLabel:'Coroutines and Tasks',sectionHeading:'Task Groups'};
  const section = await inspect(named.id);
  assert.equal(section.taskId,named.id);
  assert.equal(section.readingDocument,'Coroutines and Tasks');
  assert.equal(section.readingSection,'Task Groups');
  tasks = [generic,{id:'section-only',title:'阅读 Cancellation'}];
  observed = base;
  assert.equal((await inspect('section-only')).taskId,null);
  tasks = [generic,named];
  for (const edit of [{taskLabel:'Search results: Task Groups'}, {readingPage:'contents'}, {bodyQuote:''},
    {surfaceKind:'other'}, {subject:'Python urllib'}]) {
    observed = {...base,...edit};
    const candidate = await inspect(named.id);
    assert.equal(candidate.taskId,null,JSON.stringify(edit));
    assert.equal(candidate.readingDocument,undefined);
  }
  observed = base;
  context = 'other';
  assert.equal((await inspect(named.id)).taskId,null);
  tasks = [generic,{id:'title-only',title:base.taskLabel}];
  observed = {...base,surfaceKind:'other',readingPage:'other',workLine:'',bodyQuote:''};
  assert.equal((await inspect('title-only')).taskId,null);
});

test('named reference matching permits a source qualifier but source text alone does not label the document', () => {
  const tasks = [
    {id:'generic',title:'Read one paper'},
    {id:'source',title:'阅读 Python asyncio'},
    {id:'article',title:'阅读 Python asyncio TaskGroup'},
    {id:'done',title:'阅读 TaskGroup',status:'done'},
  ];
  assert.equal(namedReadingOwner('TaskGroup',tasks,{source:'Python asyncio'})?.id,'article');
  assert.equal(namedReadingOwner('TaskGroup',tasks),undefined);
  assert.equal(namedReadingOwner('Event Loop',tasks,{source:'Python asyncio'}),undefined);
  assert.equal(paperVisitOwner('Attention Is All You Need 1706.03762',[
    {id:'generic',title:'Read one paper'},
    {id:'id',title:'阅读 arXiv:1706.03762'},
  ])?.id,'id');
});

test('a sidebar reread cannot erase an independently quoted browser article; other interfaces and mismatched tabs stay unassigned', async () => {
  const task = {id:'sample',title:'Study woodland canopy cover'};
  const page = {...output, taskLabel:'Measuring tall trees',readingPage:'body',surfaceKind:'reading',
    sectionHeading:'Sampling',workLine:'The woodland canopy shades the ground in summer.',
    bodyQuote:'We record canopy cover at each plot in a woodland.'};
  let header = 'forest.example.org/learn/related-page';
  let quote = page.bodyQuote;
  const observer = createScreenObservationService({getTasks:async()=>[task],fetcher:async(_url,init)=>{
    const type=JSON.parse(init.body).response_format.json_schema.name;
    if (type === 'observation') return completion(page);
    if (type === 'work_matches') return completion({matches:[{task:1,taskPhrase:'woodland canopy cover',quote}]});
    return completion({context:'other',headerText:header,fileTitle:'sidebar title',rows:[]});
  }});
  const observe = (pageTitle='Measuring tall trees – Forest',appName='Google Chrome') =>
    observer.foreground(image,new AbortController().signal,undefined,{pageTitle,appName});
  const match = await observe();
  assert.equal(match.taskId,'sample'); assert.equal(match.activityEvidence.title,page.taskLabel);
  assert.equal(match.readingSection,'Sampling'); assert.equal(match.progress,null); assert.deepEqual(match.completedParts,[]);
  assert.equal((await observe('Other open article – Forest')).taskId,null);
  assert.equal((await observe(undefined,'Codex')).taskId,null);
  for (const blocked of ['ChatGPT | Study','forest.example.org/search?q=trees','forest.example.org/chat/thread','other.example.org/library','']) {
    header=blocked; assert.equal((await observe()).taskId,null,header);
  }
  header='forest.example.org/library/trees'; quote='A different unobserved sentence about woodland canopy cover.';
  assert.equal((await observe()).taskId,null);
});

test('reference semantics need an attested quote and a compatible task instead of topical overlap alone', async () => {
  const reading = {id:'understand',title:'查阅 Python asyncio 超时取消的恢复方法'};
  const writing = {id:'implement',title:'为 Python asyncio 实现超时取消功能'};
  const lexicalOnly = {id:'unrelated-language',title:'查阅协程超时取消的恢复方法'};
  let page = {...output,taskLabel:'Stopping concurrent tasks safely',subject:'Python concurrency',
    surfaceKind:'reading',readingPage:'body',sectionHeading:'Task cancellation',
    workLine:'Python asyncio uses cancellation to interrupt a running task.',
    bodyQuote:'In Python asyncio, a task propagates its cancellation to the caller.'};
  let tasks = [reading,writing], comparisons = 0, seen = [];
  let replayedQuote = page.workLine;
  const service = createScreenObservationService({getTasks:async()=>tasks,fetcher:async(_url,init) => {
    const request = JSON.parse(init.body);
    switch (request.response_format.json_schema.name) {
      case 'observation': return completion(page);
      case 'row_marks': return completion({context:'material',fileTitle:page.taskLabel,rows:[]});
      case 'reading_translations': return completion({translations:[]});
      default:
        comparisons++;
        seen = JSON.parse(request.messages[1].content).tasks;
        return completion({matches:[{task:1,taskPhrase:'Python asyncio 超时取消',quote:replayedQuote}]});
    }
  }});
  const capture = () => service.foreground(image,new AbortController().signal);
  const matched = await capture();
  assert.equal(matched.taskId,reading.id);
  assert.equal(matched.readingSection,'Task cancellation');
  assert.equal(matched.progress,null);
  assert.deepEqual(seen,[{task:1,title:reading.title}]);
  replayedQuote = 'Python asyncio cleanup is instantaneous.';
  assert.equal((await capture()).taskId,null);
  assert.equal(comparisons,2);
  tasks = [lexicalOnly,writing];
  assert.equal((await capture()).taskId,null);
  assert.equal(comparisons,2);
  tasks = [{...writing,title:'实现 Python asyncio 超时取消功能'}];
  page = {...page,taskLabel:tasks[0].title};
  assert.equal((await capture()).taskId,null);
  assert.equal(comparisons,2);
});

test('a Chinese research task can own an English paper or article using task-blind translation and a verified original passage', async () => {
  const title = 'Measuring temperatures in built environments';
  const workLine = 'We measured urban heat islands across several neighborhoods.';
  const bodyQuote = 'Tree cover reduced the intensity of the urban heat island in summer.';
  const report = {id:'report',title:'准备城市热岛汇报'};
  const implementation = {id:'build',title:'实现城市热岛预测算法'};
  const unrelated = {id:'coast',title:'准备海岸风暴报告'};
  let tasks = [unrelated,implementation,report];
  let page = {...scholarly,taskLabel:title,workLine,bodyQuote,sectionHeading:'Measurements'};
  let translations = ['我们在多个街区测量了城市热岛。','树木覆盖降低了夏季城市热岛的强度。'];
  let quote = bodyQuote;
  let translationCalls = 0, comparisonCalls = 0;
  const service = createScreenObservationService({getTasks:async()=>tasks,fetcher:async(_url,init) => {
    const request = JSON.parse(init.body);
    switch (request.response_format.json_schema.name) {
      case 'observation': return completion(page);
      case 'row_marks': return completion({context:'material',fileTitle:'Journal of Environmental Measurement',rows:[]});
      case 'reading_translations': {
        translationCalls++;
        assert.deepEqual(JSON.parse(request.messages[1].content),{lines:[workLine,bodyQuote]});
        assert.ok(!init.body.includes(report.title));
        return completion({translations});
      }
      case 'work_matches': {
        comparisonCalls++;
        const input = JSON.parse(request.messages[1].content);
        assert.ok(input.tasks.every(task => task.title === report.title));
        assert.deepEqual(input.visibleLines,[workLine,bodyQuote]);
        return completion({matches:[{task:1,taskPhrase:'城市热岛',quote}]});
      }
      default: throw Error('unexpected request');
    }
  }});
  const inspect = () => service.foreground(image,new AbortController().signal);
  for (const kind of ['paper','reading']) {
    page = {...page,surfaceKind:kind};
    const actual = await inspect();
    assert.equal(actual.taskId,report.id);
    assert.equal(actual.readingDocument,title);
    assert.equal(actual.activityEvidence.title,title);
    assert.deepEqual(actual.readingPosition,{page:4,total:12});
    assert.equal(actual.progress,null);
    assert.deepEqual(actual.completedParts,[]);
  }
  quote = translations[1];
  assert.equal((await inspect()).taskId,null);
  quote = bodyQuote;
  tasks = [report,{...report,id:'duplicate'}];
  assert.equal((await inspect()).taskId,null);
  translations = [];
  assert.equal((await inspect()).taskId,null);
  assert.deepEqual([translationCalls,comparisonCalls],[5,4]);
});

test('Chinese reading evidence for an English task excludes generic introductions and explicitly different named files', async () => {
  const page = {
    surfaceKind:'reading',readingPage:'body',taskLabel:'街道中的夜间温差',
    workLine:'我们考察了几个社区的温度变化。',
    bodyQuote:'城市热岛导致市中心在夜间维持更高温度。',
  };
  const tasks = [{id:'report',title:'Prepare a report on urban heat islands'},
    {id:'named',title:'Read “A Different Study on Urban Heat Islands”'}];
  const translate = async (lines,language) => {
    assert.equal(language,'English'); assert.deepEqual(lines,[page.workLine,page.bodyQuote]);
    return ['We examined temperature changes across several neighborhoods.',
      'Urban heat islands keep city centers warmer at night.'];
  };
  const compare = async (related,lines) => {
    assert.deepEqual(related,[tasks[0]]);
    assert.deepEqual(lines,[page.bodyQuote]);
    return [{task:1,taskPhrase:'urban heat islands',quote:page.bodyQuote}];
  };
  const selected = await attributedTask(page,tasks,[],undefined,async()=>null,compare,translate);
  assert.equal(selected.id,'report');
  assert.equal(selected.observedLine,page.bodyQuote);
  assert.equal(selected.observedReading,true);
});

test('synthesis and outline tasks can own reading evidence in a new domain without crediting implementation work', async () => {
  const page={taskLabel:'Clay firing conditions',readingPage:'body',surfaceKind:'reading',
    workLine:'Kiln atmosphere determines the color of the ceramic glaze.',
    bodyQuote:'A reducing kiln atmosphere changes the final ceramic glaze color.'};
  for (const title of ['梳理窑炉气氛和釉色的关系','整理窑炉气氛与釉色的证据','Outline the effects of kiln atmosphere on ceramic glaze']) {
    const research={id:'research',title};
    const tasks=[research,{id:'build',title:'实现窑炉气氛监测接口'}];
    const candidates=async related=>{
      assert.deepEqual(related,[research]);
      return [{task:1,taskPhrase:title.includes('kiln')?'kiln atmosphere':'窑炉气氛',quote:page.bodyQuote}];
    };
    const owner=await attributedTask(page,tasks,[],undefined,async()=>null,candidates,async()=>[
      '窑炉气氛决定陶瓷的釉色。','还原性的窑炉气氛改变最终的釉色。']);
    assert.equal(owner?.id,'research'); assert.equal(owner.observedReading,true);
  }
});

test('independently captured article passages permit cross-language paraphrases only when a second comparison agrees against neighboring tasks', async () => {
  const purpose={id:'dye',title:'梳理染布时如何让颜色经洗不褪'};
  const neighbor={id:'temperature',title:'比较不同温度对染布速度的影响'};
  const blocked=[{id:'code',title:'实现染色工艺预测程序'}, {id:'named',title:'学习《另一份染整手册》'},
    {id:'closed',title:purpose.title,status:'done'}];
  const evidence='The fibers retained the pigment after repeated rinsing when the mordant was applied first.';
  const page={taskLabel:'Textile dyeing trials',surfaceKind:'reading',readingPage:'body',
    sectionHeading:'Experiments',workLine:'Three different fabrics were included in this series.',
    bodyQuote:'The samples were prepared in the same workshop.',
    verifiedPassages:['Three different fabrics were included in this series.',evidence]};
  let audit='agree', locate=2, calls=0;
  const verify=async(tasks,lines,title,challenge)=>{
    calls++; assert.equal(title,page.taskLabel); assert.ok(tasks.every(t=>['dye','temperature','twin'].includes(t.id)));
    if (!challenge) {assert.deepEqual(lines,page.verifiedPassages);return [{task:tasks.findIndex(t=>t.id==='dye')+1,passage:locate}];}
    assert.deepEqual(lines,[evidence]);
    if (audit==='reject') return [];
    return [{task:tasks.findIndex(t=>t.id===(audit==='rival'?'temperature':'dye'))+1,passage:1}];
  };
  const translate=async(lines,language,taskSubjects)=>{
    if (!taskSubjects) return [];
    assert.equal(language,'English');
    assert.ok(lines.every(title=>title===purpose.title||title===neighbor.title));
    return lines.map(title=>title===purpose.title?'pigment retention after repeated rinsing':'temperature and dyeing speed');
  };
  const inspect=(p=page,tasks=[purpose,neighbor,...blocked],target)=>attributedTask(p,tasks,[],target,async()=>null,async()=>[],translate,verify);
  const result=await inspect();
  assert.equal(result.id,'dye');assert.equal(result.observedReading,true);assert.equal(result.observedLine,evidence);assert.equal(calls,2);
  for(const rejection of ['reject','rival']) {audit=rejection;assert.equal(await inspect(),undefined);}
  audit='agree';locate=42;assert.equal(await inspect(),undefined);locate=2;
  const before=calls;
  for(const edit of [{verifiedPassages:undefined},{verifiedPassages:[evidence]},{readingPage:'contents'},{taskLabel:'Search results: Textiles'}]) {
    assert.equal(await inspect({...page,...edit}),undefined);
  }
  assert.equal(calls,before);
  const twins=[purpose,{...purpose,id:'twin'}]; assert.equal(await inspect(page,twins),undefined);
  assert.equal((await inspect(page,twins,'twin')).id,'twin');
});

test('independently agreeing model guesses cannot link an article through its provider or broad field alone', async () => {
  const rival={id:'keys',title:'理解 React 列表键与重排'};
  const page={surfaceKind:'reading',readingPage:'body',taskLabel:'State as a Snapshot',subject:'React',verifiedSource:'react',
    workLine:'State variables might look like ordinary variables to a programmer.',
    bodyQuote:'A component sees only the state values for one render.',
    verifiedPassages:['However, state behaves more like a snapshot.','In React, it works a little differently from this mental model.']};
  let attempts=0;
  const alwaysSelectFirst=async()=>{attempts++;return [{task:1,passage:1}];};
  const translate=async(titles,language,taskSubjects)=>{
    if (!taskSubjects) return [];
    assert.deepEqual(titles,[rival.title]);assert.equal(language,'English');
    return ['React list keys and reordering'];
  };
  assert.equal(await attributedTask(page,[rival],[],undefined,async()=>null,async()=>[],translate,alwaysSelectFirst),undefined);
  assert.equal(attempts,0);
  const scheduling={id:'schedule',title:'Compare thread pool scheduling'};
  const failure={id:'failure',title:'Study asyncio task failure propagation'};
  const line='The first task that fails with an exception other than asyncio.CancelledError causes the remaining tasks to be cancelled.';
  const python={...page,taskLabel:'Coroutines and tasks',subject:'Python',verifiedSource:'python',
    workLine:'A group of tasks can be awaited together.',bodyQuote:'The group exits once all its tasks have finished.',
    verifiedPassages:['The group waits for all tasks to finish.',line]};
  let phase=0;
  const choose=async(tasks,lines,title,challenge)=>{
    phase++;assert.deepEqual(tasks,[failure]);
    return [{task:1,passage:challenge?1:2}];
  };
  assert.equal((await attributedTask(python,[scheduling,failure],[],undefined,async()=>null,async()=>[],undefined,choose)).id,'failure');
  assert.equal(phase,2);
  // Even an eligible task cannot cite an unrelated line in the same article.
  assert.equal(await attributedTask(python,[scheduling,failure],[],undefined,async()=>null,async()=>[],undefined,alwaysSelectFirst),undefined);
});

test('independent browser evidence anchors semantic comparison to the right source and to article prose', async () => {
  const reading = {id:'react',title:'Study how React state stays fixed'};
  const impostor = {id:'database',title:'Study database state snapshot recovery'};
  const heading = 'State as a Snapshot';
  const passage = 'State variables might look like regular JavaScript variables that you can read and write to. However, state behaves more like a snapshot. Setting it does not change the state variable you already have, but instead triggers a re-render.';
  const page = {...output,taskLabel:heading,surfaceKind:'reading',readingPage:'body',
    sectionHeading:heading,workLine:passage,bodyQuote:passage};
  const support = 'Setting it does not change the state variable you already have, but instead triggers a re-render.';
  let quote = support, verified = 0, reseen = 0;
  const service = createScreenObservationService({getTasks:async()=>[reading,impostor],fetcher:async(_url,init) => {
    const request = JSON.parse(init.body);
    switch (request.response_format.json_schema.name) {
      case 'observation': return completion(page);
      case 'row_marks': reseen++; return completion({context:'other',fileTitle:'',rows:[]});
      default: {
        const input = JSON.parse(request.messages[1].content);
        if (input.reference?.source) {
          assert.deepEqual(input.tasks,[{task:1,title:reading.title}]);
          assert.deepEqual(input.reference,{title:heading,source:'react'});
          assert.deepEqual(input.visibleLines,[passage]);
          verified++;
        }
        return completion({matches:[{task:1,taskPhrase:'React state stays fixed',quote}]});
      }
    }
  }});
  const observe = (title = heading,section) => service.foreground(image,new AbortController().signal,undefined,
    {appName:'Google Chrome',pageTitle:heading + ' — React',visibleDocument:{title,source:'react',section}});
  const found = await observe();
  assert.equal(found.taskId,reading.id);
  assert.equal(found.activityEvidence.title,heading);
  assert.equal(found.activityEvidence.subject,'react');
  assert.ok(found.summary.includes(support));
  assert.equal(found.progress,null);
  assert.equal(reseen,0);
  quote = heading;
  assert.equal((await observe()).taskId,null);
  assert.equal(verified,2);
  assert.equal(reseen,0);
  quote = support;
  assert.equal((await observe('Queueing a Series of State Updates')).taskId,null);
  assert.equal(verified,2);
  assert.equal(reseen,1);
  const withSection=await observe(heading,'Rendering');
  assert.equal(withSection.summary,'正在查看《'+heading+'》的「Rendering」。正文提到“'+support+'”。');
  assert.equal(withSection.matchedReadingLine,support);
});

test('recognizes real declarations without a task selection, prefers named code entities and abstains on ambiguous or incidental ones',async () => {
  let tasks = [{id:'class',title:'make a class'},{id:'paper',title:'Read paper'}], focus=null;
  const code = {...output,taskLabel:'cart.py',surfaceKind:'code',readingPage:'other',workLine:'def add(self, item):',
    codeDeclarations:['class ShoppingCart:','def add(self, item):'],completedParts:[{name:'A',line:'[x] A'}]};
  let page = code;
  const observer = createScreenObservationService({getTasks:async()=>tasks,getFocusTaskId:async()=>focus,fetcher:async()=>completion(page)});
  const inspect = target => observer.foreground(image,new AbortController().signal,target);
  const first = await inspect();
  assert.equal(first.taskId,'class'); assert.match(first.summary,/class ShoppingCart/); assert.equal(first.progress,null); assert.deepEqual(first.completedParts,[]);
  tasks.push({id:'named',title:'实现 ShoppingCart 类'});
  assert.equal((await inspect('class')).taskId,'named');
  tasks = [{id:'class',title:'make a class'},{id:'same',title:'定义一个类'},{id:'paper',title:'Read paper'}];
  assert.equal((await inspect()).taskId,null);
  focus='same'; assert.equal((await inspect()).taskId,'same'); assert.equal((await inspect('class')).taskId,'class');
  page={...code,codeDeclarations:[],workLine:'print("class ShoppingCart:")'};
  assert.equal((await inspect('class')).taskId,null);
  page={...code,surfaceKind:'other',taskLabel:'Python Tutorial'};
  assert.equal((await inspect('class')).taskId,null);
});

test('keeps a verified article name over a URL, HTML filename or publication banner without assuming an owner', async () => {
  let copied, pageTitle, visibleDocument;
  const body = 'Our experiment compares independent temperature measurements across several different street surfaces.';
  const service = createScreenObservationService({getTasks:async()=>[],fetcher:async(_url,init)=>{
    const request = JSON.parse(init.body);
    if (request.response_format.json_schema.name === 'row_marks')
      return completion({context:'material',fileTitle:'Journal of Urban Climate | Research article',rows:[]});
    return completion({...output,taskLabel:copied,surfaceKind:'reading',readingPage:'body',sectionHeading:'Methods',
      workLine:body,bodyQuote:body});
  }});
  const observe = () => service.foreground(image,new AbortController().signal,undefined,
    {appName:'Google Chrome',pageTitle,visibleDocument,webIdentityChecked:true});
  for (const [label,actual] of [
    ['arxiv.org/abs/1810.04805','BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding'],
    ['asyncio-task.html','Coroutines and tasks'],['Journal of Urban Climate | Research article','Measuring Heat Exposure in Cities'],
  ]) {
    copied=label; pageTitle=actual; visibleDocument={title:actual};
    const named = await observe();
    assert.equal(named.taskId,null);
    assert.equal(named.activityEvidence.title,actual);
    assert.ok(named.summary.includes(actual));
    assert.equal(named.progress,null);
    visibleDocument=undefined;
    const unknown = await observe();
    assert.equal(unknown.taskId,null);
    assert.equal(unknown.activityEvidence,undefined);
    assert.ok(!unknown.summary.includes(label));
  }
  // A blind reread may pick the banner although the first reading got the whole title right.
  copied=pageTitle='Measuring Heat Exposure in Cities';
  assert.equal((await observe()).activityEvidence.title,copied);
});

test('ordinary work uses local semantic comparison of transcribed text, rejects invented quotes and never transfers numerical progress', async () => {
  const tasks=[{id:'budget',title:'Prepare the Orion budget'},{id:'tax',title:'File personal taxes'}];
  let observed={...output,taskLabel:'Orion cost plan',surfaceKind:'work',readingPage:'body',sectionHeading:'Travel',
    bodyQuote:'The updated Orion cost estimate is ready for the March review.', workLine:'Orion travel budget estimate',evidence:'Progress: 75%',
    completedParts:[{name:'Travel',line:'[x] Travel'}]};
  let answers=[{task:1,taskPhrase:'Orion budget',quote:'Orion travel budget estimate'}], second=0;
  const observer=createScreenObservationService({getTasks:async()=>tasks,getFocusTaskId:async()=>'tax',fetcher:async(_url,init)=>{
    const request=JSON.parse(init.body);
    if(request.response_format.json_schema.name==='observation') {
      assert.doesNotMatch(request.messages[1].content[0].text,/Orion budget/);
      return completion(observed);
    }
    if (request.response_format.json_schema.name==='row_marks') return completion({context:'other',fileTitle:'',rows:[]});
    second++;
    const input=JSON.parse(request.messages[1].content);
    assert.deepEqual(input.tasks,[{task:1,title:tasks[0].title}]); assert.ok(input.visibleLines.includes(observed.workLine));
    assert.doesNotMatch(JSON.stringify(input),/data:image|75%/);
    return answers ? completion({matches:answers}) : new Response('',{status:503});
  }});
  const inspect=target=>observer.foreground(image,new AbortController().signal,target);
  const chosen=await inspect('tax');
  assert.equal(chosen.taskId,'budget'); assert.match(chosen.summary,/Orion travel budget estimate/);
  assert.equal(chosen.progress,null); assert.deepEqual(chosen.completedParts,[]);
  assert.equal(chosen.readingDocument,undefined); assert.equal(chosen.readingSection,undefined);
  for(const bad of [[{task:1,taskPhrase:'Orion budget',quote:'Finalize all costs'}], [{task:1,taskPhrase:'Other task',quote:'Orion travel budget estimate'}],
    [{task:999,taskPhrase:'Orion budget',quote:'Orion travel budget estimate'}], [], null]) {
    answers=bad; assert.equal((await inspect('budget')).taskId,null);
  }
  assert.equal(second,6);
  observed={...observed,taskLabel:'Holiday photos',sectionHeading:'Summer',workLine:'A weekend at the beach',bodyQuote:''};
  assert.equal((await inspect('budget')).taskId,null); assert.equal(second,6);
});

test('a checklist mislabeled as a paper body still uses its explicit completion count and separately verified checkmarks', async () => {
  const checklist = {...output, taskLabel:'Research Paper', surfaceKind:'paper', readingPage:'body', sectionHeading:'Research Paper',
    bodyQuote:'Progress: 2/5 sections completed', pageCounter:'', evidence:'2/5 sections completed',
    completedParts:[{name:'Introduction',line:'Introduction'},{name:'Method',line:'Method'}]};
  const service = createScreenObservationService({getTasks:async()=>[{id:'checklist',title:'Research Paper'}],fetcher:async(_url,init)=>{
    const name = JSON.parse(init.body).response_format.json_schema.name;
    return completion(name === 'row_marks' ? {rows:[{name:'Introduction',mark:'[x]'},{name:'Method',mark:'[x]'}]} : checklist);
  }});
  const checked = await service.foreground(image,new AbortController().signal);
  assert.equal(checked.progress.percent,40); assert.deepEqual(checked.completedParts,['Introduction','Method']);
  assert.equal(checked.readingSection,undefined); assert.equal(checked.readingPosition,undefined);
});

test('a matching course checklist records specific completed work with no total or predeclared steps', async () => {
  const task = { id:'statistics', title:'复习 Applied Statistics', status:'todo' };
  let taskLabel = task.title;
  let verifyCount = 0;
  const candidates = [
    {name:'Exercise 1',line:'Exercise 1'},
    {name:'Exercise 2',line:'✓ Exercise 20'},
    {name:'第 1 章课件',line:'1. 已完成：第 1 章课件'},
    {name:'与 GPT 讨论第一章',line:'与 GPT 讨论第一章'},
    {name:'Exercise 3',line:'Exercise 3 almost completed'},
  ];
  const service = createScreenObservationService({getTasks: async () => [task], fetcher: async (_url,init) => {
    const schema = JSON.parse(init.body).response_format.json_schema.name;
    if (schema === 'observation') return completion({...output,taskLabel,evidence:'',completedParts:candidates});
    assert.equal(schema,'row_marks');
    verifyCount++;
    return completion({rows:[{name:'Exercise 1',mark:'[x]'}, {name:'与 GPT 讨论第一章',mark:''}]});
  }});
  const capture = () => service.foreground(image,new AbortController().signal);
  const first = await capture();
  assert.equal(first.taskId,task.id);
  assert.equal(first.progress,null);
  assert.deepEqual(first.completedParts,['第 1 章课件','Exercise 1']);
  taskLabel = 'Other course';
  assert.deepEqual((await capture()).completedParts,[]);
  assert.equal(verifyCount,1);
});

test('a course status page credits only independently verified rows to one matching study task', async () => {
  let tasks = [{id:'stats',title:'复习 Applied Statistics'}];
  let surfaceKind = 'work', readingPage = 'other', bodyQuote = '', taskLabel = 'Applied Statistics';
  let candidates = [{name:'Exercise 1',line:'Exercise 1 — completed'}, {name:'Chapter 2',line:'✓ Chapter 2'}];
  let verifyCount = 0;
  const service = createScreenObservationService({getTasks:async()=>tasks, fetcher:async (_url,init) => {
    const schema = JSON.parse(init.body).response_format.json_schema.name;
    if (schema==='observation') return completion({...output,taskLabel,surfaceKind,readingPage,bodyQuote,
      workLine:'Course assignments',completedParts:candidates,summary:'The course is finished.'});
    if (schema==='work_matches') return completion({matches:[]});
    verifyCount++;
    return completion({rows:[{name:'Exercise 1',mark:'completed'}, {name:'Chapter 2',mark:'[ ]'}]});
  }});
  const capture = () => service.foreground(image,new AbortController().signal);
  const first = await capture();
  assert.equal(first.taskId,'stats');
  assert.deepEqual(first.completedParts,['Exercise 1']);
  assert.equal(first.progress,null);
  assert.doesNotMatch(first.summary,/Chapter 2|course is finished/);
  readingPage='body'; bodyQuote='Exercise 1 Completed';
  assert.deepEqual((await capture()).completedParts,['Exercise 1']);
  bodyQuote='The assignment in this chapter explores six different learning techniques.';
  assert.deepEqual((await capture()).completedParts,[]);
  readingPage='other'; bodyQuote='';
  surfaceKind='other'; // e.g. a GPT discussion transcript quoting a checklist
  assert.deepEqual((await capture()).completedParts,[]);
  surfaceKind='work';taskLabel='Advanced Applied Statistics';
  assert.deepEqual((await capture()).completedParts,[]);
  taskLabel='Applied Statistics'; tasks=[...tasks,{id:'second',title:'Study Applied Statistics'}];
  assert.deepEqual((await capture()).completedParts,[]);
  tasks=tasks.slice(0,1);candidates=[];
  assert.deepEqual((await capture()).completedParts,[]);
  assert.equal(verifyCount,6); // Unmatched course screens also verify marks for the daily activity recap.
});


test('unplanned assignment records independently marked items without crediting a task or quoted examples', async () => {
  let surfaceKind = 'reading', personalWorkspace = true, headerText = 'My assignments';
  const work = { ...output, taskLabel:'Problem Set 4', subject:'Applied Mathematics', workLine:'Question 10',
    readingPage:'other', summary:'All questions were completed.', completedParts:[
      {name:'Question 1',line:'Question 1 – submitted'}, {name:'Question 2',line:'Question 2 – graded'},
      {name:'Question 3',line:'Question 3'}, {name:'Question 10',line:'Question 10'}] };
  const service = createScreenObservationService({getTasks:async()=>[], fetcher:async (_url,init)=>{
    const schema = JSON.parse(init.body).response_format.json_schema.name;
    if (schema==='observation') return completion({...work,surfaceKind});
    assert.equal(schema,'row_marks');
    return completion({headerText,context:personalWorkspace ? 'workspace' : 'other',fileTitle:'', rows:[{name:'Question 1',mark:'submitted'}, {name:'Question 2',mark:'graded'},
      {name:'Question 3',mark:'[ ]'}, {name:'Question 10',mark:'in progress'}]});
  }});
  const capture = () => service.foreground(image,new AbortController().signal);
  const first = await capture();
  assert.equal(first.taskId,null);
  assert.deepEqual(first.completedParts,[]); assert.equal(first.progress,null);
  assert.deepEqual(first.activityEvidence,{kind:'work',title:work.taskLabel,subject:work.subject,completedItems:['Question 1','Question 2']});
  assert.doesNotMatch(first.summary,/All questions|Question 3|Question 10/);
  headerText='ChatGPT | Discussion';
  assert.equal((await capture()).activityEvidence,undefined);
  headerText='';
  personalWorkspace=false;
  assert.equal((await capture()).activityEvidence,undefined);
  surfaceKind='other';
  assert.equal((await capture()).activityEvidence,undefined);
});

test('unplanned slides record the document, visible course and current slide heading even without prose', async () => {
  let page = {...output,taskLabel:'Graph terminology',subject:'Discrete Mathematics',workLine:'Edges connect pairs of vertices',
    readingPage:'other',surfaceKind:'reading',sectionHeading:'Graph terminology',bodyQuote:'Edges connect pairs of vertices'};
  const service = createScreenObservationService({getTasks:async()=>[],fetcher:async(_url,init)=>JSON.parse(init.body).response_format.json_schema.name === 'row_marks'
    ? completion({context:'workspace',fileTitle:'Chapter One.pptx',rows:[]}) : completion(page)});
  const capture=() => service.foreground(image,new AbortController().signal);
  const slide=await capture();
  assert.equal(slide.taskId,null);
  assert.deepEqual(slide.activityEvidence,{kind:'reading',title:'Chapter One.pptx',subject:page.subject,section:page.sectionHeading});
  assert.equal(slide.readingSection,undefined);assert.deepEqual(slide.completedParts,[]);
  page={...page,readingPage:'contents'};
  assert.equal((await capture()).activityEvidence.section,undefined);
  page={...page,surfaceKind:'other'};
  assert.equal((await capture()).activityEvidence,undefined);
});

test('a bilingual course deck saves its slide location under the actual study task without claiming completion', async () => {
  const page = {...output,taskLabel:'Maximum likelihood estimation', subject:'', surfaceKind:'reading', readingPage:'other',
    sectionHeading:'Maximum likelihood estimation', workLine:'Choose the value that maximizes the likelihood.',
    bodyQuote:'Choose the value that maximizes the likelihood.', pageCounter:'Slide 8 of 108', evidence:'Progress: 100%',
    completedParts:[{name:'Chapter 6',line:'Chapter 6 completed'}]};
  const service = createScreenObservationService({getTasks:async()=>[{id:'course',title:'用 GPT 学习应用统计'}],
    fetcher:async(_url,init)=>completion(JSON.parse(init.body).response_format.json_schema.name === 'row_marks'
      ? {context:'material',fileTitle:'',rows:[]} : page)});
  const result = await service.foreground(image,new AbortController().signal,undefined,
    {appName:'Microsoft PowerPoint',pageTitle:'6. Parameter Estimation.pptx - PowerPoint'});
  assert.equal(result.taskId,'course'); assert.equal(result.readingDocument,'6. Parameter Estimation.pptx');
  assert.equal(result.readingSection,page.sectionHeading);
  assert.deepEqual(result.readingPosition,{page:8,total:108});
  assert.match(result.summary,/第 8 页，共 108 页/);
  assert.equal(result.progress,null); assert.deepEqual(result.completedParts,[]);
});


test('matches a personal answer to its question across independent readings without evaluating or submitting it', async () => {
  const entries = [
    {name:'Problem 1: Solve the equation.',field:'Your answer',value:'x = 5'},
    {name:'Problem 2',field:'Your answer',value:'________'},
    {name:'Problem 3',field:'Your answer',value:'12'},
    {name:'Problem 4',field:'Example solution',value:'18'},
    {name:'Problem 5',field:'Your answer',value:'Type your answer here'},
    {name:'Problem 6',field:'My solution',value:'x = 9'},
    {name:'Problem 7',field:'Your answer',value:'13'},
    {name:'Problem 8: Prove the two claims.',field:'Your answer',value:'Prove the two claims.'},
  ];
  let headerText='Student workspace / My assignments', context='workspace';
  const service=createScreenObservationService({getTasks:async()=>[],fetcher:async(_url,init)=>{
    if (JSON.parse(init.body).response_format.json_schema.name==='observation')
      return completion({...output,surfaceKind:'work',readingPage:'other',taskLabel:'Practice sheet',workLine:'Problem 1',answers:entries});
    return completion({context,headerText,fileTitle:'Practice sheet',rows:[],answers:[
      ...entries.slice(0,4),{...entries[5],value:'x = 7'},entries[6],entries[6],entries[7]]});
  }});
  const capture=()=>service.foreground(image,new AbortController().signal);
  const observed=await capture();
  assert.deepEqual(observed.activityEvidence,{kind:'work',title:'Practice sheet',answeredItems:['Problem 1','Problem 3']});
  assert.deepEqual(observed.completedParts,[]);assert.equal(observed.progress,null);
  assert.doesNotMatch(JSON.stringify(observed),/x = 5|Example solution/);
  headerText='ChatGPT | A practice problem';assert.equal((await capture()).activityEvidence,undefined);
  headerText='Course materials';context='other';assert.equal((await capture()).activityEvidence,undefined);
});

test('a visible Codex final answer can be reopened with no active turn and cannot complete the quoted exercises', async () => {
  let seen={...output, surfaceKind:'explanation',subject:'Codex',taskLabel:'应用统计 · 抽样分布',
    workLine:'多次抽样后可以估计样本均值的分布。',bodyQuote:'应用统计会通过模拟抽样比较样本均值的变化。',
    completedParts:[{name:'Q1',line:'✓ Q1'}],evidence:'Progress: 100%',nextStep:'Mark the task finished'};
  const service = createScreenObservationService({getTasks:async()=>[{id:'statistics',title:'学习应用统计'}],fetcher:async()=>completion(seen)});
  const inspect=appName=>service.foreground(image,new AbortController().signal,undefined,{appName,pageTitle:'未命名对话'});
  const read=await inspect('Codex');
  assert.equal(read.taskId,'statistics');
  assert.equal(read.activityEvidence.readingSource,'ai-reply');
  assert.equal(read.progress,null);
  assert.deepEqual(read.completedParts,[]);
  assert.equal(read.nextStep,'');
  // A quote inside an unrelated app is insufficient to identify a visible AI answer.
  assert.equal((await inspect('Calendar')).taskId,null);
  seen={...seen,taskLabel:'',workLine:'',bodyQuote:''};
  assert.equal((await inspect('Codex')).activityEvidence,undefined);
});

test('partial crops keep only grounded topics, surface everyday text neutrally and abstain on UI or unavailable evidence', async () => {
  let calls=0, lines=[], page={};
  const observer=createScreenObservationService({getTasks:async()=>[], readCrop:async()=>({lines}),
    fetcher:async()=>{calls++;return completion({...output,taskLabel:'',workLine:'',bodyQuote:'',surfaceKind:'other',...page})}});
  const see=(label,body,kind='other')=>{
    page={taskLabel:label,bodyQuote:body,surfaceKind:kind};
    return observer.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true});
  };
  assert.equal(await see('not visible','not visible'),null);
  assert.equal(calls,0);
  lines=['General:','Vietnamese visa is a'];
  let observation=await see('General:','Vietnamese visa is a','reading');
  assert.equal(observation.activityEvidence.title,'Vietnamese visa');
  assert.match(observation.summary,/Vietnamese visa/);
  assert.doesNotMatch(observation.summary,/学习|General/);
  assert.equal(observation.taskId,null);
  assert.equal(observation.progress,null);
  lines.push('document issued for entry to the country.');
  page={taskLabel:lines[0],bodyQuote:lines[2],workLine:lines[1],surfaceKind:'reading'};
  assert.equal((await observer.foreground(image,new AbortController().signal,undefined,{partial:true})).activityEvidence.title,'Vietnamese visa');

  lines=['Courtyard appointment','Appointments must include a visitor registration number'];
  observation=await see(lines[0],lines[1]);
  assert.equal(observation.activityEvidence.title,lines[0]);
  assert.doesNotMatch(observation.summary,/学习|已预约|完成/);
  assert.equal(await see(lines[0],'the model imagined different words'),null);
  assert.equal(await see(lines[0],lines[0]),null);
  lines=['Sign in','Click here to sign in to your account'];
  assert.equal(await see(lines[0],lines[1]),null);
  lines=['Window configuration','File Edit View Tools Help'];
  assert.equal(await see(lines[0],lines[1]),null);
  lines=['Personal credentials','Your password: abcd5555 and your account details'];
  assert.equal(await see(lines[0],lines[1]),null);
});

test('a native chat crop reads the visible reply or bilingual draft, never conversation history or a send action', async () => {
  const box=(text,x,y,width=300,height=16)=>({text,x,y,width,height});
  const sidebar=[box('昨天',20,100,65),box('梳理 FocusDesk 仓库功能与',20,150,195),
    box('整理报告中的所有业务功能',20,190,190),box('分析统计推断的应用案例',20,225,189)];
  const chinese=[box('我们希望下周安排一次会面，讨论新的课程。',320,200),
    box('如果这个时间方便，我们会另外发出邀请。',320,226)];
  const english=[box('We would like to meet next week to discuss the new course.',320,364,390),
    box('We will send an invitation if that time is convenient.',320,390,390)];
  const cn=box('润色后的中文',320,159,170,24), en=box('英文翻译',320,324,140,24);
  let rows=[];
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText({width:800,height:600,boxes:rows},'ChatGPT'),
    fetcher:async()=>{assert.fail('must not infer a native chat crop from sidebar OCR')}});
  const inspect=(boxes)=>{rows=boxes;return service.foreground(image,new AbortController().signal,undefined,{partial:true,appName:'ChatGPT'})};
  const reply=await inspect([...sidebar,box('ChatGPT 说：',320,100,100),cn,...chinese]);
  assert.equal(reply.activityEvidence.title,cn.text);
  assert.equal(reply.activityEvidence.readingSource,'ai-reply');
  assert.match(reply.summary,/查看 AI 回复/);
  const draft=await inspect([...sidebar,cn,...chinese,en,...english]);
  assert.deepEqual(draft.activityEvidence,{kind:'work',workSource:'visible-draft',title:'中英对照文稿'});
  assert.match(draft.summary,/润色后的中文.*英文翻译/);
  assert.doesNotMatch(draft.summary,/发送|已回复|FocusDesk/);
  assert.equal(draft.taskId,null);
  assert.deepEqual(draft.completedParts,[]);
  assert.equal(await inspect(sidebar),null);
  // Unattributed invitation text can be a user input/draft; a generic label
  // is not permission to retain it without a read-only turn or crop boundary.
  assert.equal(await inspect([...sidebar,box('ChatGPT',320,100,140),...english]),null);
  assert.equal(await inspect([...sidebar,box('翻译',320,159,55),...english]),null);
  assert.equal(await inspect([...sidebar,{...cn,x:20},...chinese,en,...english]),null);
  assert.equal(await inspect([...sidebar,cn,...chinese,box('You said:',320,280,90),en,...english]),null);
  assert.equal(await inspect([...sidebar,cn,...chinese,en,...english.map(b=>({...b,text:chinese[0].text}))]),null);
});

test('an OCR-verified document in a crop retains its own title and measured position with an offline model', async () => {
  const document = {title:'Atlas of Alpine Lakes',section:'Water balance',position:{page:3,total:12}};
  let tasks = [{id:'stats',title:'学习应用统计Chapter Six'}];
  const service = createScreenObservationService({getTasks:async()=>tasks,
    readCrop:async()=>({lines:[],document}),fetcher:async()=>assert.fail('document identity is readable offline')});
  const inspect = () => service.foreground(image,new AbortController().signal,'stats',{partial:true,appName:'Google Chrome'});
  const unmatched = await inspect();
  assert.equal(unmatched.taskId,null);
  assert.deepEqual(unmatched.activityEvidence,{kind:'reading',title:document.title,section:document.section,position:document.position});
  assert.equal(unmatched.readingDocument,undefined);
  tasks = [...tasks,{id:'lakes',title:'Read Atlas of Alpine Lakes'}];
  const matched = await inspect();
  assert.equal(matched.taskId,'lakes');
  assert.deepEqual(matched.readingPosition,document.position);
  assert.deepEqual(matched.completedParts,[]);
  assert.equal(matched.progress,null);
});

test('native chat material without an author is recorded from actual full and cropped body text without assigning speech or task progress',async()=>{
  const box=(text,x,y,width=540,height=16)=>({text,x,y,width,height});
  let rows=[box('Process reward model evaluation',300,90,380,25),
    box('PRMBench evaluates fine-grained process reward models on reasoning steps.',300,150),
    box('Earliest Invalid Step identifies the first incorrect transition in a solution.',300,180),
    box('The evaluation compares local errors with validity of the complete reasoning path.',300,210),
    box('A structured review separates benchmark observations from future research plans.',300,240)];
  let calls=0;
  const service=createScreenObservationService({getTasks:async()=>[{id:'prm',title:'Research PRMBench'}],
    readCrop:async()=>cropFromText({width:900,height:650,boxes:rows},'Gemini'),
    fetcher:async(_url,options)=>{calls++;return completion(JSON.parse(options.body).response_format.json_schema.name==='visible_activity_topic' ? {screenObjects:[{text:'process reward models',row:1,use:'subject-matter'}]} : {...output,surfaceKind:'other',completedParts:[]})}});
  for (const partial of [true,undefined]) {
    const seen=await service.foreground(image,new AbortController().signal,'prm',{appName:'Gemini',...(partial?{partial}: {})});
    assert.equal(seen.taskId,null);
    assert.equal(seen.activityEvidence.readingSource,'visible-content');
    assert.equal(seen.activityEvidence.title,'Process reward model evaluation');
    assert.match(seen.activityEvidence.visibleLines.join(' · '),/PRMBench.*Earliest Invalid Step/);
    assert.match(seen.summary,/可见文字/);
    assert.doesNotMatch(seen.summary,/AI 回复|已发送|完成任务/);
    assert.deepEqual(seen.completedParts,[]);assert.equal(seen.progress,null);assert.equal(seen.nextStep,'');
    assert.ok(seen.summary.length<=400);
  }
  rows=rows.slice(1); // Scrolling past the heading must not invent it from an old frame.
  const scrolled=await service.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true});
  assert.equal(scrolled.activityEvidence.title,'本屏可见 · process reward models');
  assert.equal(scrolled.activityEvidence.titleSource,'fragment-label');
  assert.deepEqual(scrolled.activityEvidence.visibleLines,rows.map(row=>row.text));
  assert.equal(calls,1);
  rows=[];
  assert.ok(await service.foreground(image,new AbortController().signal,undefined,{appName:'Gemini'}));
  assert.equal(calls,2); // An inconclusive full OCR scan preserves existing full-window extraction.
});

test('an unnamed structured IDE crop records attested material without a task, completion or local model',async()=>{
  const box=(text,x,y,width,height=16)=>({text,x,y,width,height});
  let rows=[box('Earliest Invalid Step identifies local reasoning validity',60,150,370,22),
    box('The first invalid transition is distinct from a final wrong answer.',60,182,390),
    box('PRMBench compares process reward model judgments',60,330,370,22),
    box('Different benchmarks evaluate different kinds of reasoning errors.',60,362,390),
    box('Local reasoning error taxonomy',520,200,210,24),box('Process reward evaluation methods',520,340,240,24)];
  const service=createScreenObservationService({getTasks:async()=>[{id:'prm',title:'Research PRMBench'}],
    readCrop:async()=>cropFromText({width:900,height:600,boxes:rows},'Antigravity IDE'),
    endpoint:'https://untrusted.invalid',fetcher:async()=>assert.fail('attested material does not need model access')});
  const inspect=()=>service.foreground(image,new AbortController().signal,'prm',{appName:'Antigravity IDE',partial:true});
  const seen=await inspect();
  assert.equal(seen.taskId,null);assert.equal(seen.activityEvidence.readingSource,'visible-content');
  assert.match(seen.activityEvidence.visibleLines.join(' · '),/Earliest Invalid Step.*PRMBench/);
  assert.deepEqual(seen.completedParts,[]);assert.equal(seen.progress,null);assert.equal(seen.nextStep,'');
  rows.push(box('Private Browsing',30,40,180));
  assert.equal(await inspect(),null);
});

test('recognition skips report a safe reason without replacing the null result or exposing text',async()=>{
  let crop={lines:[]}, reason;
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>crop,
    fetcher:async()=>completion({taskLabel:'unseen',workLine:'unseen',bodyQuote:'unseen',surfaceKind:'other'})});
  const see=(app='Gemini')=>service.foreground(image,new AbortController().signal,undefined,{appName:app,partial:true},value=>{reason=value});
  assert.equal(await see(),null);assert.equal(reason,'unreadable-text');
  crop={lines:['Recent conversations','Yesterday']};
  assert.equal(await see(),null);assert.equal(reason,'chat-layout');
  crop={lines:['An unnamed content pane','A substantive line that the model cannot corroborate']};
  assert.equal(await see('Antigravity'),null);assert.equal(reason,'unverified-content');
});

test('an unassigned browser article retains its independently quoted body while a sidebar or search result remains weak',async()=>{
  const box=(text,x,y,width,height=16)=>({text,x,y,width,height});
  const title='Coastal measurement methods';
  const first='The survey team compared the tidal height recorded at three stations.';
  const second='Each gauge captured the same rise before the next high tide.';
  let rows=[box(title,90,112,370,28),box(first,90,172,488),box(second,90,195,458)];
  const service=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:800,height:600,boxes:rows},'Chrome'),
    fetcher:async()=>completion({taskLabel:title,workLine:first,bodyQuote:second,surfaceKind:'reading'})});
  const see=(crop)=>service.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true,...(crop?{crop}: {})});
  const observed=await see();
  assert.equal(observed.activityEvidence.readingSource,'visible-content');
  assert.deepEqual(observed.activityEvidence.visibleLines,[first,second]);
  assert.equal(observed.taskId,null);assert.equal(observed.progress,null);assert.deepEqual(observed.completedParts,[]);
  rows=[...rows,box('Search results',20,50,180)];
  assert.notEqual((await see()).activityEvidence?.readingSource,'visible-content');
  rows=rows.filter(row=>row.text!=='Search results');
  assert.notEqual((await see({x:1600,y:50,width:390,height:650,windowWidth:2000,windowHeight:900})).activityEvidence?.readingSource,'visible-content');
});

test('browser conversations retain multilingual mathematics with or without crop metadata and reject raw clipped secrets',async()=>{
  const box=(text,x,y,width,height=30)=>({text,x,y,width,height});
  let rows=[box('Gemini Pro',70,150,170,25),box('由定义可知这个变量服从标准正态分布。',160,280,340,32),
    box('下面分别考虑两个独立变量所满足的条件：',130,440,350),box('条件一（来自 Lemma 4）：W=',190,590,380),
    box('独立性条件（来自 Lemma 4）用于后续推导',190,670,430),box('Y - EY',450,830,100),box('s / √m',450,875,100),
    box('Supplementary worksheet.pdf',150,1070,290,25),box('请解释这里的变量与公式有什么关系',130,1180,410),box('问问 Gemini',250,1300,180,28)];
  const service=createScreenObservationService({getTasks:async()=>[{id:'math',title:'Study probability'}],
    readCrop:async()=>cropFromText({width:657,height:1440,boxes:rows},'Google Chrome'),
    endpoint:'https://untrusted.invalid',fetcher:async()=>assert.fail('visible mathematics uses no model')});
  const crop={x:2,y:2,width:413,height:905,windowWidth:882,windowHeight:909};
  for (const context of [{partial:true},{partial:true,crop},{pageTitle:'General mathematical explanation - Google Gemini'}]) {
    const observed=await service.foreground(image,new AbortController().signal,'math',{appName:'Google Chrome',...context});
    assert.equal(observed.activityEvidence.readingSource,'visible-content');
    assert.equal(observed.activityEvidence.title,'可见答复片段');
    assert.match(observed.activityEvidence.visibleLines.join(' · '),/标准正态分布/);
    assert.match(observed.activityEvidence.visibleLines.join(' · '),/Lemma 4/);
    assert.doesNotMatch(observed.summary,/worksheet|请解释|AI 回复/);
    assert.equal(observed.taskId,null);assert.equal(observed.progress,null);assert.deepEqual(observed.completedParts,[]);
  }
  rows.push(box('Password: clipped-fixture-value',0,60,656));
  assert.equal(await service.foreground(image,new AbortController().signal,undefined,{appName:'Google Chrome',partial:true}),null);
});

test('sparse crop OCR keeps raw address identity transient and promotes only independently agreed interior lesson phrases',async()=>{
  const box=(text,x,y,width,height=30)=>({text,x,y,width,height});
  const rows=[box('Gemini Pro',70,150,170,25),box('https://gemini.google.com/app/example',202,100,453,25),
    {...box('这两个向量在平面上彼此正交',130,350,310),interior:true},
    {...box('向量长度保持不变而方向发生旋转',130,560,350),interior:true},
    {...box('将坐标轴旋转后可以得到新的表示',130,780,360),interior:true}];
  const service=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:657,height:1440,boxes:rows},'Google Chrome'),
    endpoint:'https://untrusted.invalid',fetcher:async()=>assert.fail('agreed interior text has no model dependency')});
  const seen=await service.foreground(image,new AbortController().signal,undefined,{appName:'Google Chrome',partial:true});
  assert.equal(seen.activityEvidence.readingSource,'visible-content');
  assert.deepEqual(seen.activityEvidence.visibleLines,rows.slice(2).map(row=>row.text));
  assert.doesNotMatch(JSON.stringify(seen),/https|gemini.google.com|rawLayout|interior/);
  assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
});

test('formal conversation facts work offline and local semantic spans never bypass source ambiguity',async()=>{
  const box=(text,x,y,width,height=30)=>({text,x,y,width,height});
  const left=[box('Rotor period and angular speed',130,350,350),box('Measured rotation length',130,420,350),
    box('T = 2π √(L/g)',150,510,280),box('ω = 2π / T',150,590,280)];
  const right=[box('Stored power and charge balance',800,350,350),box('Measured electrical resistance',800,420,350),
    box('Q = C × V',820,510,280),box('E = Q × V / 2',820,590,280)];
  const header=[box('Gemini Pro',70,150,170,25),box('gemini.google.com/app/example',100,70,400)];
  let rows=[...header,...left],calls=0,spans=left.map(row=>row.text);
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText({width:1200,height:1440,boxes:rows},'Chrome'),
    fetcher:async(_url,options)=>{calls++;const request=JSON.parse(options.body);
      if(request.response_format.json_schema.name==='visible_activity_topic') return completion({screenObjects:[{text:'Rotor period',row:1,use:'subject-matter'},{text:'rotation length',row:2,use:'subject-matter'}]});
      assert.ok(request.response_format.json_schema.schema.properties.spans);
      return completion({taskLabel:'',workLine:'Unverified merged content',bodyQuote:'A merged unverified sentence.',surfaceKind:'other',spans})}});
  const see=()=>service.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true});
  assert.equal((await see()).activityEvidence.readingSource,'visible-content');assert.equal(calls,1);
  rows.push(...right);
  assert.equal(await see(),null);assert.equal(calls,1);
  const suffix=' additional visible explanatory material'.repeat(5).slice(0,151);
  rows=[...header,...left.map(row=>({...row,text:row.text+suffix}))];
  const selected=await see();
  assert.equal(calls,3);assert.equal(selected.activityEvidence.title,'本屏可见 · Rotor period');
  assert.equal(selected.activityEvidence.titleSource,'fragment-label');
  assert.deepEqual(selected.activityEvidence.visibleLines,left.map(row=>row.text));
  spans=['An invented physical law','A fabricated formula = 123'];
  assert.equal(await see(),null);
});

test('all service fallbacks use allowed conversation regions and never reintroduce an explicit user or draft through model text',async()=>{
  const box=(text,x,y,width,height=28)=>({text,x,y,width,height});
  const header=[box('Gemini Pro',60,140,160,25),box('gemini.google.com/app/example',85,65,400,20)];
  const answer=[box('Rotor period and angular speed',130,260,420),box('Measured rotation length',130,330,400),
    box('T = 2π √(L/g)',150,410,300),box('ω = 2π / T',150,490,300)];
  let rows=[...header,box('编辑消息',130,240,300),...answer.map(row=>({...row,y:row.y+150}))],calls=0;
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText({width:1000,height:1400,boxes:rows},'Chrome'),
    fetcher:async()=>{calls++;return completion({taskLabel:answer[0].text,workLine:answer[1].text,bodyQuote:answer[2].text,surfaceKind:'reading',spans:answer.map(row=>row.text)})}});
  for (const appName of ['Chrome','Gemini']) for (const partial of [true,undefined]) {
    assert.equal(await service.foreground(image,new AbortController().signal,undefined,{appName,...(partial?{partial}: {}),pageTitle:'Lesson - Google Gemini'}),null);
  }
  assert.equal(calls,0);
  rows=[...header,...answer,box('Edit prompt',130,650,300),box('Unsent user equation = 999',130,720,430)];
  const earlier=await service.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true});
  assert.equal(earlier.activityEvidence.title,'可见答复片段');
  assert.deepEqual(earlier.activityEvidence.visibleLines,answer.map(row=>row.text));
  assert.doesNotMatch(JSON.stringify(earlier),/Unsent|999|Edit prompt/);
  rows=[...header,box('Your message',130,240,300),...answer.map(row=>({...row,y:row.y+150}))];
  assert.equal(await service.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true}),null);
  assert.equal(calls,1); // Only the earlier permitted body reached text-only naming.
});

test('visible content removes punctuation-only ROI duplicates and title repetitions before store validation',async()=>{
  const {validActivityEvidence}=await import('../../contracts/screen-checkpoint.ts');
  const box=(text,x,y,width,height=28)=>({text,x,y,width,height});
  const statements=['连续观测能够说明水温的变化规律。','各个观测点采用相同的测量与记录方法。','比较不同日期的数据可以减少偶然误差。'];
  const rows=[box('Gemini Pro',60,140,160,25),box('gemini.google.com/app/example',85,65,400,20),
    ...statements.flatMap((text,i)=>[box(text,130,350+i*190,460),{...box(text.replace(/。$/u,''),130,351+i*190,460),interior:true,parentText:text}])];
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText({width:850,height:1200,boxes:rows},'Chrome'),
    endpoint:'https://untrusted.invalid',fetcher:async()=>assert.fail('verified visible prose does not need a model')});
  const seen=await service.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true});
  assert.equal(validActivityEvidence(seen.activityEvidence),true);
  assert.equal(seen.activityEvidence.visibleLines.length,3);
  assert.ok(seen.activityEvidence.visibleLines.every(line=>line!==seen.activityEvidence.title));
  const draft=[...rows.slice(0,2),box('修改提问',124,240,260),...rows.slice(2),box('放弃',120,988,120),box('保存并提交',590,988,210)];
  const blocked=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText({width:850,height:1200,boxes:draft},'Chrome'),
    fetcher:async()=>assert.fail('explicit Chinese edit region must never reach the model')});
  assert.equal(await blocked.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true}),null);
});

test('an unfamiliar foreground viewer keeps an OCR-proven short body without model naming, task attribution or completion',async()=>{
  const rows=[{text:'Field notes',x:20,y:30,width:160,height:18},
    {text:'风速记录的校准',x:90,y:170,width:300,height:34},
    {text:'记录之前需要检查仪器的固定位置。',x:90,y:245,width:440,height:24},
    {text:'每组测量结束后重新核对参考刻度。',x:90,y:295,width:460,height:25}];
  const service=createScreenObservationService({getTasks:async()=>[{id:'owned',title:'风速记录的校准'}],
    readCrop:async()=>cropFromText({width:1000,height:700,boxes:rows},'Unknown Viewer'),
    fetcher:async()=>assert.fail('the visible heading and independent OCR sentences need no model judgment')});
  for(const partial of [true,undefined]) {
    const seen=await service.foreground(image,new AbortController().signal,'owned',{appName:'Unknown Viewer',...(partial?{partial}: {})});
    assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
    assert.equal(seen.activityEvidence.readingSource,'visible-content');assert.equal(seen.activityEvidence.title,'风速记录的校准');
    assert.deepEqual(seen.activityEvidence.visibleLines,rows.slice(2).map(row=>row.text));
    assert.match(seen.summary,/可见文字/);assert.doesNotMatch(seen.summary,/已完成|已发送/);
  }
});

test('native chat crops try shared provenance-checked short prose before layout abstention',async()=>{
  const box=(text,x,y,width,height)=>({text,x,y,width,height});
  const title='风向计校准';
  const lines=['检查前需要断开设备的外部电源。','确认传感器读数稳定后再开始采样。'];
  for(const appName of ['Gemini','ChatGPT','Claude','Codex']) {
    const rows=[box(appName,24,40,150,18),box(title,100,170,380,36),
      ...lines.map((text,i)=>box(text,100,245+i*55,440,24))];
    const layout={width:1000,height:700,boxes:rows};
    const service=createScreenObservationService({getTasks:async()=>[{id:'owned',title}],
      readCrop:async()=>cropFromText(layout,appName),
      fetcher:async()=>assert.fail('short literal prose must not fall through to free-form vision')});
    const seen=await service.foreground(image,new AbortController().signal,'owned',{appName,partial:true});
    assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
    assert.equal(seen.activityEvidence.readingSource,'visible-content');
    assert.deepEqual(seen.activityEvidence.visibleLines,lines);
    assert.doesNotMatch(seen.summary,/AI 回复|AI 讲解|已完成|已发送/);
    for(const label of ['Draft','User:','Conversation history','API key: hidden-value']) {
      const blocked=createScreenObservationService({getTasks:async()=>[],
        readCrop:async()=>cropFromText({...layout,boxes:[rows[0],box(label,80,110,300,24),...rows.slice(1)]},appName),
        fetcher:async()=>assert.fail('a blocked native crop must not reach the model')});
      assert.equal(await blocked.foreground(image,new AbortController().signal,undefined,{appName,partial:true}),null,label);
    }
  }
});

test('UI collection and account roles never fall through to a model-written body or card',async()=>{
  const box=(text,y,height=24)=>({text,x:80,y,width:700,height});
  for(const [heading,lines] of [
    ['Saved pages',['The reference covers measurements from several coastal sites.','The handbook describes the next generation of sampling equipment.']],
    ['Account status',['Your subscription expires at the end of this period.','Renew your plan to keep access to additional storage.']],
  ]) {
    const layout={width:1000,height:700,boxes:[box(heading,160,34),...lines.map((text,i)=>box(text,245+i*80))]};
    const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText(layout,'Unknown Viewer'),
      fetcher:async()=>assert.fail('UI role evidence cannot be turned back into a body by the model')});
    assert.equal(await service.foreground(image,new AbortController().signal,undefined,{appName:'Unknown Viewer',partial:true}),null);
  }
});

test('embedded credential fields block the complete image before any model call outside password applications',async()=>{
  const layout={width:1000,height:700,boxes:[{text:'Restore access',x:120,y:150,width:300,height:34},
    {text:'Email address',x:140,y:240,width:200,height:24},
    {text:'Verification code',x:140,y:320,width:220,height:24}]};
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText(layout,'Notebook Viewer'),
    fetcher:async()=>assert.fail('an embedded account form must never be sent to vision')});
  assert.equal(await service.foreground(image,new AbortController().signal,undefined,{appName:'Notebook Viewer',partial:true}),null);
});

test('a timed-out normal vision request releases the slot while capture continues and the next page can be saved',async t=>{
  let started;
  const requested=new Promise(resolve=>{started=resolve;});
  const model=createServer((req,_res)=>{req.resume();req.once('end',()=>started());});
  model.listen(0,'127.0.0.1');await once(model,'listening');
  t.after(()=>{model.closeAllConnections();model.close();});
  const lines=['The reference marker remains above the highest water line.',
    'A second observer records the distance from the fixed marker.'];
  const layout={width:1000,height:700,boxes:[{text:'Estuary measurements',x:80,y:170,width:400,height:34},
    ...lines.map((text,i)=>({text,x:80,y:245+i*55,width:700,height:24}))]};
  const observer=createScreenObservationService({getTasks:async()=>[],timeoutMs:80,
    endpoint:'http://127.0.0.1:'+model.address().port,
    readCrop:async(_image,_signal,app)=>app==='Waiting viewer'
      ? {lines:['Reference panel','Incomplete source sentence']} : cropFromText(layout,app)});
  let app='Waiting viewer',captures=0;const saved=[];
  const recorder=createForegroundRecorder({platform:'darwin',support:async()=>({supported:true,message:''}),pollMs:3,samePageMs:45000,
    open:async()=>({capture:async()=>{captures++;return {app,image,pageKey:app,partial:true};},close(){}}),
    analyze:observer.foreground,save:async row=>{saved.push(row);}});
  t.after(()=>recorder.close());
  const before=performance.now();recorder.start();
  await Promise.race([requested,delay(1000).then(()=>assert.fail('normal vision request did not start'))]);
  const initialCaptures=captures;app='Other viewer';
  while(!saved.length&&performance.now()-before<1500)await delay(5);
  assert.equal(saved.length,1);assert.ok(captures>initialCaptures,'capture kept sampling during the blocked request');
  assert.equal(saved[0].activityEvidence.title,'Estuary measurements');
  assert.deepEqual(saved[0].activityEvidence.visibleLines,lines);
  assert.equal((await recorder.readStatus()).state,'recording');
  assert.ok(performance.now()-before<1500,'bounded model timeout must not stall the next observation');
  recorder.stop();await recorder.close();assert.equal((await recorder.readStatus()).state,'idle');
});


test('a partial conversation gets a cited short subject from filtered text only, keeping the first original body row',async()=>{
  const box=(text,x,y,width,height=28)=>({text,x,y,width,height});
  const prose=['Salt marsh plants buffer wave energy before it reaches the shore.',
    'Wave energy falls as it passes through dense salt marsh plants.',
    'Coastal restoration compares the vegetation width at each site.'];
  const rows=[box('Gemini Pro',60,140,170,25),box('gemini.google.com/app/example',90,65,400,20),
    ...prose.map((text,i)=>box(text,160,350+i*90,650)),box('Edit prompt',160,700,250),
    box('Never copy this unsent project 90210',160,760,450)];
  let calls=0,reply={screenObjects:[{text:'Salt marsh plants',row:1,use:'subject-matter'},{text:'Wave energy',row:2,use:'subject-matter'}]};
  const service=createScreenObservationService({getTasks:async()=>[{id:'unrelated',title:'Complete restoration plan'}],
    readCrop:async()=>cropFromText({width:1000,height:1200,boxes:rows},'Chrome'),
    fetcher:async(url,options)=>{
      calls++;assert.equal(url,'http://127.0.0.1:18187/v1/chat/completions');
      const request=JSON.parse(options.body);assert.equal(request.response_format.json_schema.name,'visible_activity_topic');
      assert.equal(typeof request.messages[1].content,'string');
      const evidence=JSON.parse(request.messages[1].content);
      assert.deepEqual(evidence.map(row=>row.text),prose);
      assert.doesNotMatch(options.body,/90210|unsent|image_url|data:image|gemini.google.com/);
      return completion(reply);
    }});
  const inspect=()=>service.foreground(image,new AbortController().signal,undefined,{appName:'Chrome',partial:true});
  const seen=await inspect();assert.equal(calls,1);
  assert.equal(seen.activityEvidence.title,'Salt marsh plants · Wave energy');
  assert.deepEqual(seen.activityEvidence.visibleLines,prose);
  assert.match(seen.summary,/查看可见答复片段/);assert.equal(seen.taskId,null);
  assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
  reply={screenObjects:[{text:'Invented shoreline project',row:1,use:'subject-matter'}]};
  const unsupported=await inspect();assert.equal(unsupported.activityEvidence.title,'可见答复片段');
  assert.deepEqual(unsupported.activityEvidence.visibleLines,prose);
});

test('cancelled text-only naming releases the observer for the next normal sample',async()=>{
  const rows=['One observation compares coastal winds with harbor pressure.',
    'Another comparison links harbor pressure with changing coastal winds.',
    'The same stations keep their measuring method unchanged.'].map((text,i)=>({text,x:300,y:180+i*35,width:550,height:18}));
  let cancel=true;
  const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:1000,height:650,boxes:rows},'Gemini'),
    fetcher:async(_url,{signal})=>{
      if(cancel)return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      return completion({screenObjects:[{text:'harbor pressure',row:1,use:'subject-matter'}]});
    }});
  const controller=new AbortController();const pending=observer.foreground(image,controller.signal,undefined,{appName:'Gemini',partial:true});
  setTimeout(()=>controller.abort(new Error('synthetic user cancellation')),10);
  await assert.rejects(pending,/synthetic user cancellation/);
  cancel=false;const next=await observer.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true});
  assert.equal(next.activityEvidence.title,'harbor pressure');
});


function distinctEncodedFrame(tag) {
  // Unit-test frame identity; OCR remains an explicit injected fixture. This
  // does not claim pixel/OCR coverage, which is independently replayed by QA.
  const bytes=Buffer.from(image.split(',')[1],'base64'),comment=Buffer.from(tag);
  return 'data:image/jpeg;base64,'+Buffer.concat([bytes.subarray(0,2),Buffer.from([255,254,0,comment.length+2]),comment,bytes.subarray(2)]).toString('base64');
}

test('normal foreground entry accumulates two distinct weak frames of one visit with original per-frame times and no invented completion',async()=>{
  const visit=randomUUID(),clock=Date.now();
  const lines=['The harbor pressure changes before the next coastal storm.',
    'The harbor pressure rises as a storm moves toward the shore.'];
  let current=0,calls=0;
  const observer=createScreenObservationService({getTasks:async()=>[{id:'unrelated',title:'Complete the harbor plan'}],
    readCrop:async()=>cropFromText({width:900,height:650,boxes:[{text:lines[current],x:280,y:220,width:530,height:18}]},'Gemini'),
    fetcher:async(_url,options)=>{
      calls++;const request=JSON.parse(options.body);assert.equal(request.response_format.json_schema.name,'conversation_frame_focus');
      const source=JSON.parse(request.messages[1].content);assert.deepEqual(source.map(row=>row.text),[lines[calls-1]]);
      assert.doesNotMatch(options.body,/image_url|data:image/);
      return completion({object:'harbor pressure',use:'subject-matter',evidence:[1]});
    }});
  const context=index=>({appName:'Gemini',partial:true,crop:{x:220,y:60,width:900,height:650,windowWidth:1300,windowHeight:900},screenVisitId:visit,capturedAt:new Date(clock+index*1000).toISOString()});
  const first=await observer.foreground(distinctEncodedFrame('first'),new AbortController().signal,undefined,context(0));
  assert.equal(first.activityEvidence.titleSource,'fragment-label');assert.deepEqual(first.activityEvidence.visibleLines,[lines[0]]);
  assert.equal(calls,0);current=1;
  const result=await observer.foreground(distinctEncodedFrame('second'),new AbortController().signal,undefined,context(1));
  assert.equal(calls,2);assert.equal(result.activityEvidence.title,'harbor pressure');
  assert.equal(result.activityEvidence.titleSource,'excerpt-topic');
  assert.deepEqual(result.activityEvidence.visibleLines,lines);
  assert.deepEqual(result.activityEvidence.visibleFrames,lines.map((line,index)=>({capturedAt:context(index).capturedAt,lines:[line]})));
  assert.match(result.summary,/连续画面/);assert.equal(result.taskId,null);assert.equal(result.progress,null);assert.deepEqual(result.completedParts,[]);
  const repeated=await observer.foreground(distinctEncodedFrame('second'),new AbortController().signal,undefined,context(2));
  assert.equal(repeated.activityEvidence.titleSource,'fragment-label');assert.equal(repeated.activityEvidence.visibleFrames,undefined);
  assert.equal(calls,2); // Static evidence cannot create another strong fragment.
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-multiframe-store-'));
  try {
    const file=join(dir,'tasks.json'),id=randomUUID(),stored={id,source:'automatic',appName:'Gemini',
      capturedAt:context(1).capturedAt,screenVisitId:visit,...result};
    await createCheckpointStore(file).add(stored);
    const saved=(await createCheckpointStore(file).read()).records[0];
    assert.deepEqual(saved.activityEvidence.visibleFrames,result.activityEvidence.visibleFrames);
    assert.deepEqual(saved.activityEvidence.visibleLines,lines);
    assert.throws(()=>createCheckpointStore(file).add({...stored,id:randomUUID(),capturedAt:context(0).capturedAt}),{status:400});
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('a visit change, duplicate pixels, private interlude and unrelated topic cannot supply the missing second frame',async()=>{
  const clock=Date.now()-20_000,visit=randomUUID(),other=randomUUID();let frame=0,calls=0,blocked=false;
  const text=['The harbor pressure changes before the next coastal storm.',
    'Coral colonies shelter small fish near the offshore reef.'];
  const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:900,height:650,boxes:[{text:text[frame],x:280,y:220,width:530,height:18},
      ...(blocked?[{text:'Account password',x:100,y:100,width:250,height:20},{text:'Recovery code',x:100,y:150,width:250,height:20}]:[])]},'Gemini'),
    fetcher:async()=>{calls++;return completion({sameSubject:true,parts:[{text:'harbor pressure',row:1}],evidence:[1,2]})}});
  let sequence=0;
  const see=(id=visit,pixels='A')=>observer.foreground(distinctEncodedFrame(pixels),new AbortController().signal,undefined,
    {appName:'Gemini',partial:true,crop:{x:220,y:60,width:900,height:650,windowWidth:1300,windowHeight:900},screenVisitId:id,capturedAt:new Date(clock+sequence++*1000).toISOString()});
  const weak=record=>{assert.equal(record.activityEvidence.titleSource,'fragment-label');assert.equal(record.activityEvidence.visibleFrames,undefined);};
  weak(await see());frame=1;weak(await see(visit,'A'));assert.equal(calls,0);
  weak(await see(other,'B'));assert.equal(calls,0);
  frame=0;weak(await see(visit,'C'));assert.equal(calls,0);
  blocked=true;assert.equal(await see(visit,'D'),null);assert.equal(calls,0);
  blocked=false;frame=1;weak(await see(visit,'E'));assert.equal(calls,0);
  frame=0;weak(await see(visit,'F'));assert.equal(calls,1); // Model guess cannot bridge unrelated original sentences.
});


test('offline and timed-out accumulated naming never turn weak frames into a fact, and cancellation discards old candidates',async()=>{
  const clock=Date.now()-10_000,visit=randomUUID();let current=0,calls=0,pending=true;
  const lines=['The harbor pressure changes as coastal winds approach the storm.',
    'The coastal winds strengthen while the harbor pressure rises offshore.',
    'The harbor pressure falls as the coastal winds leave the coast.'];
  const options={getTasks:async()=>[],timeoutMs:35,
    readCrop:async()=>cropFromText({width:900,height:650,boxes:[{text:lines[current],x:280,y:220,width:530,height:18}]},'Gemini'),
    fetcher:async(_url,{signal})=>{calls++;if(pending)return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      return completion({object:'harbor pressure',use:'subject-matter',evidence:[1]});}};
  let seq=0;const run=(observer)=>observer.foreground(distinctEncodedFrame('time-'+seq),new AbortController().signal,undefined,
    {appName:'Gemini',partial:true,crop:{x:220,y:60,width:900,height:650,windowWidth:1300,windowHeight:900},screenVisitId:visit,capturedAt:new Date(clock+seq++*1000).toISOString()});
  const offline=createScreenObservationService({...options,endpoint:'https://untrusted.invalid'});
  assert.equal((await run(offline)).activityEvidence.titleSource,'fragment-label');current=1;
  assert.equal((await run(offline)).activityEvidence.visibleFrames,undefined);assert.equal(calls,0);
  current=0;const observer=createScreenObservationService(options);assert.equal((await run(observer)).activityEvidence.titleSource,'fragment-label');
  current=1;await assert.rejects(run(observer));assert.equal(calls,1);
  pending=false;current=2;assert.equal((await run(observer)).activityEvidence.titleSource,'fragment-label');assert.equal(calls,1);
});

test('two complete main-pane sentences retain their recurring subject offline without borrowing old sidebar topics',async()=>{
  const rows=[{text:'Gemini',x:28,y:33,width:80,height:24},
    {text:'Recent conversations',x:18,y:109,width:170,height:23},
    {text:'Unrelated aurora reading',x:18,y:182,width:180,height:20},{text:'Old rainfall estimates',x:18,y:226,width:170,height:20},
    {text:'彗尾偏振度可以从不同观测角度分别测定。',x:298,y:237,width:402,height:34},
    {text:'彗尾偏振度随尘埃颗粒的尺度分布而变化。',x:298,y:301,width:474,height:30}];
  const observer=createScreenObservationService({getTasks:async()=>[],endpoint:'https://untrusted.invalid',
    readCrop:async()=>cropFromText({width:1100,height:680,boxes:rows},'Gemini'),
    fetcher:async()=>assert.fail('independent literal subject recurrence needs no model')});
  const seen=await observer.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true});
  assert.equal(seen.activityEvidence.title,'彗尾偏振度');assert.equal(seen.activityEvidence.titleSource,'excerpt-topic');
  assert.deepEqual(seen.activityEvidence.visibleLines,rows.slice(-2).map(row=>row.text));
  assert.doesNotMatch(JSON.stringify(seen),/aurora|rainfall/);assert.equal(seen.taskId,null);assert.equal(seen.progress,null);
});

test('a clipped answer with no recurring subject keeps its original excerpts under an explicit generic label despite a local model collage',async()=>{
  const lines=['认文档中的位置，但没有完整的原始标题。','取正文仍可能在另一处被丢弃。','到区域仍看不到完整的可核对内容。'];
  const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:900,height:650,boxes:lines.map((text,index)=>({text,x:280,y:190+index*55,width:500,height:20}))},'ChatGPT'),
    fetcher:async()=>completion({screenObjects:[{text:'文档中的位置',row:1,use:'subject-matter'},{text:'可核对内容',row:3,use:'subject-matter'}]})});
  const seen=await observer.foreground(image,new AbortController().signal,undefined,{appName:'ChatGPT',partial:true});
  assert.equal(seen.activityEvidence.title,'可见答复片段');assert.equal(seen.activityEvidence.titleSource,'fragment-label');
  assert.deepEqual(seen.activityEvidence.visibleLines,lines);assert.equal(seen.taskId,null);assert.deepEqual(seen.completedParts,[]);
});

async function independentFramePair(lines,objects,uses=['subject-matter','subject-matter']) {
  let frame=0,calls=0;const visit=randomUUID(),clock=Date.now()-1000;
  const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:1100,height:680,boxes:[{text:lines[frame],x:312,y:237,width:650,height:30}]},'Gemini'),
    fetcher:async(_url,options)=>{
      const request=JSON.parse(options.body);assert.equal(request.response_format.json_schema.name,'conversation_frame_focus');
      const rows=JSON.parse(request.messages[1].content);assert.deepEqual(rows.map(row=>row.text),[lines[calls]]);
      const index=calls++;return completion({object:objects[index],use:uses[index],evidence:[1]});
    }});
  const context=index=>({appName:'Gemini',partial:true,screenVisitId:visit,capturedAt:new Date(clock+index*1000).toISOString(),
    crop:{x:220,y:90,width:1100,height:680,windowWidth:1560,windowHeight:900}});
  const first=await observer.foreground(distinctEncodedFrame('independent-first'),new AbortController().signal,undefined,context(0));
  assert.equal(first.activityEvidence.titleSource,'fragment-label');assert.deepEqual(first.activityEvidence.visibleLines,[lines[0]]);assert.equal(calls,0);
  frame=1;const second=await observer.foreground(distinctEncodedFrame('independent-second'),new AbortController().signal,undefined,context(1));
  return {first,second,calls};
}

test('independent frame judgments can retain an explicitly named entity with its possessive property, without inventing a common substring',async()=>{
  const lines=['晶格振动频率随温度升高而略微变化。','晶格振动频率的温度系数描述这一变化的斜率。'];
  const {second,calls}=await independentFramePair(lines,['晶格振动频率','晶格振动频率的温度系数']);
  assert.equal(calls,2);assert.equal(second.activityEvidence.title,'晶格振动频率');
  assert.equal(second.activityEvidence.titleSource,'excerpt-topic');assert.deepEqual(second.activityEvidence.visibleLines,lines);
  assert.equal(second.activityEvidence.visibleFrames.length,2);assert.equal(second.taskId,null);assert.equal(second.progress,null);
});

test('a model cannot promote shared instructional wording or a name used as a formatting example into one work object',async()=>{
  for(const example of [
    {lines:['限制条件需要说明滑轨支点允许的转动方向。','限制条件需要说明光导两端的出射角度。'],objects:['限制条件','限制条件']},
    {lines:['本节用辐射传热率作为排版示例说明表格层级。','辐射传热率可以由温差和接触面积分别估算。'],objects:['辐射传热率','辐射传热率']},
    {lines:['晶格振动频率的温度系数描述该曲线斜率。','晶格振动频率的误差范围描述这次测量精度。'],objects:['晶格振动频率的温度系数','晶格振动频率的误差范围']}
  ]) {
    const {second}=await independentFramePair(example.lines,example.objects);
    assert.equal(second.activityEvidence.titleSource,'fragment-label');assert.equal(second.activityEvidence.visibleFrames,undefined);
    assert.deepEqual(second.activityEvidence.visibleLines,[example.lines[1]]);assert.equal(second.taskId,null);assert.deepEqual(second.completedParts,[]);
  }
});

test('an explicit input region never becomes a weak excerpt, even between a send button and an assistant-looking typed line',async()=>{
  const text='We would like to meet next week to discuss the new course.';
  const rows=[{text:'Gemini',x:28,y:33,width:80,height:24},{text:'输入消息',x:312,y:130,width:180,height:28},
    {text:'Assistant:',x:312,y:180,width:180,height:26},{text,x:312,y:237,width:650,height:30},
    {text:'We will send an invitation if that time is convenient.',x:312,y:301,width:650,height:30},
    {text:'Send',x:650,y:600,width:120,height:26}];
  let calls=0;const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:1100,height:680,boxes:rows},'Gemini'),
    fetcher:async()=>{calls++;assert.fail('input text must not reach naming or vision')}});
  const seen=await observer.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true,
    screenVisitId:randomUUID(),capturedAt:new Date().toISOString(),crop:{x:220,y:90,width:1100,height:680,windowWidth:1560,windowHeight:900}});
  assert.equal(seen,null);assert.equal(calls,0);
});

test('screen-local object cues retain source rows without turning a single mention into a visit topic or task',async()=>{
  const lines=['The waxy leaf cuticle reduces water loss during dry conditions.',
    'Guard cells close when the air becomes too dry.',
    'Microscopy records the exposed surface at several magnifications.'];
  const rows=lines.map((text,i)=>({text,x:300,y:185+i*55,width:600,height:24}));
  let proposal={screenObjects:[{text:'waxy leaf cuticle',row:1,use:'subject-matter'},{text:'Guard cells',row:2,use:'subject-matter'}]};
  const observer=createScreenObservationService({getTasks:async()=>[{id:'task',title:'Finish plant biology'}],
    readCrop:async()=>cropFromText({width:1000,height:650,boxes:rows},'Gemini'),
    fetcher:async(_url,options)=>{
      const request=JSON.parse(options.body);assert.equal(request.response_format.json_schema.name,'visible_activity_topic');
      assert.doesNotMatch(options.body,/image_url|Finish plant biology/);
      return completion(proposal);
    }});
  const run=()=>observer.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true});
  const seen=await run();
  assert.equal(seen.activityEvidence.title,'本屏可见 · waxy leaf cuticle / Guard cells');
  assert.equal(seen.activityEvidence.titleSource,'fragment-label');assert.equal(seen.activityEvidence.visibleFrames,undefined);
  assert.deepEqual(seen.activityEvidence.visibleLines,lines);assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
  assert.match(seen.summary,/本屏可见 · waxy leaf cuticle \/ Guard cells/);
  proposal={screenObjects:[{text:'waxy leaf cuticle',row:2,use:'subject-matter'},{text:'Invented course',row:1,use:'subject-matter'}]};
  assert.equal((await run()).activityEvidence.title,'可见答复片段');
  proposal={screenObjects:[{text:'waxy leaf cuticle',row:1,use:'example-name'},{text:'Guard cells',row:2,use:'meta-or-interface'}]};
  assert.equal((await run()).activityEvidence.title,'可见答复片段');
});

test('normal foreground math keeps the independently readable formula instead of only introductory prose',async()=>{
  const lines=['Two independently observed groups are described in this answer.',
    'The notation below names the expected difference only.',
    'No missing right hand expression is supplied here.',
    'E[X−Y]','Var(X−Y)'];
  const rows=lines.map((text,i)=>({text,x:312,y:130+i*48,width:i<3?650:240,height:22}));
  const service=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:1100,height:680,boxes:rows},'Gemini'),
    fetcher:async()=>assert.fail('the literal formula cue does not need semantic invention')});
  const seen=await service.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true,
    crop:{x:220,y:90,width:1100,height:680,windowWidth:1560,windowHeight:900}});
  assert.equal(seen.activityEvidence.title,'本屏可见 · E[X−Y]');assert.equal(seen.activityEvidence.titleSource,'fragment-label');
  assert.ok(seen.activityEvidence.visibleLines.includes('E[X−Y]'));assert.ok(seen.activityEvidence.visibleLines.includes('Var(X−Y)'));
  assert.equal(seen.activityEvidence.visibleLines.length,4);assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
  assert.doesNotMatch(JSON.stringify(seen),/variance formula|expected value formula|= 0/);
});

for(const repeated of [true,false]) test(`schema-compliant screen objects ${repeated?'recover a strong subject from independent source hits':'retain a single mention only as a screen-local cue'}`,async()=>{
  const lines=['Observation compares canopy temperature with surface moisture,',
    repeated?'Further checks link canopy temperature to evaporation,':'Further checks link wind direction to evaporation,',
    'The stations retain identical calibration throughout the survey.'];
  const rows=lines.map((text,i)=>({text,x:300,y:180+i*55,width:600,height:24}));
  let calls=0;
  const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:1000,height:650,boxes:rows},'Gemini'),
    fetcher:async(_url,options)=>{
      calls++;const request=JSON.parse(options.body),schema=request.response_format.json_schema.schema;
      assert.deepEqual(schema.required,['screenObjects']);assert.equal(schema.additionalProperties,false);
      assert.deepEqual(Object.keys(schema.properties),['screenObjects']);
      const response={screenObjects:[{text:'canopy temperature',row:1,use:'subject-matter'}]};
      assert.deepEqual(Object.keys(response),schema.required);
      return completion(response);
    }});
  const seen=await observer.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true});
  assert.equal(calls,1,'the normal wire-schema path really executes exactly one model request');
  assert.equal(seen.activityEvidence.title,repeated?'canopy temperature':'本屏可见 · canopy temperature');
  assert.equal(seen.activityEvidence.titleSource,repeated?'excerpt-topic':'fragment-label');
  assert.deepEqual(seen.activityEvidence.visibleLines,lines);assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
});

test('a one-off second screen object cannot erase an independently recurring first object',async()=>{
  const lines=['Observation compares canopy temperature with surface moisture,',
    'Further checks link canopy temperature to evaporation,',
    'The stations retain identical calibration throughout the survey.'];
  const observer=createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText({width:1000,height:650,boxes:lines.map((text,i)=>({text,x:300,y:180+i*55,width:600,height:24}))},'Gemini'),
    fetcher:async()=>completion({screenObjects:[{text:'canopy temperature',row:1,use:'subject-matter'},{text:'identical calibration',row:3,use:'subject-matter'}]})});
  const seen=await observer.foreground(image,new AbortController().signal,undefined,{appName:'Gemini',partial:true});
  assert.equal(seen.activityEvidence.title,'canopy temperature');assert.equal(seen.activityEvidence.titleSource,'excerpt-topic');
  assert.deepEqual(seen.activityEvidence.visibleLines,lines);
});

test('the normal partial-chat path retains a verified two-row wrapped paragraph and keeps real layout and privacy rejections',async()=>{
  const texts=['深海沉积物中的微生物群落受到氧浓度和温度的共同影响，',
    '研究人员在相同取样深度比较不同海域中群落组成的变化，'];
  let rows=texts.map((text,i)=>({text,x:312,y:220+i*36,width:650,height:24}));
  const observer=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText({width:1100,height:680,boxes:rows},'Gemini'),
    fetcher:async()=>assert.fail('weak original paragraph rows require no model')});
  const context={appName:'Gemini',partial:true,crop:{x:220,y:90,width:1100,height:680,windowWidth:1560,windowHeight:900}};
  const seen=await observer.foreground(image,new AbortController().signal,undefined,context);
  assert.deepEqual(seen.activityEvidence.visibleLines,texts);assert.equal(seen.activityEvidence.titleSource,'fragment-label');
  assert.equal(seen.activityEvidence.title,'可见画面摘录');assert.equal(seen.taskId,null);assert.equal(seen.progress,null);assert.deepEqual(seen.completedParts,[]);
  rows=[{text:'输入消息',x:312,y:180,width:200,height:24},...rows];
  assert.equal(await observer.foreground(image,new AbortController().signal,undefined,context),null);
  rows=[{text:'Account password',x:312,y:180,width:300,height:24},{text:'Recovery code',x:312,y:220,width:300,height:24}];
  assert.equal(await observer.foreground(image,new AbortController().signal,undefined,context),null);
  rows=[{text:'Unrelated heading',x:312,y:180,width:250,height:24},{text:'Another short label',x:312,y:220,width:260,height:24}];
  let reason;
  assert.equal(await observer.foreground(image,new AbortController().signal,undefined,context,value=>{reason=value;}),null);assert.equal(reason,'chat-layout');
  assert.equal(observer.isBusy(),false);
});

test('isBusy reflects the foreground analysis slot and releases it after cancellation',async()=>{
  let entered,release;
  const ready=new Promise(resolve=>{entered=resolve;});
  const observer=createScreenObservationService({getTasks:async()=>[],readCrop:async(_image,signal)=>{
    entered();await new Promise(resolve=>{release=resolve;});signal.throwIfAborted();return {lines:[]};
  }});
  const abort=new AbortController();assert.equal(observer.isBusy(),false);
  const pending=observer.foreground(image,abort.signal,undefined,{appName:'Gemini',partial:true});
  await ready;assert.equal(observer.isBusy(),true);abort.abort(new Error('synthetic cancellation'));release();
  await assert.rejects(pending,/synthetic cancellation/);assert.equal(observer.isBusy(),false);
});

const desktopScopeCrop={x:200,y:80,width:1000,height:700,windowWidth:1500,windowHeight:1000};
const desktopScopeLines=['地表土壤在连续的降雨期间逐渐吸收水分。','较大的土壤颗粒之间保留了一些可以流动的空气。'];
function desktopScopeLayout(){return {width:1000,height:700,boxes:[{text:'Field observations',x:260,y:145,width:400,height:32},
  ...desktopScopeLines.map((text,i)=>({text,x:260,y:210+i*32,width:610,height:22}))]};}

test('visible-desktop takes the early OCR-only branch without application, task, reader, paper or model inference',async()=>{
  let reads=0;const no=()=>assert.fail('desktop OCR must not inspect task, document, focus or model services');
  const observer=createScreenObservationService({getTasks:async()=>no(),getKnownDocuments:async()=>no(),getDocumentOwners:async()=>no(),getFocusTaskId:async()=>no(),fetcher:async()=>no(),
    readCrop:async(_image,_signal,app,scope)=>{reads++;assert.equal(app,undefined);assert.equal(scope,'visible-desktop');
      return {...cropFromText(desktopScopeLayout()),document:{title:'Forged reference',source:'arxiv',position:{page:8,total:12}}};}});
  const result=await observer.foreground(image,new AbortController().signal,'unrelated-task',{sourceScope:'visible-desktop',partial:true,crop:desktopScopeCrop,
    appName:'Gemini',pageTitle:'A fabricated author and task',visibleDocument:{title:'Forged reference',source:'arxiv'},screenVisitId:randomUUID()});
  assert.equal(reads,1);assert.equal(result.taskId,null);assert.equal(result.activityEvidence.titleSource,'fragment-label');
  assert.equal(result.activityEvidence.readingSource,'visible-content');assert.deepEqual(result.activityEvidence.visibleLines,desktopScopeLines);
  assert.equal(result.summary,'桌面可见原文：\n'+desktopScopeLines.join('\n'));
  assert.deepEqual(Object.keys(result).sort(),['activityEvidence','completedParts','nextStep','progress','taskId'].concat('summary').sort());
  assert.deepEqual(result.completedParts,[]);assert.equal(result.nextStep,'');assert.equal(result.progress,null);
  assert.deepEqual(Object.keys(result.activityEvidence).sort(),['kind','readingSource','title','titleSource','visibleLines'].sort());
});

test('desktop abstention never reaches a model, including absent geometry, unclear OCR, sensitive text and input roles',async()=>{
  let reads=0;let crop=cropFromText(desktopScopeLayout());const skips=[];
  const observer=createScreenObservationService({getTasks:async()=>assert.fail('no tasks'),fetcher:async()=>assert.fail('no model'),readCrop:async()=>{reads++;return crop;}});
  const see=context=>observer.foreground(image,new AbortController().signal,undefined,context,reason=>skips.push(reason));
  assert.equal(await see({sourceScope:'visible-desktop',partial:true}),null);assert.equal(reads,0);
  assert.equal(await see({sourceScope:'visible-desktop',crop:desktopScopeCrop}),null);assert.equal(reads,0);
  const context={sourceScope:'visible-desktop',partial:true,crop:desktopScopeCrop,appName:'Gemini'};
  for(const change of [()=>({lines:[]}),()=>({...cropFromText(desktopScopeLayout()),privacyBlocked:true}),
    ()=>{const p=cropFromText(desktopScopeLayout());p.rawLayout=structuredClone(p.rawLayout);p.rawLayout.boxes[1].text+=' disagreement';return p;},
    ()=>{const layout=desktopScopeLayout();layout.boxes.push({text:'Message input',x:200,y:620,width:220,height:18});return cropFromText(layout);}]) {
    crop=change();assert.equal(await see(context),null);
  }
  assert.equal(skips.length,6);assert.ok(skips.every(reason=>['unverified-content','unreadable-text'].includes(reason)));
});

test('cancelling desktop OCR releases the normal foreground slot without any model fallback',async()=>{
  let entered,release;const ready=new Promise(resolve=>{entered=resolve;});
  const observer=createScreenObservationService({getTasks:async()=>assert.fail('no tasks'),fetcher:async()=>assert.fail('no model'),
    readCrop:async(_image,signal)=>{entered();await new Promise(resolve=>{release=resolve;});signal.throwIfAborted();return {lines:[]};}});
  const abort=new AbortController(),pending=observer.foreground(image,abort.signal,undefined,{sourceScope:'visible-desktop',partial:true,crop:desktopScopeCrop});
  await ready;assert.equal(observer.isBusy(),true);abort.abort(new Error('desktop cancelled'));release();
  await assert.rejects(pending,/desktop cancelled/);assert.equal(observer.isBusy(),false);
});
