import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaperReader, paperFromHeader, paperTitleFromFirstPage } from '../src/foreground-mac/paper-reader.ts';
import { withMacFrameReaders } from '../src/foreground-mac/adapter.ts';
import { webDocumentFromText } from '../src/foreground-mac/web-document.ts';
import { expandsPaperTitle, knownPaperTitle, recordedPaper } from '../src/arxiv-paper.ts';

const box = (text, x, y, height = 16) => ({text, x, y, height});
const title = '[1706.03762] Attention Is All You Need';
const pdf = box('https://arxiv.org/pdf/1706.03762#page=2', 130, 55);
const toolbar = [box('5', 502, 97), box('/ 15', 530, 99), box('100%', 600, 97)];

test('a suppressed Chrome transition keeps only its known app and never fills a missing sample', async () => {
  let sample = {app:'Google Chrome',pageTitle:'翻译此页？',image:'unused pixels',pageKey:'private key'};
  let secure = false;
  const capture = withMacFrameReaders({capture:async () => sample,close:async () => {}},
    {active:async () => secure,close() {}});
  const app = sample.app;
  assert.deepEqual(await capture.capture(),{kind:'app-only',app,reason:'obscured'});
  assert.deepEqual(await capture.capture(undefined,[{app,mode:'time-only'}]),{kind:'app-only',app,reason:'policy'});
  assert.equal(await capture.capture(undefined,[{app,mode:'skip'}]),null);
  sample = null;
  assert.equal(await capture.capture(),null);
  secure = true;
  assert.deepEqual(await capture.capture(),{kind:'unavailable',reason:'secure-input'});
  await capture.close();
});

test('learns a PDF title from its first page and uses it when turning the page', async () => {
  const content = {width:1120,height:760,boxes:[
    box('1706.03762v7.pdf',200,88,24), box('Attention Is All You Need',350,212,27),
    box('Ashish Vaswani',420,270,14),box('iv:1706.03762v7 [cs.CL] 2 Aug 2023',165,270,210),box('nCapolgogte.com',400,310,32),
    box('Abstract',530,395,17),box('An unrelated visible footer',240,660,30),
  ]};
  assert.equal(paperTitleFromFirstPage(content), 'Attention Is All You Need');
  let reads = 0;
  const read = createPaperReader(async image => [
    box('arxiv.org/pdf/1706.03762',130,55),box(image + ' / 15',450,94),box('100%',520,94)
  ],async () => { reads++; return content; });
  const input = {app:'Google Chrome',pageKey:'doc',pageTitle:'1706.03762v7.pdf'};
  assert.equal((await read({...input,pageKey:'loading',pageTitle:'arxiv.org/pdf/1706.03762#page=1',image:'1'})).paper.title,undefined);
  assert.equal(reads,0);
  assert.deepEqual((await read({...input,image:'1'})).paper,
    {id:'1706.03762',view:'pdf',title:'Attention Is All You Need',position:{page:1,total:15}});
  assert.deepEqual((await read({...input,image:'2'})).paper,
    {id:'1706.03762',view:'pdf',title:'Attention Is All You Need',position:{page:2,total:15}});
  assert.equal(reads,1);
});

test('a conflicting address blocks rerouting a paper-shaped window title into a paper visit', async () => {
  const read = createPaperReader(async () => [box('example.org/results',130,52)]);
  const frame = await read({app:'Google Chrome',pageTitle:title,pageKey:'fake',image:'frame'});
  assert.equal(frame.paperTitleContradicted,true);
  assert.equal(recordedPaper({source:'automatic',appName:frame.app,pageTitle:frame.pageTitle,paperTitleContradicted:true}),undefined);
});

