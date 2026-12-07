import test from 'node:test';
import assert from 'node:assert/strict';
import {buildActivityStorylines} from '../src/activity-storylines.ts';
import {activitySummary} from '../src/focus-review-http.ts';
import {dayActivityBlocks} from '../../contracts/day-activity.ts';
const now=Date.now();
const from=new Date(now-10*60_000).toISOString(),to=new Date(now-9*60_000).toISOString();
const date=to.slice(0,10);
const base={date,today:date,timezone:'UTC',observations:[],sessions:[],totalSeconds:0,summary:'',partial:false,trackingSince:from};
test('the review headline describes one concrete answer even though it cannot establish sustained work',()=>{
 const review={...base,aiSessions:[{appName:'Codex',runId:'synthetic',conversationId:'synthetic-chat',title:'核对卷号',
   from,to,state:'finished',userExcerpt:'核对合成卷号。',assistantExcerpt:'卷号为十四。',turnSummary:{title:'核对卷号',summary:'合成卷号为十四。'}}]};
 review.storylines=buildActivityStorylines(review);
 assert.equal(dayActivityBlocks(review.storylines).length,0);
 assert.match(activitySummary(review),/核对卷号.*合成卷号为十四/);
 assert.doesNotMatch(activitySummary(review),/不足以确认|持续工作|已完成/);
});
test('pure background runtime and repeated window titles do not become completed work in the headline',()=>{
 const review={...base,aiSessions:[{appName:'Codex',runId:'synthetic',title:'Codex',from,to,state:'finished'}]};
 review.storylines=buildActivityStorylines(review);
 assert.match(activitySummary(review),/尚无可核对的具体内容/);
 assert.doesNotMatch(activitySummary(review),/完成|专注/);
});

test('the private review GET response carries singleton readable evidence and the same headline without model or account access',async()=>{
 const {createReviewHttp}=await import('../src/focus-review-http.ts');
 const review={...base,aiSessions:[{appName:'ChatGPT',runId:'synthetic',conversationId:'synthetic-chat',title:'合成资料',
   from,to,state:'finished',userExcerpt:'核对合成资料的卷号。',assistantExcerpt:'卷号十四。'}]};
 const handler=createReviewHttp({observe:async()=>{},read:async()=>structuredClone(review)},
   {read:async()=>({records:[]})},async()=>({date:'2026-01-01',timezone:'UTC',tasks:[]}),undefined,()=>now,
   sessions=>({sessions,summaries:{}}),()=>[]);
 let status,body;
 await handler({url:'/api/v1/focus-review',method:'GET',headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}},
   {writeHead(code){status=code;},end(value){body=JSON.parse(value);}});
 assert.equal(status,200);assert.equal(body.storylines.goals.length,1);
 const row=body.storylines.goals[0].segments.flatMap(segment=>segment.evidence).find(e=>e.basis==='ai-reply');
 assert.equal(row.basis,'ai-reply');assert.match(row.description,/答复摘录.*卷号十四/);
 assert.match(body.summary,/卷号十四/);assert.equal(dayActivityBlocks(body.storylines).length,0);
});

test('the daily headline and assistant retain both an earlier and recent sourced material without adding a task',async()=>{
  const {createReviewHttp}=await import('../src/focus-review-http.ts');
  const {EventEmitter}=await import('node:events');
  const end=Date.parse('2026-12-06T15:00:00Z'), day='2026-12-06';
  const makeRow=(id,at,appName,text)=>({id,at,appName,source:'automatic',summary:'画面摘录',
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:'可见答复片段',
      titleSource:'fragment-label',visibleLines:[text]}});
  const observations=[makeRow('morning','2026-12-06T09:15:00Z','资料阅读器','潮汐谐波分解说明了分潮的振幅。'),
    makeRow('latest','2026-12-06T14:25:00Z','网页浏览器','主镜镀膜记录了镀层厚度的变化。')];
  const review={...base,date:day,today:day,observations};
  const names=[{title:'潮汐谐波分解',evidenceIds:['o:morning']},{title:'主镜镀膜',evidenceIds:['o:latest']}];
  const handler=createReviewHttp({observe:async()=>{},read:async()=>structuredClone(review)},{read:async()=>({records:[]})},
    async()=>({date:day,timezone:'UTC',tasks:[]}),undefined,()=>end,sessions=>({sessions,summaries:{}}),()=>[],{},()=>names);
  async function get(url) {
    const response=new EventEmitter();
    let data;
    response.writeHead=code=>assert.equal(code,200);
    response.end=chunk=>{data=JSON.parse(chunk);};
    await handler({method:'GET',url,headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}},response);
    return data;
  }
  const actual=await get('/api/v1/focus-review?date='+day);
  assert.deepEqual(actual.excerptSubjects,[names[1],names[0]]);
  for (const item of names) assert.ok(actual.summary.includes(item.title));
  const dossier=await get('/api/v1/day-assistant?date='+day);
  assert.deepEqual(dossier.topics.filter(t=>t.support==='content').map(t=>t.title),names.map(t=>t.title));
  const quotes=dossier.pages.flatMap(p=>p.evidence).filter(row=>row.kind==='visible-text');
  assert.deepEqual(quotes.map(row=>row.at),observations.map(row=>row.at.replace('Z','.000Z')));
  assert.ok(quotes.every(row=>!row.taskId && !row.to));
});

