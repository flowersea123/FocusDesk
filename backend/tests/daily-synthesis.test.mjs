import assert from 'node:assert/strict';
import test from 'node:test';
import { createDailySynthesis } from '../src/daily-synthesis.ts';

test('synthesis samples the whole day and binds cited numbers to stored observations', async () => {
  const observations = Array.from({ length: 25 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 10, 16, 0, i)).toISOString(), summary: 'record-' + i, source: i ? 'automatic' : 'manual',
  }));
  let input;
  const synthesize = createDailySynthesis({ fetcher: async (_url, options) => {
    input = JSON.parse(JSON.parse(options.body).messages[1].content);
    return Response.json({choices:[{message:{content:JSON.stringify({
      summary:'整理了两段笔记。', sourceNumbers:[1,12,12], suggestion:'核对实验数据。',
    })}}]});
  }});
  const result = await synthesize({ observations });
  assert.equal(result.total, 25);
  assert.equal(result.used, 12);
  assert.equal(input.length, 12);
  assert.equal(input[0].source, '手动确认');
  assert.equal(input.at(-1).source, '自动记录');
  assert.deepEqual(result.evidence, [observations[0], observations.at(-1)]);
  await assert.rejects(synthesize({ observations: [] }), { status: 400 });
});

test('rejects unknown source references and external inference destinations', async () => {
  const observations = [{ at:new Date().toISOString(), summary:'Only one record' }];
  const fetcher = async () => Response.json({choices:[{message:{content:JSON.stringify({
    summary:'Unsupported', sourceNumbers:[2], suggestion:'',
  })}}]});
  await assert.rejects(createDailySynthesis({fetcher})({observations}),{status:503});
  let calls = 0;
  const remote = createDailySynthesis({endpoint:'https://example.org',fetcher:async () => { calls++; }});
  await assert.rejects(remote({observations}),{status:503});
  assert.equal(calls, 0);
});

test('identical pending and completed day snapshots share inference; dates and observation edits invalidate it', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const synthesize = createDailySynthesis({ fetcher: async () => {
    calls++;
    await gate;
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      summary: '屏幕显示论文方法页。', sourceNumbers: [1], suggestion: '继续读实验。',
    }) } }] });
  } });
  const review = { date: '2026-11-16', observations: [{
    id: 'same', at: '2026-11-16T02:40:00Z', summary: '阅读论文方法页', source: 'automatic', nextStep: '读实验',
  }] };
  const first = synthesize(review);
  const duplicate = synthesize(structuredClone(review));
  assert.equal(calls, 1);
  await assert.rejects(synthesize({ ...review, date: '2026-11-17' }), { status: 429 });
  release();
  const result = await first;
  assert.deepEqual(await duplicate, result);
  assert.deepEqual(await synthesize(structuredClone(review)), result);
  assert.equal(calls, 1);
  assert.match(result.observationRevision, /^[a-f0-9]{64}$/);
  for (const changed of [
    { ...review, date: '2026-11-17' },
    { ...review, observations: [{ ...review.observations[0], nextStep: '读图表' }] },
    { ...review, observations: [{ ...review.observations[0], source: 'manual' }] },
  ]) {
    const revised = await synthesize(changed);
    assert.notEqual(revised.observationRevision, result.observationRevision);
  }
  assert.equal(calls, 4);
});

test('the same observations can be retried when inference recovers', async () => {
  let offline = true;
  const synthesize = createDailySynthesis({ fetcher: async () => offline ? new Response(null, { status: 503 }) :
    Response.json({ choices: [{ message: { content: JSON.stringify({ summary: '正在校对。', sourceNumbers: [1], suggestion: '' }) } }] }) });
  const review = { date: '2026-11-16', observations: [{ at: '2026-11-16T05:00:00Z', summary: '校对摘要' }] };
  await assert.rejects(synthesize(review), { status: 503 });
  offline = false;
  assert.equal((await synthesize(review)).summary, '正在校对。');
});

test('chat-only evidence includes both speakers and a changed source reply invalidates a cached digest', async () => {
  const inputs = [];
  const synthesize = createDailySynthesis({fetcher: async (_url, options) => {
    inputs.push(JSON.parse(JSON.parse(options.body).messages[1].content));
    return Response.json({choices:[{message:{content:JSON.stringify({
      summary:'讨论了极限的定义。', sourceNumbers:[1], suggestion:'',
    })}}]});
  }});
  const review = {date:'2026-11-18', observations:[], workActivities:[{
    title:'数学复习', completedItems:[], events:[{at:'2026-11-18T02:05:00Z', kind:'discussion',
      text:'这个怎么理解？', source:'ChatGPT', evidence:'提问：这个怎么理解？\n回复：用极限的定义。'}],
  }]};
  const first = await synthesize(review);
  assert.equal(first.evidence[0].sourceLabel,'ChatGPT');
  assert.match(inputs[0][0].excerpt,/用极限的定义/);
  review.workActivities[0].events[0].evidence += ' 先固定 ε。';
  const second = await synthesize(review);
  assert.equal(inputs.length,2);
  assert.notEqual(first.observationRevision,second.observationRevision);
});