test('web title OCR requires a main heading and body and verifies site name against the address', () => {
  const frame = {app:'Google Chrome',pageKey:'docs',pageTitle:'State as a Snapshot – React'};
  const boxes=[
    box('react.dev/learn/state-as-a-snapshot',120,52),
    box('State as a Snapshot',285,198,31),
    box('Setting state requests a new render of the component.',285,252,14),
    box('State behaves like a snapshot in the current render.',285,275,14),
  ];
  const text = {width:1120,height:760,boxes};
  const passages=boxes.slice(2).map(b=>b.text);
  assert.deepEqual(webDocumentFromText(frame,text),{title:'State as a Snapshot',source:'react',passages});
  assert.deepEqual(webDocumentFromText(frame,{...text,boxes:[box('example.org/doc',120,52),...boxes.slice(1)]}),
    {title:'State as a Snapshot',passages});
  assert.equal(webDocumentFromText({...frame,pageTitle:'State as a Snapshot - Google Search'},text),undefined);
  assert.equal(webDocumentFromText(frame,{...text,boxes:[boxes[0],box('State as a Snapshot',30,190,10),...boxes.slice(2)]}),undefined);
  assert.equal(webDocumentFromText(frame,{...text,boxes:boxes.slice(0,2)}),undefined);
});

test('reaches a scrolled section only when the foreground address anchor, sidebar document name and body agree', () => {
  const frame = {app:'Google Chrome', pageKey:'docs',pageTitle:'Coroutines and tasks – Python documentation'};
  const boxes = [
    box('-- docs.python.org/3/library/asyncio-task.html#task-groups',155,78),
    box('Coroutines and tasks',42,208,16),
    box('Task groups',397,141,32),
    box('Task groups combine a task creation API with a reliable way to wait.',398,200,24),
    box('All tasks are awaited when the context manager exits.',435,345,23),
  ];
  const window = {width:1440,height:1037,boxes};
  assert.deepEqual(webDocumentFromText(frame,window),{title:'Coroutines and tasks',source:'python',section:'Task groups',
    passages:boxes.slice(3).map(b=>b.text)});
  assert.equal(webDocumentFromText(frame,{...window,boxes:boxes.slice(1)}),undefined);
  assert.equal(webDocumentFromText(frame,{...window,boxes:[boxes[0],...boxes.slice(2)]}),undefined);
});

test('a verified article keeps its visible body section and ignores nearby navigation', () => {
  const frame = {app:'Google Chrome',pageTitle:'Field Notes on River Banks — Local Journal',pageKey:'chapter'};
  const line = (text,y,height,width=560) => ({text,x:180,y,height,width});
  const name = 'Field Notes on River Banks';
  const heading = line('2. Studying the Sediment',254,28,320);
  const body = [line('The survey crew weighed a new sediment sample at each stop.',307,17),
    line('They marked each sample on a map of the river bank.',339,18)];
  const read = entries => webDocumentFromText(frame,{width:1200,height:820,boxes:[line(name,180,42),...entries]});
  assert.equal(read([heading,...body]).section,heading.text);
  assert.equal(read([line('Related reading',228,16),heading,...body]).section,undefined);
  assert.equal(read([heading,line('3. The Winter Survey',282,27),...body]).section,undefined);
  assert.equal(read([{...heading,height:19},...body]).section,undefined);
  assert.equal(read([heading,...body,line('Related articles',386,16),line('3. The Winter Survey',430,27)]).section,heading.text);
});

