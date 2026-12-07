import test from 'node:test';
import assert from 'node:assert/strict';
import {buildExcerptSubjectsRequest,parseExcerptSubjects,createExcerptSubjects} from '../src/excerpt-subjects.ts';

const lines=['样本比例之差由两组独立样本的观测结果确定。','该差值的期望由两组总体比例共同决定。'];
const input={id:'o:sample',lines};
const proposal={subjects:[{title:'查看样本比例之差的期望',anchors:[{source:1,row:1,text:'样本比例之差'},{source:1,row:2,text:'期望'}],
  evidence:lines.map((_quote,index)=>({source:1,row:index+1,role:'body'}))}]};
const reply=value=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
const review=(text=lines)=>({date:'2026-12-06',timezone:'Asia/Shanghai',observations:[{id:'sample',at:'2026-12-06T08:00:00.000Z',source:'automatic',summary:'',
  activityEvidence:{kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',title:'可见画面摘录',visibleLines:text}}]});

test('material subjects preserve literal citations and can name a single information-rich source',()=>{
  const [result]=parseExcerptSubjects(proposal,[input]);
  assert.equal(result.title,'查看样本比例之差的期望');assert.deepEqual(result.evidenceIds,['o:sample']);
  assert.deepEqual(result.citations,lines.map((quote,index)=>({id:input.id,row:index+1,quote})));
  for(const [line,text] of [
    ['叶绿素吸收的光谱随分子结构发生变化。','叶绿素'],
    ['Ablation experiments isolate sparse attention in long sequences.','sparse attention'],
    ['留白区域为展览入口的指示提供清晰的层次。','展览入口'],
    ['E[X−Y]','E[X−Y]']]) {
    const row={id:'o:new',lines:[line]},value={subjects:[{title:'查看'+text,anchors:[{source:1,row:1,text}],evidence:[{source:1,row:1,role:'body'}]}]};
    assert.equal(parseExcerptSubjects(value,[row])[0]?.title,'查看'+text);
  }
});

test('model categories cannot authorize fabricated titles, incorrect quotes, outcomes or references to other work',()=>{
  const clone=()=>structuredClone(proposal);
  const variants=[];
  for(const mutate of [
    p=>p.subjects[0].title='查看样本比例之差并完成推导',
    p=>p.subjects[0].title='查看不存在的论文',
    p=>p.subjects[0].evidence[0].quote+=' fabricated',
    p=>p.subjects[0].evidence[0].source=99,
    p=>p.subjects[0].evidence[0].row=0,
    p=>p.subjects[0].evidence[0].role='quoted-or-meta',
    p=>p.subjects[0].anchors[0].text='样本比',
  ]) {const value=clone();mutate(value);variants.push(value);}
  for(const value of variants) assert.deepEqual(parseExcerptSubjects(value,[input]),[]);
  const reported='你在 Gemini 看两组样本比例之差，随后返回这里讨论读屏验收。';
  const value={subjects:[{title:'查看样本比例之差',anchors:[{source:1,row:1,text:'样本比例之差'}],evidence:[{source:1,row:1,role:'body'}]}]};
  assert.deepEqual(parseExcerptSubjects(value,[{id:'o:review',lines:[reported]}]),[],'a model body guess cannot turn a retrospective reference into the other screen material');
  const promised='我会用样本比例之差解释后续的全部例题。';
  assert.deepEqual(parseExcerptSubjects(value,[{id:'o:review',lines:[promised]}]),[]);
});

test('different materials cannot be merged merely by selecting one object from each',()=>{
  const other={id:'o:plant',lines:['叶绿素吸收的光谱随分子结构发生变化。']};
  const value=structuredClone(proposal);
  value.subjects[0].evidence.push({source:2,row:1,role:'body'});
  assert.deepEqual(parseExcerptSubjects(value,[input,other]),[]);
});

test('read returns immediately and serializes requests, reusing the same day cache for smaller views',async()=>{
  let calls=0,release;
  const read=createExcerptSubjects({delayMs:0,cooldownMs:0,fetcher:async()=>{calls++;await new Promise(resolve=>{release=resolve;});return reply(proposal);}});
  try {
    const first=read(review());assert.ok(Array.isArray(first));assert.deepEqual(first,[]);
    await Promise.resolve();assert.equal(calls,1);
    for(let i=0;i<20;i++)assert.deepEqual(read(review()),[]);
    assert.equal(calls,1);
    release();await read.idle();
    assert.deepEqual(read(review()),[{title:'查看样本比例之差的期望',evidenceIds:['o:sample']}]);
    assert.equal(calls,1);
    assert.deepEqual(read({...review(),observations:[]}),[]);
    assert.equal(calls,1);
  } finally {read.close();}
});

test('corrections, deletion and privacy filtering invalidate cached output on the current read',async()=>{
  let calls=0;
  const read=createExcerptSubjects({delayMs:0,cooldownMs:60_000,fetcher:async()=>{calls++;return reply(proposal);}});
  try {
    read(review());await read.idle();assert.equal(read(review()).length,1);
    assert.deepEqual(read(review(['A different permitted document now occupies this record.'])),[]);
    assert.deepEqual(read(review(['password: hypotheticalCredential123'])),[]);
    assert.deepEqual(read({...review(),observations:[]}),[]);
    assert.deepEqual(read({...review(),date:'2026-12-07'}),[]);
    assert.equal(calls,1);
  } finally {read.close();}
});

test('deleted pending rows never start inference and remote endpoints receive no input',async()=>{
  let calls=0;
  for(const endpoint of ['https://example.com','http://192.168.1.2:18187','http://127.0.0.1:18187/?secret=x']) {
    const read=createExcerptSubjects({endpoint,delayMs:0,fetcher:async()=>{calls++;throw Error('must not run');}});
    assert.deepEqual(read(review()),[]);await read.idle();read.close();
  }
  const read=createExcerptSubjects({delayMs:60_000,fetcher:async()=>{calls++;return reply(proposal);}});
  read(review());read({...review(),observations:[]});await read.idle();read.close();assert.equal(calls,0);
});

test('failure backs off and never publishes truncated, invented or stale content',async()=>{
  let clock=1000,calls=0;
  const read=createExcerptSubjects({now:()=>clock,delayMs:0,cooldownMs:0,fetcher:async()=>{calls++;return Response.json({choices:[{finish_reason:'length',message:{content:JSON.stringify(proposal)}}]});}});
  try {read(review());await read.idle();assert.deepEqual(read(review()),[]);assert.equal(calls,1);clock+=90_001;read(review());await read.idle();assert.equal(calls,2);assert.deepEqual(read(review()),[]);}finally{read.close();}
});

test('request contains bounded excerpts and citation schema, never an app-based purpose guess',()=>{
  const request=buildExcerptSubjectsRequest('test-local',[input]);
  assert.equal(request.model,'test-local');assert.equal(request.temperature,0);
  assert.equal(request.response_format.json_schema.name,'excerpt_subjects');
  assert.match(request.messages[0].content,/没有|不借应用名|不证明/);
  assert.deepEqual(JSON.parse(request.messages[1].content)[0].rows.map(row=>row.quote),lines);
});

test('background subjects wait for and yield to foreground screen analysis',async()=>{
  let idle=false,calls=0,aborted=false;
  const read=createExcerptSubjects({delayMs:0,canInfer:()=>idle,fetcher:async(_url,options)=>{
    calls++;return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>{aborted=true;reject(options.signal.reason);},{once:true}));
  }});
  try {
    assert.deepEqual(read(review()),[]);await read.idle();assert.equal(calls,0);
    idle=true;read(review());await Promise.resolve();assert.equal(calls,1);
    idle=false;await read.idle();assert.equal(aborted,true);assert.deepEqual(read(review()),[]);assert.equal(calls,1);
  } finally {read.close();}
});

test('a retrospective mention embedded after an introductory clause is still not the lecture itself',()=>{
  const quote='刚才的回顾确认，您在另一个窗口读山地积雪对融水径流的影响。';
  const rows=[{id:'o:retrospective',lines:[quote]}];
  const value={subjects:[{title:'查看山地积雪',anchors:[{source:1,row:1,text:'山地积雪'}],evidence:[{source:1,row:1,role:'body'}]}]};
  assert.deepEqual(parseExcerptSubjects(value,rows),[]);
});

test('a functional summary heading cannot replace the material object',()=>{
  const rows=[{id:'o:heading',lines:['先给你一句话总结，后面再进入完整的论证过程。']}];
  const value={subjects:[{title:'查看一句话总结',anchors:[{source:1,row:1,text:'一句话总结'}],evidence:[{source:1,row:1,role:'body'}]}]};
  assert.deepEqual(parseExcerptSubjects(value,rows),[]);
});

test('a reference introduction is never stripped away to promote its continuation as an independent explanation',()=>{
  const rows=[{id:'o:continuation',lines:['刚才的回顾确认，您在另一个窗口读这些材料。','山地积雪的变化与融水径流的季节分布有关。']}];
  const value={subjects:[{title:'查看山地积雪',anchors:[{source:1,row:2,text:'山地积雪'}],evidence:[{source:1,row:2,role:'body'}]}]};
  assert.deepEqual(parseExcerptSubjects(value,rows),[]);
});
