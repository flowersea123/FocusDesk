import test from 'node:test';import assert from 'node:assert/strict';
import {createServer} from 'node:http';import {once} from 'node:events';import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createScreenObservationService} from '../src/screen-observation.ts';import {cropFromText} from '../src/visible-lesson.ts';
import {createReviewHttp} from '../src/focus-review-http.ts';import {createFocusReview} from '../src/focus-review.ts';import {createCheckpointStore} from '../src/checkpoint-store.ts';
import {synthesisEvidence} from '../../contracts/daily-synthesis.ts';
const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ+AD//Z';
const caption='按最近记录排列。单次内容只标记录时刻，不推算工作时长。';
const chrome=['最近在看什么 最近一小时看到的材料与原文对您',caption];
const box=(text,x,y,width,height=20)=>({text,x,y,width,height});
const layout=()=>({width:1800,height:800,boxes:[box(chrome[0],40,145,500),box(chrome[1],40,210,700),box('09:59:29•ChatGPT',40,280,300)]});
const passage=['Salt marsh roots retain fine sediment during the flood.','The riverbank soil remains stable after the current slows.'];

test('capture rejects review chrome before task or vision inference, even with quoted card titles',async()=>{
  const no=async()=>assert.fail('review UI must not enter task/model inference');
  for(const texts of [chrome,['最近在看什么 最近一小时看到的材料与原文对您','09:59:29•ChatGPT'],
    ['最近在看什么','单次内容只标记录时刻','不推算工作时长。']]) {
    const ocr={...layout(),boxes:texts.map((text,i)=>box(text,40,145+i*50,700))};
    const observer=createScreenObservationService({getTasks:no,fetcher:no,readCrop:async()=>cropFromText(ocr,'ChatGPT')});
    assert.equal(await observer.foreground(image,new AbortController().signal,undefined,{appName:'ChatGPT',partial:true}),null);
  }
});

test('a separately proven document column survives beside the review, while a card quoting that title cannot borrow it',async()=>{
  const document={title:'Estuary field guide',source:'reference',passages:passage};
  let x=1000;
  const observer=createScreenObservationService({getTasks:async()=>assert.fail('no task guessing'),fetcher:async()=>assert.fail('no image model'),readCrop:async()=>{
    const ocr=layout();ocr.boxes.push(box(document.title,x,120,500,32),...passage.map((text,i)=>box(text,x,185+i*35,600)));return cropFromText(ocr);
  }});
  const context={appName:'Google Chrome',partial:true,visibleDocument:document};
  const reading=await observer.foreground(image,new AbortController().signal,undefined,context);
  assert.equal(reading.taskId,null);assert.equal(reading.activityEvidence.title,document.title);assert.deepEqual(reading.activityEvidence.visibleLines,passage);
  x=100;assert.equal(await observer.foreground(image,new AbortController().signal,undefined,context),null);
  const inferred=createScreenObservationService({getTasks:async()=>assert.fail('no inferred owner'),fetcher:async()=>assert.fail('no image model'),readCrop:async()=>{
    const ocr=layout();ocr.boxes.push(box(document.title,1000,120,500,32),...passage.map((text,i)=>box(text,1000,185+i*35,600)));
    return {...cropFromText(ocr),document};
  }});
  assert.equal(await inferred.foreground(image,new AbortController().signal,undefined,{appName:'Google Chrome',partial:true}),null);

});

test('genuine software/research prose may name the product and quote its labels without becoming an echo',async()=>{
  const lines=['The FocusDesk renderer preserves quoted source text as individual records.',
    'The study discusses “最近在看什么” as an interface label rather than a reading goal.'];
  const ocr={width:1000,height:700,boxes:[box('Software interface study',260,145,450,32),...lines.map((t,i)=>box(t,260,210+i*32,650))]};
  for(const appName of ['ChatGPT','Gemini']) {
    const observer=createScreenObservationService({getTasks:async()=>[],fetcher:async()=>assert.fail('clear prose needs no model'),readCrop:async()=>cropFromText(ocr,appName)});
    const result=await observer.foreground(image,new AbortController().signal,undefined,{appName,partial:true});
    assert.deepEqual(result.activityEvidence.visibleLines,lines);assert.equal(result.taskId,null);
  }
});

test('normal historical HTTP and day-assistant share the content view and preserve raw disk rows plus foreground timing',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-echo-http-')),path=join(dir,'tasks.json');
  const at=time=>'2026-12-07T'+time+':00.000Z';let clock=Date.parse(at('01:59'));
  const overview={date:'2026-12-07',timezone:'UTC',tasks:[],focus:null};await writeFile(path,JSON.stringify(overview));
  const store=createCheckpointStore(path),reviews=createFocusReview(path,{now:()=>clock});
  const record=(time,lines,extra={})=>({id:randomUUID(),source:'automatic',appName:'ChatGPT',capturedAt:at(time),taskId:null,summary:'原始观察。',nextStep:'',progress:null,completedParts:[],
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:'待核实材料',titleSource:'excerpt-topic',visibleLines:lines},...extra});
  const echoes=[record('01:59',chrome),record('02:00',['最近在看什么','单次内容只标记录时刻','不推算工作时长。']),record('02:01',[chrome[0],'09:59:29•ChatGPT'])];
  const mixed=record('02:02',['正常使用时写进时间轴的第一条记录。',caption,'是新版。接下来直接对照你正常使用时的画面']);
  const genuine=record('02:03',passage,{appName:'Gemini',activityEvidence:{kind:'reading',readingSource:'visible-content',title:'Estuary sediment',titleSource:'visible-heading',visibleLines:passage}});
  for(const r of [...echoes,mixed,genuine])await store.add(r);
  await reviews.recordAppSpan('ChatGPT',Date.parse(at('01:59')),Date.parse(at('02:02')));clock=Date.parse(at('02:05'));
  const before=await readFile(path+'.checkpoints.json','utf8');
  const handler=createReviewHttp(reviews,store,async()=>overview,undefined,()=>clock,sessions=>({sessions,summaries:{}}),()=>[],{},()=>[]);
  const server=createServer(handler);server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const read=await fetch(base+'/api/v1/focus-review?date=2026-12-07').then(r=>r.json());
  assert.equal(read.observations.length,5);assert.equal(read.foregroundCoverage.foregroundSeconds,180);
  const ids=read.storylines.goals.flatMap(g=>g.segments.flatMap(s=>s.evidence.map(e=>e.id)));
  assert.ok(echoes.every(r=>!ids.includes('o:'+r.id)));assert.ok(ids.includes('o:'+genuine.id));
  assert.ok(read.storylines.goals.filter(g=>g.evidenceKind!=='screen-text').every(g=>!g.segments.some(s=>s.evidence.some(e=>e.id==='o:'+mixed.id))));
  assert.equal(read.foregroundCoverage.periods.flatMap(p=>p.bodyEvidence).length,0);
  const digest=synthesisEvidence(read);assert.ok(echoes.every(r=>!digest.some(e=>e.id===r.id)));
  const dossier=await fetch(base+'/api/v1/day-assistant?date=2026-12-07').then(r=>r.json());
  const text=dossier.pages.flatMap(p=>p.evidence).map(e=>e.text).join('\n');
  assert.doesNotMatch(text,/最近在看什么|单次内容只标记录时刻/);assert.match(text,/Salt marsh roots/);
  assert.equal(await readFile(path+'.checkpoints.json','utf8'),before);
});