test('verified abstracts join wrapped body sentences and exclude authors, sidebars, metadata and other pages', () => {
  const name='A study of stellar surfaces', paper={id:'2001.01234',title:name,view:'abstract'};
  const frame={app:'Google Chrome',paper,pageTitle:'[2001.01234] '+name,pageKey:'stars'};
  const window={width:1280,height:900,boxes:[
    box('(Submitted on 1 Jan 2020)',20,60,14),box(name,20,90,28),
    box('A collaborator researches a different scientific question.',20,146,16),
    box('We observed bright emission using a network',40,184,16),box('of sensitive radio receivers.',40,206,16),
    box('The annular structure persisted during the next observation.',40,228,16),
    box('Subscribers receive exclusive material from our editors.',1050,207,16),
    box('Subjects: Research in the observational sciences.',20,263,14),
    box('A cited journal uses very different instrumentation.',40,295,16)]};
  const expected=['We observed bright emission using a network of sensitive radio receivers.',
    'The annular structure persisted during the next observation.'];
  assert.deepEqual(webDocumentFromText(frame,window),{title:name,source:'arxiv',passages:expected});
  assert.equal(webDocumentFromText({...frame,paper:{...paper,view:'pdf'}},window),undefined);
  assert.equal(webDocumentFromText({...frame,paper:{...paper,title:'Another study of stellar surfaces'}},window),undefined);
  assert.equal(webDocumentFromText(frame,{...window,boxes:window.boxes.slice(0,2)}).passages,undefined);
});

test('requires a visible arXiv address and reads the PDF viewer page and total as a pair', () => {
  assert.deepEqual(paperFromHeader(title, [pdf, ...toolbar]), {id:'1706.03762', view:'pdf', position:{page:5, total:15}});
  assert.deepEqual(paperFromHeader(title, [pdf]), {id:'1706.03762', view:'pdf'});
  assert.deepEqual(paperFromHeader(title, [pdf, box('5 / 15', 124, 190), toolbar[2]]), {id:'1706.03762', view:'pdf'});
  assert.deepEqual(paperFromHeader(title, [pdf, box('22 / 15  100%', 600, 97)]), {id:'1706.03762', view:'pdf'});
  assert.equal(paperFromHeader(title, [box(pdf.text, 130, 300)]), undefined);
  assert.equal(paperFromHeader(title, [box('example.com/arxiv.org/pdf/1706.03762', 130, 55)]), undefined);
  assert.equal(paperFromHeader(title, []), undefined);
});

test('matches abstract titles to the actual identifier, including legacy and versioned addresses', () => {
  assert.deepEqual(paperFromHeader(title, [box('arxiv.org/abs/1706.03762', 130, 55)]),
    {id:'1706.03762', view:'abstract', title:'Attention Is All You Need'});
  assert.deepEqual(paperFromHeader(title, [box('https://arxiv.org/abs/math.GT/0309136v3', 130, 55)]),
    {id:'math.GT/0309136v3', view:'abstract'});
});

test('waits for the new arXiv article body when its address and tab have already changed', async () => {
  const name = 'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding';
  const window = heading => ({width:1440,height:1037,boxes:[
    box('[Submitted on 12 Jun 2017 (v1)]',23,224,17),box(heading,23,256,27),
    box('The main article has several coauthors',23,305,25),
  ]});
  const read = createPaperReader(async () => [box('X ° arxiv.org/abs/1810.04805',120,52)],
    async image => window(image === 'loading' ? 'Attention Is All You Need' : name));
  const frame = {app:'Google Chrome',pageKey:'bert',pageTitle:'[1810.04805] '+name};
  assert.equal(await read({...frame,image:'loading'}),null);
  assert.equal(await read({...frame,image:'loading'}),null);
  const settled = await read({...frame,image:'settled'});
  assert.deepEqual(settled.paper,{id:'1810.04805',view:'abstract',title:name});
});