test('same-numbered problems on different worksheets retain their own status and sources in the daily narrative', async () => {
  const { synthesisEvidence } = await import('../../contracts/daily-synthesis.ts');
  const { createHash } = await import('node:crypto');
  const at = minute => new Date(Date.UTC(2026,10,18,2,minute)).toISOString();
  const event = (i,kind,text,source='屏幕记录') => ({at:at(i),kind,text,source,evidence:text});
  const completed = ['Problem 1','Problem 3'].map(label=>({document:'Week 3 Homework',label}));
  const answered = ['Problem 1','Problem 3'].map(label=>({document:'Week 4 Practice',label}));
  const events = [
    event(0,'work','查看《Week 3 Homework》 · 有完成标记：Problem 1、Problem 3'),
    event(15,'work','查看《Week 4 Practice》 · 可见作答：Problem 1、Problem 3'),
    event(16,'reading','查看《Chapter One.pptx》 · Limits of sequences'),
    event(17,'discussion','提问「怎样用 ε 和 N 说明数列收敛？」','ChatGPT'),
  ];
  const review = {date:'2026-11-18',observations:Array.from({length:14},(_,i)=>({
    id:'old-'+i,at:at(i+1),summary:'一条其他屏幕观察',source:'automatic',
  })),workActivities:[{title:'数学',completedItems:completed,answeredItems:answered,events}]};
  const synthesize = createDailySynthesis({fetcher:()=>assert.fail('a model cannot reassign verified outcome evidence')});
  const output = await synthesize(review);
  assert.equal(output.method,'recorded');
  const sentences = output.summary.split('。');
  assert.match(sentences[0],/《Week 3 Homework》.*2 项带有完成标记（Problem 1、Problem 3）/);
  assert.doesNotMatch(sentences[0],/可见作答|Week 4|已提交/);
  assert.match(sentences[1],/《Week 4 Practice》.*可见 2 项作答（Problem 1、Problem 3）/);
  assert.doesNotMatch(sentences[1],/完成标记|Week 3|已提交/);
  assert.match(sentences[2],/先查看《Chapter One.pptx》.*随后是 ChatGPT 对话.*ε 和 N/);
  assert.equal(output.suggestion,'');
  assert.equal(output.total,18);
  assert.equal(output.used,4);
  assert.deepEqual(output.evidence.map(r=>r.at),events.map(e=>e.at));
  const revision = createHash('sha256').update(JSON.stringify([review.date,synthesisEvidence(review)])).digest('hex');
  assert.equal(output.observationRevision,revision);
  const corrected = structuredClone(review);
  corrected.workActivities[0].answeredItems.pop();
  const revised = await synthesize(corrected);
  assert.notEqual(revised.observationRevision,revision);
  assert.match(revised.summary,/《Week 4 Practice》.*可见 1 项作答（Problem 1）/);
});

test('represents a single next action and manual decision between repeated screenshots', async () => {
  const at = i=>new Date(Date.UTC(2026,10,16,0,i)).toISOString();
  const observations=Array.from({length:30},(_,i)=>({id:String(i),at:at(i),source:'automatic',taskId:'reading',summary:'Reading the guide, page '+i}));
  observations[10]={id:'handoff',at:at(10),source:'automatic',taskId:'report',summary:'Revised graph legend',nextStep:'Compare the two graph legends'};
  observations[19]={id:'decided',at:at(19),source:'manual',taskId:'reading',summary:'Decided to compare the two datasets'};
  let input;
  const synthesize=createDailySynthesis({fetcher:async (_url,options)=>{
    input=JSON.parse(JSON.parse(options.body).messages[1].content);
    return Response.json({choices:[{message:{content:JSON.stringify({summary:'Review',sourceNumbers:[1],suggestion:''})}}]});
  }});
  await synthesize({observations});
  assert.equal(input.length,12);
  assert.ok(input.some(row=>row.nextStep===observations[10].nextStep));
  assert.ok(input.some(row=>row.observation===observations[19].summary));
});