test('the headline prioritizes a sustained reading axis over an unrelated one-off event while retaining the reader and page',()=>{
 const earlier=new Date(now-15*60_000).toISOString();
 const review={...base,observations:[{id:'reader',at:to,summary:'显示第3页。',source:'automatic',appName:'FocusDesk 论文阅读器',
   paper:{id:'1706.03762',title:'合成材料',view:'pdf',position:{page:3,total:15}}}],storylines:{unknownCount:0,goals:[
   {id:'reader-goal',title:'核对合成材料',progress:'',segments:[{from:earlier,to,evidence:[
     {id:'o:early',at:earlier,source:'FocusDesk 论文阅读器',description:'显示第1 / 15页。'},
     {id:'o:reader',at:to,source:'FocusDesk 论文阅读器',description:'显示第3 / 15页。'},
   ]}]},
   {id:'bicycle',title:'校园自行车登记凭证',progress:'',segments:[{from:to,to,evidence:[{id:'b',at:to,source:'校园服务',description:'核对一次自行车登记凭证。'}]}]},
 ]}};
 const summary=activitySummary(review);
 assert.match(summary,/论文阅读器记录.*合成材料.*第3 \/ 15页/);
 assert.doesNotMatch(summary,/自行车/);
});

test('a day of isolated records gives the named material a place beside recent conversations in time order',()=>{
 const at=m=>new Date(Date.UTC(2026,11,2,1,m)).toISOString();
 const point=(id,minute,source,description,basis)=>({id,at:at(minute),source,basis,description,
   ...(basis.startsWith('ai-')?{origin:'ai-session'}:{})});
 const goal=(id,title,evidence)=>({id,title,progress:'',segments:evidence.map(p=>({from:p.at,to:p.at,evidence:[p]}))});
 const document=goal('material','查看《岛屿供水图》',[point('o:map',2,'Chrome','查看《岛屿供水图》','observed-material')]);
 const ai1=goal('ticket','核对取票编号',[point('q:1',12,'Codex','提问摘录「请看取票页面最下方一串完整的号码。」；结果待确认','ai-question')]);
 const ai2=goal('clock','核对时钟设置',[point('q:2',17,'Codex','答复摘录「时区为东京。」','ai-reply')]);
 const ai3=goal('paper','整理校刊',[point('q:3',23,'Codex','提问摘录「请把这条原始提问全文留在详情，核对校刊纸张尺寸。」；结果待确认','ai-question')]);
 const review={...base,storylines:{unknownCount:0,goals:[ai1,document,ai3,ai2]}};
 assert.equal(dayActivityBlocks(review.storylines).length,0);
 const summary=activitySummary(review);
 assert.match(summary,/岛屿供水图.*核对时钟设置.*整理校刊/u);
 assert.match(summary,/时区为东京/u);
 assert.doesNotMatch(summary,/核对取票编号|提问摘录|原始提问全文|页码|读完|分钟/u);
});

test('a mixed goal can show its named material even when its latest evidence is a question',()=>{
 const material={id:'o:map',at:from,source:'Chrome',basis:'observed-material',description:'查看《潮汐索引》'};
 const question={id:'q',at:to,source:'Codex',origin:'ai-session',basis:'ai-question',description:'提问摘录「请说明图例中的虚线和实线分别代表什么。」；结果待确认'};
 const review={...base,storylines:{unknownCount:0,goals:[{id:'shared',title:'核对潮汐图例',progress:'',
   segments:[{from,to,evidence:[material,question]}]}]}};
 const summary=activitySummary(review);
 assert.match(summary,/潮汐索引/u);
 assert.match(summary,/核对潮汐图例/u);
 assert.doesNotMatch(summary,/提问摘录|虚线和实线|完成|一直查看/u);
});

test('a title copied literally from a source question cannot reintroduce the entire request into the headline',()=>{
 const request='等我从码头回来以后能帮我逐个核对每一页的材料吗';
 const question={id:'q',at:from,source:'Codex',origin:'ai-session',basis:'ai-question',description:'提问摘录「'+request+'？」；结果待确认'};
 const answer={id:'r',at:to,source:'Codex',origin:'ai-session',basis:'ai-reply',description:'答复摘录「目录列出三页。」'};
 const goal={id:'g',title:request,progress:'',segments:[{from,to,evidence:[question,answer]}]};
 const review={...base,storylines:{unknownCount:0,goals:[goal]}};
 const summary=activitySummary(review);
 assert.ok(!summary.includes(request));
 assert.match(summary,/Codex.*目录列出三页/u);
 assert.ok(review.storylines.goals[0].segments[0].evidence[0].description.includes(request));
});