test('a middle-elided macOS window title expands only from the same abstract and preserves the complete title on a later PDF', async () => {
  const title='BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding';
  const clipped='BERT: Pre-trainin…ers for Language Understanding';
  const id='1810.04805', abstractURL=box('arxiv.org/abs/'+id,120,52);
  const page=heading=>({width:1280,height:900,boxes:[
    box('(Submitted on 11 Oct 2018)',20,60,14),box(heading,20,90,28),
    box('A study with several independent experiments.',40,146,16),
    box('We report a second complete set of observations.',40,166,16)]});
  const read=createPaperReader(async img=>[img==='pdf'?box('arxiv.org/pdf/'+id,120,52):abstractURL],
    async img=>img==='header'?undefined:page(img==='conflict'?'BERT: Pre-training other systems for clinical image retrieval':title));
  const frame={app:'Google Chrome',pageKey:'paper',pageTitle:'['+id+'] '+clipped};
  assert.equal((await read({...frame,image:'header'})).paper.title,clipped);
  assert.equal(await read({...frame,image:'conflict'}),null);
  assert.equal((await read({...frame,image:'settled'})).paper.title,title);
  assert.equal(webDocumentFromText(frame,page(title)).title,title);
  assert.equal(webDocumentFromText(frame,page('BERT: Pre-training other systems for clinical image retrieval')),undefined);
  assert.equal((await read({...frame,image:'header'})).paper.title,title);
  assert.equal((await read({...frame,image:'pdf',pageTitle:id+'.pdf'})).paper.title,title);
  const saved=name=>({source:'automatic',paper:{id,title:name,view:'abstract'}});
  assert.equal(knownPaperTitle([saved(title),saved(clipped)],id),title);
  assert.equal(knownPaperTitle([saved(clipped),saved(title)],id),title);
  assert.equal(expandsPaperTitle('BERT: Pre-trainin… unrelated suffix',title),false);
});

test('a generic tab, result page, or isolated sidebar title cannot become a verified article', () => {
  const frame = {app:'Google Chrome',pageKey:'docs',pageTitle:'Coroutines and tasks – Python documentation'};
  const boxes = [box('docs.python.org/guide',120,52),box('Coroutines and tasks',60,195,26),
    box('A different article about scheduling',430,200,36),
    box('The scheduler chooses which runnable thread to execute.',430,257,18),
    box('A thread can yield before its time slice ends.',430,300,18)];
  const window = {width:1120,height:760,boxes};
  assert.equal(webDocumentFromText(frame,window),undefined);
  const centered = [box('Coroutines and tasks',380,195,26),...boxes.slice(3)];
  assert.equal(webDocumentFromText(frame,{...window,boxes:[box('arxiv.org/search?q=tasks',120,52),...centered]}),undefined);
  assert.equal(webDocumentFromText({...frame,pageTitle:'Research article'},{...window,
    boxes:[box('Research article',380,195,26),...boxes.slice(3)]}),undefined);
});

test('drops a Chrome translation panel; recognizes the restored foreground and caches identical frames', async () => {
  let requests = 0;
  const read = createPaperReader(async image => {
    ++requests;
    const prompt = box('Translate this page?', 520, 120);
    if (image === 'with-overlay') return [pdf, prompt];
    return image === 'beside-toolbar' ? [pdf, ...toolbar, prompt] : [pdf, ...toolbar];
  });
  const original = {pageKey:'front', app:'Google Chrome', pageTitle:title, image:'original'};
  assert.equal(await read({...original, pageTitle:'翻译此页？'}), null);
  assert.equal(requests, 0);
  assert.equal(await read({...original, image:'with-overlay'}), null);
  assert.equal(await read({...original, image:'with-overlay'}), null);
  assert.equal(requests, 1);
  assert.deepEqual((await read(original)).paper.position, {page:5, total:15});
  assert.deepEqual((await read(original)).paper.position, {page:5, total:15});
  await read({...original, app:'Safari'});
  assert.equal(requests, 2);
  assert.deepEqual((await read({...original, image:'beside-toolbar'})).paper.position, {page:5, total:15});
  assert.equal(requests, 3);
});

test('a failed OCR attempt leaves ordinary recording available and throttles immediate retries', async () => {
  let requests = 0;
  const read = createPaperReader(async () => { ++requests; return undefined; });
  const frame = {app:'Google Chrome', pageKey:'front', image:'frame'};
  assert.equal(await read(frame), frame);
  assert.equal(await read(frame), frame);
  assert.equal(requests, 1);
});