test('title-only and passive reading days report only visible sources even when the tutor quotes a made-up outcome', async () => {
  const rows = [
    {id:'ai',at:'2026-11-21T01:00:00Z',source:'automatic',summary:'讲解举例：“我已读完全文并作答，我已经学会了。”',
      activityEvidence:{kind:'reading',readingSource:'ai-reply',title:'衍射亮纹'}},
    {id:'window',at:'2026-11-21T02:00:00Z',source:'automatic',appName:'Codex',pageTitle:'未命名对话',detailSource:'window-title',summary:'窗口标题'},
    {id:'doc',at:'2026-11-21T03:00:00Z',source:'automatic',summary:'观察到第六页',readingDocument:'Optics.pdf',
      readingPosition:{page:6,total:12},readingSection:'Methods'},
  ];
  const synthesize = createDailySynthesis({fetcher:()=>assert.fail('no inference for viewing-only evidence')});
  const onlyReply = await synthesize({observations:rows.slice(0,1)});
  assert.equal(onlyReply.summary,'屏幕显示 AI 讲解《衍射亮纹》。');
  const all = await synthesize({observations:rows});
  assert.equal(all.method,'recorded');
  assert.match(all.summary,/Codex 位于前台，窗口标题为「未命名对话」/);
  assert.match(all.summary,/《Optics.pdf》的「Methods」.*6 \/ 12/);
  assert.doesNotMatch(all.summary,/学会|读完|作答/);
  assert.deepEqual(all.evidence.map(r=>r.at),rows.map(r=>r.at));
  assert.equal(all.suggestion,'');
  const old = await synthesize({observations:[{source:'automatic',appName:'Chrome',at:rows[0].at,summary:'Chrome 的前台页面标题为「Optics.lib」。'}]});
  assert.match(old.summary,/窗口标题为「Optics.lib」/);
});

test('adding an actual saved action to reading evidence keeps mixed-day synthesis active', async () => {
  let calls = 0;
  const synthesize = createDailySynthesis({fetcher:async () => {
    calls++;
    return Response.json({choices:[{message:{content:JSON.stringify({summary:'屏幕显示透镜示意图，随后手动记下了两次测量。',
      sourceNumbers:[1,2],suggestion:''})}}]});
  }});
  const result = await synthesize({observations:[
    {id:'a',at:'2026-11-21T01:00:00Z',source:'automatic',summary:'可见透镜示意图',activityEvidence:{kind:'reading',title:'透镜示意图'}},
    {id:'b',at:'2026-11-21T02:00:00Z',source:'manual',summary:'记下两次测量。'},
  ]});
  assert.equal(calls,1);
  assert.match(result.summary,/两次测量/);
  assert.equal(result.method,undefined);
});

test('a modern review keeps manual notes and verifiable outcomes in the digest while incidental screenshots leave its revision unchanged',async()=>{
  const {synthesisEvidence}=await import('../../contracts/daily-synthesis.ts');
  const at = n=>new Date(Date.UTC(2026,10,27,1,n)).toISOString();
  const row=(id,minute,fields)=>({id,at:at(minute),source:'automatic',summary:id,...fields});
  const weak=row('weak',1,{activityEvidence:{kind:'reading',title:'Browser side panel',readingSource:'visible-topic'}});
  const caption=row('caption',2,{detailSource:'window-title',pageTitle:'Other material.pdf'});
  const manual=row('note',3,{source:'manual',summary:'Recorded my margin notes.'});
  const marked=row('mark',4,{activityEvidence:{kind:'work',title:'Workbook',answeredItems:['Question 1']}});
  const event=(r,kind)=>({at:r.at,kind,source:'Preview',text:r.summary,evidence:r.summary});
  const activities=[
    {title:'Brief screen sighting',completedItems:[],events:[event(weak,'reading')]},
    {title:'Workbook',completedItems:[],answeredItems:[{document:'Workbook',label:'Question 1'}],events:[event(marked,'work')]},
    {title:'Old chat heading',completedItems:[],events:[{at:at(9),kind:'discussion',source:'Codex',text:'title only',evidence:'Old chat heading'}]},
  ];
  const review={date:'2026-11-27',storylines:{goals:[],unknownCount:1},observations:[weak,caption,manual,marked],workActivities:activities};
  const rows=synthesisEvidence(review);
  assert.deepEqual(rows.map(r=>r.id),['note','mark']);
  const synthesize=createDailySynthesis({fetcher:()=>assert.fail('explicit marks do not need inference')});
  const before=await synthesize(review);
  assert.match(before.summary,/Question 1/);
  const extra=row('caption2',5,{detailSource:'window-title',pageTitle:'More tabs'});
  const after=await synthesize({...review,observations:[...review.observations,extra],
    workActivities:[{title:'Another window',completedItems:[],events:[event(extra,'reading')]},...activities]});
  assert.equal(after.observationRevision,before.observationRevision);
  assert.deepEqual(synthesisEvidence({...review,observations:[weak,caption],workActivities:activities.slice(0,1)}),[]);
});

test('modern chat evidence takes the same verified discussion and reply time as the day block',async()=>{
  const {synthesisEvidence}=await import('../../contracts/daily-synthesis.ts');
  const at=m=>'2026-11-27T03:'+m+':00.000Z';
  const observed=(m,summary)=>({id:'a:'+m,at:at(m),source:'Codex',description:summary,origin:'ai-session'});
  const evidence=[observed('02','核对了每台仪器的校准时间。'),observed('06','比较了两次校准的误差。')];
  const review={observations:[],workActivities:[{title:'旧标题',completedItems:[],events:[
    {at:at('01'),kind:'discussion',text:'尚未产生答复',evidence:'背景',source:'Codex'}]}],storylines:{unknownCount:0,
    goals:[{id:'g',title:'核对校准记录',progress:'核对误差。',segments:[{from:at('02'),to:at('06'),evidence}]}]}};
  assert.deepEqual(synthesisEvidence(review).map(r=>[r.at,r.sourceLabel,r.summary]),evidence.map(e=>[e.at,'Codex','核对校准记录 · '+e.description]));
});


test('a material sighting stays visible once alongside a long conversation without adopting its chat heading',async()=>{
  const {synthesisEvidence}=await import('../../contracts/daily-synthesis.ts');
  const at=i=>new Date(Date.UTC(2026,11,2,3,i)).toISOString();
  const title='Estuary Field Notes';
  const observations=Array.from({length:5},(_,i)=>({id:'doc-'+i,at:at(7+i),source:'automatic',appName:'Chrome',
    summary:'屏幕识别到材料。',activityEvidence:{kind:'reading',title}}));
  observations.push({id:'caption',at:at(13),source:'automatic',appName:'Chrome',detailSource:'window-title',
    pageTitle:'Catalog Proof',summary:'窗口标题：Catalog Proof'});
  const doc=observations.slice(0,5).map(r=>({id:'o:'+r.id,at:r.at,source:'Chrome',basis:'observed-material',description:'查看《'+title+'》'}));
  const chat=Array.from({length:16},(_,i)=>({id:'a:'+i,at:at(i*2),source:'Codex',origin:'ai-session',
    basis:i%2?'ai-reply':'ai-question',description:(i%2?'答复摘录':'提问摘录')+'「测量条件 '+i+'」'}));
  const goal=(id,title,evidence)=>({id,title,progress:'',segments:[{from:evidence[0].at,to:evidence.at(-1).at,evidence}]});
  const reading=goal('doc','书目材料',doc);
  const review={date:'2026-12-02',observations,storylines:{unknownCount:0,goals:[
    reading,goal('caption','Catalog Proof',[{id:'o:caption',at:at(13),source:'Chrome',basis:'observed',description:'窗口标题《Catalog Proof》'}]),
    goal('dialogue','一个已经过期的聊天名',chat)]}};
  const rows=synthesisEvidence(review),material=rows.filter(row=>row.sourceLabel==='Chrome');
  assert.equal(rows.length,17);
  assert.equal(material.length,1);
  assert.equal(material[0].id,observations[0].id);
  assert.equal(material[0].at,at(7));
  assert.match(material[0].summary,/屏幕显示材料《Estuary Field Notes》/u);
  assert.doesNotMatch(JSON.stringify(rows),/Catalog Proof|已经过期的聊天名|已读完|页码|完成了/u);
  const inputs=[];
  const digest=await createDailySynthesis({fetcher:async(_url,options)=>{
    const records=JSON.parse(JSON.parse(options.body).messages[1].content);
    inputs.push(...records);
    const sighting=records.find(row=>row.source==='Chrome');
    assert.ok(sighting);
    return Response.json({choices:[{message:{content:JSON.stringify({summary:sighting.observation,sourceNumbers:[sighting.number],suggestion:''})}}]});
  }})(review);
  assert.equal(inputs.length,12);
  assert.equal(inputs.filter(row=>row.source==='Chrome').length,1);
  assert.equal(digest.evidence[0].at,material[0].at);
  const only=await createDailySynthesis({fetcher:()=>assert.fail('title alone needs no inference')})({
    ...review,storylines:{unknownCount:0,goals:[reading]}});
  assert.equal(only.method,'recorded');
  assert.equal(only.total,1);
  assert.match(only.summary,/屏幕显示材料《Estuary Field Notes》/u);
});
