import test from 'node:test';
import assert from 'node:assert/strict';
import { buildActivityStorylines, storylineCandidates } from '../src/activity-storylines.ts';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckpointStore } from '../src/checkpoint-store.ts';
import { createDemoServer } from '../src/service.ts';
import { dayActivityReading } from '../../contracts/day-activity.ts';

const visitTimes=[0,22,43,65,86,108];
const visitStamp=seconds=>new Date(Date.UTC(2026,11,3,1,0,seconds)).toISOString();
const visitRows=(visit=randomUUID())=>visitTimes.map((seconds,i)=>({id:'visit-'+i,at:visitStamp(seconds),
  source:'automatic',appName:'Chrome',taskId:null,screenVisitId:visit,pageTitle:'An unrelated obscured caption',
  summary:'画面显示能量转换正文。',activityEvidence:{kind:'reading',readingSource:'visible-content',
    title:['能量转换原理','输入与输出关系','损耗的表示'][Math.floor(i/2)],
    visibleLines:['第'+(i+1)+'步分别列出系统边界内的能量输入','第'+(i+1)+'步比较输入与有效输出的差额']}}));

test('six facts across 108 seconds use one opaque visit, while legacy heading anchors remain unchanged',()=>{
  const rows=visitRows(),stories=buildActivityStorylines({observations:rows});
  assert.equal(stories.goals.length,1);assert.equal(evidence(stories.goals[0]).length,6);
  assert.equal(storylineCandidates({observations:rows}).length,6);
  assert.ok(storylineCandidates({observations:rows}).every(row=>row.basis==='visible-content'));
  const card=dayActivityReading(stories).goals;
  assert.equal(card.length,1);assert.equal(card[0].records.length,6);assert.deepEqual(card[0].intervals,[]);
  assert.match(card[0].goal.title,/能量转换原理/);
  assert.doesNotMatch(JSON.stringify(stories),new RegExp(rows[0].screenVisitId+'|obscured caption|已完成|读完|seconds'));
  assert.equal(buildActivityStorylines({observations:rows.map(({screenVisitId,...row})=>row)}).goals.length,3);
});

test('visit hints cannot join return visits, unrelated pages, protection gaps, long gaps or manual ownership',()=>{
  const rows=visitRows(),id=rows[0].screenVisitId;
  const visitIds=[id,randomUUID(),randomUUID()];
  const separate=rows.map((row,i)=>({...row,screenVisitId:visitIds[Math.floor(i/2)]}));
  assert.equal(buildActivityStorylines({observations:separate}).goals.length,3);
  const gaps=[{from:visitStamp(44),to:visitStamp(64),reason:'secure-input',seconds:20}];
  assert.equal(buildActivityStorylines({observations:rows,captureGaps:gaps}).goals.length,2);
  assert.equal(buildActivityStorylines({observations:[rows[0],{...rows[1],at:visitStamp(1501)}]}).goals.length,2);
  const manual={revision:'one',manual:true,canUndo:true};
  const edited=[rows[0],{...rows[1],attribution:manual},{...rows[2],taskId:'manual-task',attribution:manual}];
  const proposals=[{title:'Attempted override',evidenceIds:edited.map(row=>'o:'+row.id)}];
  const result=buildActivityStorylines({observations:edited},[{id:'manual-task',title:'人工指定任务'}],proposals);
  assert.equal(result.goals.length,3);assert.equal(result.goals.find(g=>g.taskId).taskId,'manual-task');
  assert.equal(evidence(result.goals.find(g=>g.taskId))[0].id,'o:'+rows[2].id);
  assert.equal(buildActivityStorylines({observations:[rows[0],paper(1,1),paper(2,2,{paper:{id:'2212.00999',view:'pdf',title:'Different paper'}})]},[],proposals).goals.length,3);
});

test('actual store and review paths retain all source and day evidence while the default reading view groups a visit',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-visit-path-'));let hub;
  t.after(async()=>{if(hub){hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));}await rm(dir,{recursive:true,force:true});});
  const file=join(dir,'tasks.json');
  await writeFile(file,JSON.stringify({date:'2026-12-03',timezone:'UTC',tasks:[{id:'owned',title:'人工归属',status:'todo',due_at:null}]}));
  const rows=visitRows().map(({at,...row})=>({...row,id:randomUUID(),capturedAt:at,nextStep:'',progress:null,completedParts:[]}));
  const store=createCheckpointStore(file);for(const row of rows)await store.add(row);
  const captured=await readFile(file+'.checkpoints.json','utf8');
  hub=createDemoServer({dataPath:file,distPath:dir,now:()=>Date.parse(visitStamp(180)),aiSourceFactory:()=>({poll:async()=>[],close(){}})});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  const origin='http://127.0.0.1:'+hub.address().port;
  const get=async path=>{const r=await fetch(origin+'/api/v1/'+path);assert.equal(r.status,200);return r.json();};
  const records=(await get('checkpoints?limit=10')).records;
  assert.equal(records.length,6);assert.ok(records.every(r=>r.screenVisitId===rows[0].screenVisitId));
  const review=await get('focus-review?date=2026-12-03');
  assert.equal(review.observations.length,6);assert.equal(review.storylines.goals.length,1);
  assert.equal(dayActivityReading(review.storylines).goals[0].records.length,6);
  const day=await get('day-assistant?date=2026-12-03'),sources=day.pages.flatMap(p=>p.evidence).filter(e=>e.kind==='screen-observation');
  assert.equal(sources.length,6);for(const row of rows)for(const line of row.activityEvidence.visibleLines)assert.ok(sources.some(e=>e.text.includes(line)));
  assert.doesNotMatch(JSON.stringify(day),new RegExp(rows[0].screenVisitId));
  // A correction changes the projection, never rewrites the observed facts or its opaque hint.
  const edited=await fetch(origin+'/api/v1/activity-attribution',{method:'PATCH',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({target:{kind:'checkpoint',id:rows[1].id},action:'assign',taskId:'owned',revision:null})});
  assert.equal(edited.status,200);
  const corrected=await get('focus-review?date=2026-12-03');
  assert.equal(corrected.storylines.goals.length,2);assert.equal(corrected.storylines.goals.find(g=>g.taskId).taskId,'owned');
  const revision=corrected.observations.find(row=>row.id===rows[1].id).attribution.revision;
  const undone=await fetch(origin+'/api/v1/activity-attribution',{method:'PATCH',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({target:{kind:'checkpoint',id:rows[1].id},action:'undo',revision})});
  assert.equal(undone.status,200);
  const restored=await get('focus-review?date=2026-12-03');
  assert.equal(restored.storylines.goals.length,1);assert.equal(evidence(restored.storylines.goals[0]).length,6);
  assert.equal(await readFile(file+'.checkpoints.json','utf8'),captured);
  assert.equal((await createCheckpointStore(file).read()).records.length,6);
});

const at = minute => new Date(Date.UTC(2026,10,20,3,minute)).toISOString();
const observe = (minute, summary, fields={}) => ({id:'s'+minute,at:at(minute),source:'automatic',summary,...fields});
const paperTitle = 'Spectral Evidence of Lunar Hydration';
const paper = (minute,page,fields={})=>observe(minute,'看完了整篇论文。',{
  appName:'Preview',paper:{id:'2211.00123',view:'pdf',title:paperTitle,position:{page,total:12}},...fields,
});
const ai = (minute,fields={})=>({runId:'r'+minute,appName:'Codex',conversationId:'one-chat',
  title:'网页对话',from:at(minute),to:at(minute+1),state:'finished',...fields});
const generic = minute=>observe(minute,'前台窗口部分可见，尚未核实具体活动。',{appName:'Google Chrome'});
const evidence = goal=>goal.segments.flatMap(s=>s.evidence);

test('unidentified draft layouts stay separate, and a displayed AI reply need not be a lesson',()=>{
  const draft = minute=>observe(minute,'屏幕显示中英两段正文。',{appName:'ChatGPT',
    activityEvidence:{kind:'work',workSource:'visible-draft',title:'中英对照文稿'}});
  const reply=observe(10,'查看 AI 回复 · 交通改道通知。可见回复：草稿。',{appName:'ChatGPT',
    activityEvidence:{kind:'reading',readingSource:'ai-reply',title:'交通改道通知'}});
  const review={observations:[draft(1),draft(5),reply]};
  assert.equal(storylineCandidates(review).length,1);
  const {goals}=buildActivityStorylines(review);
  assert.equal(goals.filter(g=>g.evidenceKind==='screen-text').length,2);
  assert.match(goals.find(g=>!g.evidenceKind).title,/AI 回复.*交通改道通知/);
});

test('paper → discussion → notes, different goal, resume and an unknown point; return only grounded progress',()=>{
  const observations = [paper(1,2),observe(8,'整理第 2 页的光谱波段说明。',{appName:'Notes',activityEvidence:{title:paperTitle,kind:'work'}}),
    observe(10,'校园登记页面提示缺少学生证明。',{appName:'Chrome'}),paper(15,6),generic(18)];
  const aiSessions = [ai(4,{userExcerpt:'解释 '+paperTitle+' 中的光谱波段。',assistantExcerpt:'波段用于区分水合。'})];
  const result=buildActivityStorylines({observations,aiSessions});
  assert.equal(result.unknownCount,1);
  assert.equal(result.goals.length,2);
  const [reading,registration]=result.goals;
  assert.deepEqual(reading.segments.map(s=>s.evidence.map(e=>e.at)),[[1,4,5,8].map(at),[at(15)]]);
  assert.match(evidence(reading).find(e=>e.at===at(8)).description,/整理.*光谱/);
  assert.match(registration.progress,/缺少学生证明/);
  assert.match(reading.progress,/第 6 \/ 12 页/);
  assert.doesNotMatch(JSON.stringify(reading),/看完|读完|已完成|seconds/);
  assert.equal(reading.taskId,undefined);
});

test('verified paper identity survives model sampling, append, and long or protected gaps',()=>{
  const rows=[paper(1,1),paper(22,4),paper(70,5),paper(75,6)];
  const chat=ai(12,{userExcerpt:'核对采集结果是否能显示页码。',assistantExcerpt:'正在核对。'});
  const review={observations:rows,aiSessions:[chat],captureGaps:[{from:at(71),to:at(74),reason:'secure-input',seconds:180}]};
  const candidates=storylineCandidates(review);
  const decisions=[{title:'验证论文页码记录',evidenceIds:candidates.filter(c=>c.at===at(13)||c.at===at(22)).map(c=>c.id)}];
  const first=buildActivityStorylines(review,[],decisions).goals;
  assert.equal(first.length,1); assert.equal(first[0].title,decisions[0].title);
  assert.deepEqual(first[0].segments.map(s=>[s.from,s.to]),[[1,22],[70,70],[75,75]].map(pair=>pair.map(at)));
  const later=buildActivityStorylines({...review,observations:[...rows,paper(77,7)]},[],decisions).goals;
  assert.equal(later[0].id,first[0].id);
  assert.deepEqual(evidence(later[0]).map(e=>e.at),[1,12,13,22,70,75,77].map(at));
});

test('a model cannot override contradictory papers/tasks or a manual decision, even transitively',()=>{
  const manual={revision:'a',manual:true,canUndo:true};
  const review={observations:[
    paper(0,1,{taskId:'qa'}),paper(2,2,{taskId:'read'}),
    paper(4,1,{paper:{id:'2212.00999',title:paperTitle,view:'pdf',position:{page:1,total:20}}}),
    observe(5,'手动取消关联。',{taskId:null,source:'manual',attribution:manual}),
  ],aiSessions:[ai(7,{userExcerpt:'解释 '+paperTitle+'。'})]};
  const candidates=storylineCandidates(review);
  const decisions=[{title:'合并两个任务',evidenceIds:['o:s0','o:s2']},{title:'覆盖手动修正',evidenceIds:['o:s0','o:s5']},
    {title:'合并同名但不同论文',evidenceIds:['o:s0','o:s4']}];
  const {goals}=buildActivityStorylines(review,[{id:'qa',title:'实测论文记录'},{id:'read',title:'研读论文'}],decisions);
  assert.equal(goals.length,candidates.length);
  assert.equal(goals.find(g=>g.taskId==='qa').title,'实测论文记录');
  assert.ok(!goals.find(g=>evidence(g).some(e=>e.id==='o:s5')).taskId);
  assert.ok(!goals.find(g=>evidence(g).some(e=>e.source==='Codex')).taskId);
});

test('model joins administrative steps without copying conversations, exposing credentials, or fabricating success',()=>{
  const marker='ABCD-1234-EFGH', unlabelled='e891298ae891298ae891298ae891298a';
  const review={observations:[generic(9)],aiSessions:[
    ai(1,{userExcerpt:'查学校的兑换邮件。',assistantExcerpt:'找到邮件，兑换码为 '+marker+'；邮件另有 '+unlabelled+'；请在 https://school.example/redeem?token=PRIVATE 打开。'}),
    ai(4,{userExcerpt:'用 student@example.edu 兑换。',assistantExcerpt:'还没有提交兑换。',turnSummary:{title:'核对兑换进度',summary:'兑换已成功。'}}),
  ]};
  const c=storylineCandidates(review);
  assert.equal(c.length,2);
  assert.doesNotMatch(JSON.stringify(c),/ABCD-1234|e891298a|student@example|token=PRIVATE/);
  const decision={title:'核对学校账户兑换进度',evidenceIds:c.map(c=>c.id)};
  const result=buildActivityStorylines(review,[],()=>[decision]);
  assert.equal(result.unknownCount,1); assert.equal(result.goals.length,1);
  assert.equal(result.goals[0].title,decision.title);
  assert.match(result.goals[0].progress,/找到(?:兑换)?邮件.*答复说明尚未提交$/);
  assert.doesNotMatch(JSON.stringify(result),/已成功|请在|student@example|ABCD-1234/);
  assert.equal(buildActivityStorylines(review,[],[{...decision,title:'已完成学校账户兑换'}]).goals.length,2);
});

test('timestamp-only, app-only and protected gaps cannot fabricate activity; active replies never predate their completion',()=>{
  const review={observations:[
    generic(1),{...generic(1)},observe(3,'Google Chrome 位于前台。',{appName:'Google Chrome',pageTitle:'Google Chrome',detailSource:'window-title'}),
  ],aiSessions:[ai(5),ai(6,{conversationTitle:'上学期配置考试环境'}),ai(8,{state:'running',to:at(100),userExcerpt:'是否完成？',assistantExcerpt:'已经提交',
    turnSummary:{title:'已提交',summary:'已经提交。'}}),ai(11,{to:at(90),userExcerpt:'核对结果',assistantExcerpt:'还没有注册。'})]};
  const r=buildActivityStorylines(review);
  assert.equal(r.unknownCount,4);
  const infos=r.goals.flatMap(evidence);
  assert.deepEqual(infos.map(e=>e.at),[8,11,90].map(at));
  assert.doesNotMatch(JSON.stringify(r),/已经提交|已提交/);
  assert.ok(r.goals.every(g=>g.segments.every(s=>s.from===s.to)));
});

test('a conditional instruction or an outdated failure cannot stand in for current submission status',()=>{
  const rows=[ai(1,{userExcerpt:'怎样提交？',assistantExcerpt:'如果没有提交，请点击右上角。'}),
    ai(4,{userExcerpt:'进度如何？',assistantExcerpt:'最初没有提交，但已经成功提交。'})];
  const result=buildActivityStorylines({observations:[],aiSessions:rows});
  assert.ok(result.goals.every(g=>!g.progress.includes('尚未提交')));
});

test('a cited status from a QA example or an unrelated side effect cannot replace the actual result',()=>{
  const turns=[
    ai(1,{userExcerpt:'请测试新版时间轴。',assistantExcerpt:'已经切换新版。验收示例为「查找通知 → 尚未提交」。',
      turnSummary:{title:'验收新版时间轴',summary:'切换到新版并检查了示例。'}}),
    ai(4,{userExcerpt:'创建考试账号。',assistantExcerpt:'已创建考试账号。没有付款。',
      turnSummary:{title:'创建考试账号',summary:'创建了考试账号。'}})
  ];
  const {goals}=buildActivityStorylines({observations:[],aiSessions:turns});
  assert.match(goals[0].progress,/切换到新版/);
  assert.match(goals[1].progress,/创建了考试账号/);
});

test('a last request to operate a window keeps the concrete, corroborated group activity as its heading',()=>{
  const turns=[
    ai(1,{userExcerpt:'如何设置 Atlas 客户端？',assistantExcerpt:'要配置 Atlas 客户端的供应商及接口。',
      turnSummary:{title:'配置 Atlas 客户端接口',summary:'核对供应商的接口。'}}),
    ai(3,{userExcerpt:'请直接操作 Atlas 界面。',assistantExcerpt:'Atlas 页面仍需设置供应商接口。',
      turnSummary:{title:'直接操作 Atlas 界面',summary:'要求打开客户端窗口。'}})
  ];
  const {goals}=buildActivityStorylines({observations:[],aiSessions:turns});
  assert.equal(goals.length,1);
  assert.equal(goals[0].title,'配置 Atlas 客户端接口');
});

test('cold and partly summarized turns keep requested configuration and lookup goals without claiming success',()=>{
  const stages=[
    ai(1,{userExcerpt:'如何配置 Atlas Studio？',assistantExcerpt:'Atlas Studio 客户端需要设置接口地址。'}),
    ai(3,{userExcerpt:'继续帮我配置 Atlas Studio',assistantExcerpt:'要在客户端选择正确的接口类型。'}),
    ai(5,{userExcerpt:'能直接操作 Atlas 界面吗？',assistantExcerpt:'目前未获准操作 Atlas Studio 窗口。',
      turnSummary:{title:'直接操作 Atlas 界面',summary:'客户端授权待确认。'}}),
    ai(9,{userExcerpt:'请查一下报销单的邮件。',assistantExcerpt:'邮件中有报销单。',conversationId:'form'}),
    ai(10,{userExcerpt:'报销单提交了吗？',assistantExcerpt:'还没有提交报销单。',conversationId:'form'})
  ];
  for (const withUiLabel of [false,true]) {
    const turns=stages.map(turn=>withUiLabel ? turn : {...turn,turnSummary:undefined});
    turns.push(ai(7,{userExcerpt:'修改客户端配置文件。',assistantExcerpt:'已更新协议。',conversationId:'setup'}));
    const result=buildActivityStorylines({observations:[],aiSessions:turns},[],rows=>[
      {title:'申请 Atlas 操作权限与创建账号',evidenceIds:rows.filter(r=>['02','04','06'].includes(r.at.slice(14,16))).map(r=>r.id)},
      {title:'核对服务余额与激活状态',evidenceIds:rows.filter(r=>['08','10','11'].includes(r.at.slice(14,16))).map(r=>r.id)}
    ]);
    const config=result.goals.find(g=>evidence(g).some(e=>e.at===at(2)));
    const lookup=result.goals.find(g=>evidence(g).some(e=>e.at===at(10)));
    assert.match(config.title,/配置.*Atlas Studio/);
    assert.match(lookup.title,/查找.*报销单.*核对.*提交/);
    assert.equal(evidence(lookup).length,4);
    assert.ok(!evidence(lookup).some(e=>e.at===at(8)));
    assert.doesNotMatch(config.title+lookup.title,/已完成|已提交|帮我|如何|直接操作/);
  }
});

test('negative and hypothetical instructions about the repeatedly named tool do not become a setup goal',()=>{
  const turns=[ai(1,{userExcerpt:'请不要配置 Mercury',assistantExcerpt:'Mercury 客户端保持原来的接口设置。'}),
    ai(3,{userExcerpt:'假设配置 Mercury 会怎样？',assistantExcerpt:'Mercury 支持更换接口类型。'})];
  const {goals}=buildActivityStorylines({observations:[],aiSessions:turns});
  assert.ok(goals.every(g=>!/^配置/u.test(g.title)));
});

test('reviewing a day cannot leak the outcome of an AI turn that ended after local midnight',()=>{
  const turn = ai(1,{from:'2026-11-20T15:58:00.000Z',to:'2026-11-20T16:00:00.000Z',userExcerpt:'核对学校账户余额。',
    assistantExcerpt:'没有提交充值。',turnSummary:{title:'核对成功回执',summary:'最终答复标记。'}});
  const review={date:'2026-11-20',timezone:'Asia/Shanghai',observations:[],aiSessions:[turn]};
  const result=buildActivityStorylines(review);
  assert.equal(evidence(result.goals[0])[0].at,turn.from);
  assert.doesNotMatch(JSON.stringify([result,storylineCandidates(review)]),/没有提交|成功回执|最终答复标记|尚未提交/);
  const next=buildActivityStorylines({...review,date:'2026-11-21',aiSessions:[{...turn,from:turn.to,to:'2026-11-20T16:02:00.000Z'}]});
  assert.equal(evidence(next.goals[0]).find(e=>e.basis==='ai-reply').at,'2026-11-20T16:02:00.000Z'); assert.match(next.goals[0].progress,/尚未提交/);
});

test('formatting, a fenced value and an adjacent line cannot leak a school voucher in derived records',()=>{
  const token='AB12-CD34';
  for(const text of ['**兑换码：** '+token,'学校兑换码如下：\n\n```text\n'+token+'\n```','兑换码\n- `'+token+'`','兑换码：\n'+token]) {
    const review={observations:[observe(1,text)],aiSessions:[ai(2,{userExcerpt:'核对兑换码',assistantExcerpt:text,turnSummary:{title:'核对学校兑换码',summary:text}})]};
    assert.ok(!JSON.stringify([storylineCandidates(review),buildActivityStorylines(review)]).includes(token));
  }
});

test('generic browser captions with OS or browser decorations remain unknown',()=>{
  for (const pageTitle of ['New Tab - Google Chrome','Untitled - Google Chrome','chrome.exe','ChatGPT － Google Chrome']) {
    const row=observe(1,'Google Chrome 的前台页面标题为「'+pageTitle+'」。',{detailSource:'window-title',appName:'Google Chrome',pageTitle});
    assert.deepEqual(buildActivityStorylines({observations:[row]}),{goals:[],unknownCount:1});
  }
});

test('new product design and actual reading do not inherit QA just because an answer cites its test paper',()=>{
  const tasks=[{id:'qa',title:'实测：精读 '+paperTitle}];
  const review={observations:[paper(1,2,{taskId:'qa'}),paper(3,3,{taskId:'qa'})],aiSessions:[
    ai(0,{conversationId:'test',userExcerpt:'新开一个论文窗口，实测能否显示读到哪一页。',assistantExcerpt:'打开《'+paperTitle+'》验证页码。'}),
    ai(9,{conversationId:'design',userExcerpt:'设计一个长维度活动时间轴，参考开源项目。',assistantExcerpt:'例如 '+paperTitle+' 是一个材料。'}),
    ai(12,{conversationId:'study',userExcerpt:'解释 '+paperTitle+' 第 2 页。',assistantExcerpt:'这里给出了采样方法。'}),
  ]};
  const inputs=storylineCandidates(review,tasks);
  const design=inputs.find(c=>c.at===at(10)), qa=inputs.find(c=>c.at===at(1)&&c.source==='Codex');
  const model=[{title:'重新设计时间轴',evidenceIds:[design.id,'o:s1']},{title:'重新设计时间轴',evidenceIds:[qa.id,'o:s3']}];
  const r=buildActivityStorylines(review,tasks,model);
  assert.equal(r.goals.length,3);
  const g=r.goals.find(g=>g.taskId==='qa');assert.equal(g.title,tasks[0].title);
  assert.deepEqual(evidence(g).map(e=>e.at),[0,1,1,3].map(at));
  assert.ok(r.goals.filter(x=>x!==g).every(x=>!x.taskId));
});

test('a task about studying for an exam containing “test” still accepts an academic discussion',()=>{
  const tasks=[{id:'study',title:'Study for the Marine Ecology Test'}];
  const r=buildActivityStorylines({observations:[paper(1,2,{taskId:'study'})],aiSessions:[ai(2,{
    userExcerpt:'Explain the hypothesis in '+paperTitle+'.',assistantExcerpt:'It concerns water absorption patterns.'})]},tasks);
  assert.equal(r.goals.length,1); assert.equal(r.goals[0].taskId,'study');
  assert.equal(evidence(r.goals[0]).length,3);
});

test('a negative answer in English takes precedence over a mistranslated turn summary',()=>{
  const review={observations:[],aiSessions:[ai(4,{userExcerpt:'Can you redeem this voucher?',
    assistantExcerpt:'I found the message but have not submitted it yet.',
    turnSummary:{title:'核对到账',summary:'充值成功。'}})]};
  assert.equal(buildActivityStorylines(review).goals[0].progress,'答复说明尚未提交');
});

test('the collapsed overview shows sourced earlier stages and latest status, without copying user instructions',()=>{
  const turns=[
    ai(1,{userExcerpt:'请替我彻底排查学校考试服务余额不足是怎么回事？',assistantExcerpt:'服务返回余额不足。',
      turnSummary:{title:'排查服务余额不足',summary:'服务端返回余额不足。'}}),
    ai(4,{userExcerpt:'帮忙找一下学校发来的邮件。',assistantExcerpt:'找到了学校发来的兑换邮件。',turnSummary:{title:'查找学校兑换邮件',summary:'找到学校的兑换邮件。'}}),
    ai(7,{userExcerpt:'现在登录并且马上帮我把兑换码提交。',assistantExcerpt:'还没有提交。',turnSummary:{title:'核对是否提交',summary:'此前尚未提交兑换。'}})
  ];
  const review={observations:[],aiSessions:turns};
  const result=buildActivityStorylines(review,[],rows=>[{title:'核对学校兑换进展',evidenceIds:rows.map(r=>r.id)}]);
  assert.match(result.goals[0].progress,/排查服务余额不足 → 答复称已找到(?:兑换)?邮件 → 答复说明尚未提交/);
  assert.doesNotMatch(result.goals[0].progress,/请替我|帮忙|马上帮我/);
});

test('first and last displayed pages survive a later non-page action including returning to an earlier page',()=>{
  const review={observations:[paper(1,4),paper(2,6),paper(3,2),observe(6,'补记实验限制。',{appName:'Notes',activityEvidence:{kind:'work',title:paperTitle}})]};
  const r=buildActivityStorylines(review);
  assert.equal(r.goals.length,1);assert.match(r.goals[0].progress,/显示第 4 \/ 12 页.*最近显示第 2 \/ 12 页.*补记实验限制/);
  assert.doesNotMatch(r.goals[0].progress,/读完|已完成/);
});

test('cold conversations keep the grounded voucher topic and show the email lookup under a broad source heading',()=>{
  const heading='配置数据结构考试环境';
  const turns=[
    ai(1,{userExcerpt:'学校服务为什么失败？',assistantExcerpt:'原因是账户余额不足。处理该问题要先查学校的兑换码。'}),
    ai(7,{userExcerpt:'帮我找学校发的兑换码邮件。',assistantExcerpt:'找到了：**上学期学校教务团队就秋季活动向各位同学及助教发出的账户额度领取说明**邮件，内有兑换码。'}),
    ai(9,{userExcerpt:'兑换码已经用了吗？',assistantExcerpt:'没有提交兑换。'}),
    ai(11,{userExcerpt:'帮我提交兑换码。',assistantExcerpt:'还没有提交。'})
  ].map(t=>({...t,conversationTitle:heading}));
  const review={observations:[],aiSessions:turns};
  const {goals}=buildActivityStorylines(review,[],rows=>[{title:heading,evidenceIds:rows.map(r=>r.id)}]);
  assert.equal(goals.length,1);
  assert.match(goals[0].title,/兑换码/);assert.doesNotMatch(goals[0].title,/数据结构考试/);
  assert.match(goals[0].progress,/余额不足.*找到兑换邮件.*尚未提交$/);
  assert.ok(evidence(goals[0]).every(point=>point.origin==='ai-session'));
  assert.match(evidence(goals[0]).find(e=>e.at===at(8)).description,/答复称已找到兑换邮件/);
});

test('an unsuccessful or conditional lookup cannot imply that the requested item was found',()=>{
  for (const answer of ['没有找到兑换邮件。','如果找到了兑换邮件，点击其中的链接。','找到兑换邮件后再提交。','找到兑换邮件后，请打开。','找到了兑换邮件的话再提交。','找到兑换邮件吗？','找到了兑换邮件？实际上尚未找到。','找到了通知，但找不到兑换邮件。']) {
    const review={observations:[],aiSessions:[ai(1,{userExcerpt:'帮我查找兑换邮件。',assistantExcerpt:answer,conversationTitle:'学校服务'})]};
    assert.doesNotMatch(buildActivityStorylines(review).goals[0].progress,/答复称已找到/);
  }
});

const visibleText = (minute, heading, excerpt, fields={}) => observe(minute,'查看学习内容 · ' + heading + '。可见文字：' + excerpt,{
  appName:'Google Chrome',activityEvidence:{kind:'reading',readingSource:'visible-topic',title:heading},...fields,
});

test('a later sighting of a paper title never inherits the earlier PDF purpose, owner or last page',()=>{
  const tasks=[{id:'qa',title:'实测：精读 '+paperTitle}];
  const rows=[paper(1,2,{taskId:'qa'}),paper(4,3,{taskId:'qa'}),visibleText(206,paperTitle,paperTitle),
    visibleText(207,'General:','Coastal ferry departures are listed below'),visibleText(214,paperTitle,paperTitle)];
  for (const model of [[],[{title:'实测论文翻页',evidenceIds:['o:s4','o:s206']},{title:'精读论文',evidenceIds:['o:s206','o:s214']}]]){
    const r=buildActivityStorylines({observations:rows},tasks,model);
    const verified=r.goals.find(g=>g.taskId==='qa');
    assert.deepEqual(evidence(verified).map(e=>e.at),[at(1),at(4)]);
    assert.equal(verified.evidenceKind,undefined);
    assert.ok(evidence(verified).every(point=>!point.origin));
    const sightings=r.goals.find(g=>evidence(g).some(e=>e.at===at(206)));
    assert.deepEqual(evidence(sightings).map(e=>e.at),[at(206),at(214)]);
    assert.match(sightings.title,/画面文字/);
    assert.equal(sightings.evidenceKind,'screen-text');
    assert.ok(!sightings.taskId);assert.doesNotMatch(JSON.stringify(sightings),/实测|精读|第 [23] \/ 12 页/);
  }
});

test('nondescript headings yield to the actual screen text; unrelated pages retain separate topics',()=>{
  const observations=[visibleText(1,'General:','Vietnamese visa is a'),
    visibleText(3,'General:','Harbour ferry timetables'),visibleText(5,'Overview','Overview'),
    visibleText(8,'General Relativity','Equivalence of inertial and gravitational mass')];
  const {goals,unknownCount}=buildActivityStorylines({observations});
  assert.equal(unknownCount,1);assert.equal(goals.length,3);
  assert.match(goals[0].title,/Vietnamese visa/);assert.match(evidence(goals[0])[0].description,/Vietnamese visa/);
  assert.doesNotMatch(JSON.stringify(goals[0]),/学习|看完|General:|is a/);
  assert.match(goals[1].title,/Harbour ferry timetables/);
  assert.match(goals[2].title,/General Relativity/);
});

test('incidental screen text stays in details when a model groups it with an investigation, including a distant repeat',()=>{
  const rows=[visibleText(0,'Local Statistics','Parameter estimation is based on sampling.'),
    visibleText(1,'Local Statistics','Parameter estimation is based on sampling.'),
    visibleText(3,'FocusDesk','A product proposal about FocusDesk.'),
    visibleText(360,'FocusDesk','A product proposal about FocusDesk.')];
  const turns=[ai(2,{userExcerpt:'核对 FocusDesk 依赖包的下载校验。',assistantExcerpt:'已核对依赖的校验和。',
    turnSummary:{title:'核对依赖包校验和',summary:'检查了 SHA-256。'}})];
  const review={observations:rows,aiSessions:turns};
  const [candidate]=storylineCandidates(review);
  for(const model of [([{id}])=>[{title:'核对依赖包校验和',evidenceIds:[id,'o:s0','o:s3']}],
    candidates=>{assert.deepEqual(candidates,[candidate]);return [];}]) {
    const {goals}=buildActivityStorylines(review,[],model);
    const investigation=goals.find(g=>g.title==='核对依赖包校验和');
    assert.equal(evidence(investigation).length,2);
    assert.equal(evidence(investigation).find(e=>e.basis==='ai-reply').id,candidate.id);
    assert.deepEqual(goals.filter(g=>g.evidenceKind==='screen-text').map(g=>evidence(g).length),[2,2]);
  }
});

test('a semantic decision cannot attach an earlier unrelated incident to a corroborated follow-up, even when its answer mentions the topic',()=>{
  const review={observations:[],aiSessions:[
    ai(0,{userExcerpt:'为什么窗口截图不能记录？',assistantExcerpt:'已修正浮窗选择。Gemini 等应用都可能受到影响。',
      turnSummary:{title:'排查窗口截图失效',summary:'修正了前台浮窗选择。'}}),
    ai(6,{userExcerpt:'刚才 Gemini 还剩多少额度？',assistantExcerpt:'Gemini 的截图没有记录额度。',
      turnSummary:{title:'查找 Gemini 剩余额度',summary:'记录没有保留当时剩余额度。'}}),
    ai(8,{userExcerpt:'Gemini 的日志有写额度吗？',assistantExcerpt:'日志没有写剩余次数。',
      turnSummary:{title:'核对 Gemini 剩余额度',summary:'核对日志后未查到额度数字。'}}),
  ]};
  const proposed=rows=>[{title:'排查窗口截图失效',evidenceIds:rows.map(r=>r.id)}];
  const {goals}=buildActivityStorylines(review,[],proposed);
  assert.equal(goals.length,2);
  const quota=goals.find(g=>/额度/u.test(g.title));
  assert.deepEqual(evidence(quota).map(e=>e.at),[6,7,8,9].map(at));
  assert.equal(evidence(goals.find(g=>g!==quota)).length,2);
});

test('different materials and apps with the same verified task form one goal offline while protected gaps and brief outcomes survive',()=>{
  const task={id:'shore',title:'整理海岸调研结果'};
  const item=(minute,appName,title,summary)=>observe(minute,summary,{appName,taskId:task.id,activityEvidence:{kind:'work',title}});
  const review={observations:[
    item(1,'Chrome','海岸测站导出','核对了测站 A 的观测次数。'),
    item(5,'Numbers','分析表格','对两个测站按日期作了比较。'),
    item(17,'Notes','调研笔记','保存了两个测站的比较结论。'),
  ],captureGaps:[{from:at(9),to:at(12),seconds:180,reason:'secure-input'}]};
  const {goals}=buildActivityStorylines(review,[task]);
  assert.equal(goals.length,1);
  const [goal]=goals;
  assert.equal(goal.title,task.title);
  assert.equal(goal.taskId,task.id);
  assert.match(goal.progress,/两个测站的比较结论/);
  assert.deepEqual(goal.segments.map(s=>[s.from,s.to]),[[at(1),at(5)],[at(17),at(17)]]);
  assert.deepEqual(evidence(goal).map(e=>e.source),['Chrome','Numbers','Notes']);
});

test('a mixed-language comparison can extend its recurring subject using independent names from the original requests',()=>{
  const review={observations:[],aiSessions:[
    ai(0,{userExcerpt:'Bay Hotel 这家酒店交通怎样？',assistantExcerpt:'酒店交通便利。',turnSummary:{title:'Bay Hotel 交通',summary:'核对了到机场的交通。'}}),
    ai(2,{userExcerpt:'Bay Hotel 这家酒店圣诞节价格怎样？',assistantExcerpt:'有双人房。',turnSummary:{title:'Bay Hotel 圣诞价格',summary:'比较双人房价格。'}}),
    ai(4,{userExcerpt:'附近还有哪些同价酒店？',assistantExcerpt:'可以比较市中心选项。',turnSummary:{title:'比较市中心住宿',summary:'比较了附近酒店。'}}),
  ]};
  const {goals}=buildActivityStorylines(review,[],rows=>[{title:'比较圣诞酒店与交通',evidenceIds:rows.map(r=>r.id)}]);
  assert.equal(goals.length,1);assert.equal(evidence(goals[0]).length,6);
});

test('a repeated OS filename from title-only fallback cannot turn into several minutes of verified reading',()=>{
  const rows=[1,7].map(minute=>observe(minute,'打开了文档。',{appName:'Preview',pageTitle:'Shore Map.pdf',detailSource:'window-title'}));
  const review={observations:rows,aiSessions:[ai(4,{userExcerpt:'请解释 Shore Map.pdf 的引用格式。',
    turnSummary:{title:'说明引用格式',summary:'确认了格式。'},assistantExcerpt:'格式已核对。'})]};
  const [candidate]=storylineCandidates(review);
  const {goals}=buildActivityStorylines(review,[],[{title:'阅读 Shore Map.pdf',evidenceIds:[candidate.id,'o:s1','o:s7']}]);
  const captions=goals.find(g=>g.evidenceKind==='screen-text');
  assert.deepEqual(evidence(captions).map(e=>e.at),[at(1),at(7)]);
  assert.match(captions.title,/窗口标题.*Shore Map/);
  assert.equal(goals.length,2);
});

test('the day block names the latest subtopic while its evidence retains the detailed assistant recommendation', () => {
  const advice = '建议先比较不同路线的总价，再根据每站的停留时间挑选车票。'.repeat(4);
  const review = {observations:[],aiSessions:[
    ai(2,{taskId:'trip',userExcerpt:'比较去海边的两种火车路线',assistantExcerpt:'已经列出两种车次。',turnSummary:{title:'海边火车路线',summary:'列出了两种火车路线。'}}),
    ai(7,{taskId:'trip',userExcerpt:'再看看周末的票价和时间',assistantExcerpt:advice,turnSummary:{title:'周末车票的价格与时间',summary:advice}}),
  ]};
  const goal=buildActivityStorylines(review,[{id:'trip',title:'规划周末火车出行'}]).goals[0];
  assert.match(goal.progress,/周末车票的价格与时间/);
  assert.doesNotMatch(goal.progress,/建议先比较/);
  assert.ok(evidence(goal).some(row=>row.description.includes('建议先比较')));
});

test('a lone answer without a generated summary retains short sourced readable evidence and never claims user completion',()=>{
  const r=buildActivityStorylines({observations:[],aiSessions:[ai(1,{conversationTitle:'',userExcerpt:'请核对合成参考文献卷号。',assistantExcerpt:'合成示例的卷号为十四。'})]});
  assert.equal(r.goals.length,1);
  const [request,row]=evidence(r.goals[0]);
  assert.equal(request.basis,'ai-question');
  assert.match(request.description,/提问摘录.*核对合成参考文献卷号/);
  assert.equal(row.basis,'ai-reply');assert.equal(row.source,'Codex');
  assert.match(row.description,/答复摘录.*卷号为十四/);
  assert.ok(row.description.length<=240);assert.doesNotMatch(row.description,/用户已完成|已提交/);
  assert.notEqual(r.goals[0].title,'对话内容待归纳');
});

test('new fallback evidence retains existing redaction and hides an overnight answer from the earlier day',()=>{
  const sensitive='请核对联系邮箱 private@example.com 与 https://secret.example.test/private 以及 sk-abcdefghijklmnop 的文献。';
  const r=buildActivityStorylines({observations:[],aiSessions:[ai(1,{userExcerpt:sensitive,assistantExcerpt:'卷号十四。'})]});
  assert.doesNotMatch(JSON.stringify(r),/private@example|secret\.example|sk-abcdefghijkl/);
  const overnight={...ai(1,{userExcerpt:'请核对合成资料。',assistantExcerpt:'第二天才完成的 PRIVATE_FUTURE_RESULT。'}),to:'2026-11-21T03:00:00Z'};
  const old=buildActivityStorylines({date:'2026-11-20',timezone:'UTC',observations:[],aiSessions:[overnight]});
  assert.doesNotMatch(JSON.stringify(old),/PRIVATE_FUTURE_RESULT/);
  assert.equal(evidence(old.goals[0])[0].basis,'ai-question');
});

test('an old chat title cannot become the subject of unrelated cold turns or an unfinished question',()=>{
  const old='去年整理的展馆路线';
  const turns=[ai(1,{userExcerpt:'帮我比较两种望远镜的光圈。',assistantExcerpt:'两款的入光量不同。'}),
    ai(9,{userExcerpt:'上传一下到虚构档案库，说明里面的附件。',state:'running'}),
    ai(18,{userExcerpt:'现在是不是没在同步啊？',state:'running'}),
    ai(26,{userExcerpt:'现在的菜单太拥挤了，帮我重新设计一遍，还有这个图标不好认。',state:'running'}),
  ].map(t=>({...t,conversationTitle:old}));
  const {goals}=buildActivityStorylines({observations:[],aiSessions:turns});
  assert.deepEqual(goals.map(g=>g.title),['比较两种望远镜的光圈','上传到虚构档案库','核对同步状态','重新设计菜单与图标']);
  assert.ok(storylineCandidates({observations:[],aiSessions:turns}).every(c=>!c.context.includes(old)));
  assert.equal(evidence(goals[1])[0].basis,'ai-question');
  assert.doesNotMatch(goals[1].progress,/已经上传|上传成功/);
});

test('a long request edited in a second chat stays one topic, with both sources and their answers intact',()=>{
  const first='请比较自然史馆的照明布置，列出三个展厅内各处灯光的照度、角度及投射距离，并标注每张陈列照片能支持的具体判断。';
  const last='整理成清晰的对照表，分别注明记录位置、测量方法、光源类型，以及对纸本展品可能产生什么影响，最后列出仍需现场核实的事项。';
  const make=(id,question,seconds)=>({...ai(1,{conversationId:id,userExcerpt:question,assistantExcerpt:'收到展厅记录。'}),runId:id,
    from:new Date(Date.parse(at(1))+seconds*1000).toISOString(),to:new Date(Date.parse(at(2))+seconds*1000).toISOString()});
  const rows=[make('first',first+'备注。'+last,0),make('edited',first+'附注。'+last,12),
    make('changed',first+'另一件事是给学校食堂拟定一整周的过敏原菜单，涵盖采购、厨房动线、标签和家长沟通。'+last,18),
    make('later',first+'备注。'+last,450)];
  const {goals}=buildActivityStorylines({observations:[],aiSessions:rows});
  assert.equal(goals.length,3);
  const fork=goals.find(g=>evidence(g).some(e=>e.sourceRunId==='first'));
  assert.deepEqual([...new Set(evidence(fork).map(e=>e.sourceRunId))].sort(),['edited','first']);
  assert.equal(evidence(fork).length,4);
});

test('a question-only summary may name the current request, while a generic continuation cannot inherit the old chat title',()=>{
  const rows=[ai(1,{conversationTitle:'三年前的天文台',state:'running',userExcerpt:'如何对账？',turnSummary:{title:'核对虚构社团账目',summary:''}}),
    ai(15,{conversationTitle:'三年前的天文台',state:'running',userExcerpt:'继续',runId:'other',conversationId:'other'})];
  const {goals}=buildActivityStorylines({observations:[],aiSessions:rows});
  assert.equal(goals[0].title,'核对虚构社团账目');
  assert.ok(goals.every(g=>!g.title.includes('天文台')));
});

test('visible sections can receive one visit label without changing source facts, position or measured time',()=>{
  const observations=visitRows(),review={observations};
  const original=JSON.stringify(review),candidates=storylineCandidates(review);
  const decisions=[{title:'查看能量转换原理',evidenceIds:candidates.map(row=>row.id)}];
  const result=buildActivityStorylines(review,[],decisions);
  assert.equal(result.goals.length,1);assert.equal(result.goals[0].title,decisions[0].title);
  assert.deepEqual(evidence(result.goals[0]),evidence(buildActivityStorylines(review).goals[0]));
  assert.deepEqual(dayActivityReading(result).goals[0].intervals,[]);
  assert.equal(JSON.stringify(review),original);
  const single={observations:[observations[0]]};
  assert.equal(buildActivityStorylines(single,[],[{...decisions[0],evidenceIds:['o:'+observations[0].id]}]).goals[0].title,decisions[0].title);
  for(const title of ['编写能量转换原理','查看能量转换火星基地','能量转换已完成']) {
    assert.notEqual(buildActivityStorylines(review,[],[{title,evidenceIds:decisions[0].evidenceIds}]).goals[0].title,title);
  }
});

test('a grounded visit joins a stable material and current request while retaining separate source visits',()=>{
  const title='Optical Fibres',v1=randomUUID(),v2=randomUUID();
  const screen=(minute,visit,heading)=>observe(minute,'可见纤维材料正文。',{appName:'Browser',screenVisitId:visit,
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:heading,
      visibleLines:['Optical Fibres compares attenuation across wavelengths','The Optical Fibres diagram marks the return signal']}});
  const observations=[screen(1,v1,'Attenuation diagram'),screen(2,v1,'Signal return'),
    observe(4,'查看 Optical Fibres 的材料。',{appName:'Reader',readingDocument:title}),screen(8,v2,'Receiver diagram')];
  const aiSessions=[ai(5,{conversationTitle:'旧的购车讨论',userExcerpt:'解释 Optical Fibres 的衰减。',assistantExcerpt:'图中表示可见波段。'})];
  const review={observations,aiSessions},candidates=storylineCandidates(review);
  const offline=buildActivityStorylines(review);
  assert.equal(offline.goals.length,1);
  assert.equal(evidence(offline.goals[0]).length,6);
  const result=buildActivityStorylines(review,[],[{title:'查看 Optical Fibres',evidenceIds:candidates.map(row=>row.id)}]);
  assert.equal(result.goals.length,1);assert.equal(evidence(result.goals[0]).length,6);
  assert.deepEqual(result.goals[0].segments.map(segment=>segment.evidence.map(row=>row.at)),[[at(1),at(2)],[at(4),at(5),at(6)],[at(8)]]);
  assert.doesNotMatch(result.goals[0].title,/购车/);assert.equal(result.goals[0].taskId,undefined);
  assert.ok(evidence(result.goals[0]).every(row=>!row.material || row.material.title===title));
  const unrelated={...observations[3],activityEvidence:{...observations[3].activityEvidence,title:'Optical telescope',visibleLines:['Optical telescope mirrors collect distant starlight','The Optical telescope diagram compares mirror positions']}};
  const changed={...review,observations:[...observations.slice(0,3),unrelated]};
  const rejected=buildActivityStorylines(changed,[],[{title:'查看 Optical Fibres',evidenceIds:storylineCandidates(changed).map(row=>row.id)}]);
  assert.equal(rejected.goals.length,2);
  assert.equal(evidence(rejected.goals.find(goal=>evidence(goal).some(row=>row.id==='o:'+unrelated.id))).length,1);
});

test('offline document links require a unique name in the visible body and a nearby current request',()=>{
  const title='Estuary Oxygen Cycling';
  const visit={...observe(5,'查看采样说明。',{appName:'Browser'}),screenVisitId:randomUUID(),
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:'Depth profile',
      visibleLines:['Estuary Oxygen Cycling compared two depths','Sampling occurred before high tide']}};
  const doc={...paper(1,3),paper:{...paper(1,3).paper,title}};
  const request=minute=>ai(minute,{userExcerpt:'请解释 Estuary Oxygen Cycling 的取样时间。',assistantExcerpt:'采样在高潮之前。'});
  const membership=(observations,aiSessions)=>evidence(buildActivityStorylines({observations,aiSessions}).goals.find(g=>evidence(g).some(e=>e.id==='o:'+visit.id))).length;
  assert.equal(membership([doc,visit],[]),1);
  assert.equal(membership([doc,visit],[request(65)]),1);
  assert.equal(membership([doc,{...visit,activityEvidence:{...visit.activityEvidence,title,visibleLines:['另一份材料的正文','两次采样之间的间隔']}}],[request(4)]),1);
  const other={...doc,id:'another-paper',paper:{...doc.paper,id:'2301.04568'}};
  assert.equal(membership([doc,other,visit],[request(4)]),1);
  const manual={...visit,taskId:'my-task',attribution:{manual:true,revision:'v',canUndo:true}};
  assert.equal(membership([doc,manual],[request(4)]),1);
});

test('an assistant-only mention and a stale heading cannot attach a visit to a different current request',()=>{
  const observations=visitRows().slice(0,1);
  for(const userExcerpt of ['请推荐周末的室内音乐会。','举例讨论如何设计能量转换阅读器。']) {
    const review={observations,aiSessions:[{...ai(1,{userExcerpt,assistantExcerpt:'能量转换原理只是举例。',conversationTitle:'能量转换原理'}),from:visitStamp(120),to:visitStamp(125)}]};
    const result=buildActivityStorylines(review,[],[{title:'查看能量转换原理',evidenceIds:storylineCandidates(review).map(row=>row.id)}]);
    assert.equal(result.goals.length,2);
  }
});


test('the normal review infers a visit title in the background and the day assistant retains every original line',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-thread-http-')),file=join(dir,'tasks.json');
  const date='2026-12-03',rows=visitRows().map(({at,...row})=>({...row,id:randomUUID(),capturedAt:at,nextStep:'',progress:null}));
  await writeFile(file,JSON.stringify({date,timezone:'UTC',tasks:[]}));
  const journal=JSON.stringify({version:1,records:rows});await writeFile(file+'.checkpoints.json',journal);
  const actualFetch=fetch,requestReady=Promise.withResolvers(),answer=Promise.withResolvers();
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(new URL(url).pathname!=='/v1/chat/completions')return actualFetch(url,options);
    requestReady.resolve(JSON.parse(options.body));return answer.promise;
  });
  const hub=createDemoServer({dataPath:file,distPath:dir,now:()=>Date.parse(visitStamp(180)),aiSourceFactory:()=>({poll:async()=>[],close(){}})});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  const get=async path=>{const response=await actualFetch('http://127.0.0.1:'+hub.address().port+'/api/v1/'+path);assert.equal(response.status,200);return response.json();};
  const before=await get('focus-review?date='+date),request=await requestReady.promise;
  assert.equal(before.storylines.goals.length,1);assert.equal(before.storylines.goals[0].title,'能量转换原理');
  const input=JSON.parse(request.messages[1].content);assert.equal(input.length,6);
  assert.ok(input.every(row=>row.kind==='visible-content'));
  answer.resolve(Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({groups:[{title:'查看能量转换原理',members:input.map(row=>row.id)}]})}}]}));
  const after=await get('focus-review?date='+date);
  assert.equal(after.storylines.goals[0].title,'查看能量转换原理');
  assert.deepEqual(evidence(after.storylines.goals[0]),evidence(before.storylines.goals[0]));
  const day=await get('day-assistant?date='+date),sources=day.pages.flatMap(page=>page.evidence).filter(row=>row.kind==='screen-observation');
  assert.equal(sources.length,6);assert.equal(new Set(sources.map(row=>row.topicId)).size,1);
  assert.equal(day.topics.find(topic=>topic.id===sources[0].topicId).title,'查看能量转换原理');
  for(const row of rows)for(const line of row.activityEvidence.visibleLines)assert.ok(sources.some(source=>source.text.includes(line)));
  assert.equal(await readFile(file+'.checkpoints.json','utf8'),journal);
});

test('visible content retains a trusted paper identity and rejects contradictory same-title papers',()=>{
  const observations=visitRows().slice(0,2).map((row,i)=>({...row,paper:{id:['2211.00123','2211.00456'][i],view:'pdf',title:'同名材料'}}));
  const review={observations},candidates=storylineCandidates(review);
  assert.notEqual(candidates[0].anchor,candidates[1].anchor);
  const result=buildActivityStorylines(review,[],[{title:'查看能量转换原理',evidenceIds:candidates.map(row=>row.id)}]);
  assert.equal(result.goals.length,2);assert.ok(result.goals.every(goal=>evidence(goal).length===1));
});

test('a page number observed beside verified prose survives the thread and daily reading views',()=>{
  const detail={kind:'reading',readingSource:'visible-content',title:'Absorption bands',
    visibleLines:['Infrared bands vary with the phase angle.','The second band changes across latitudes.']};
  const observations=[paper(1,2,{activityEvidence:detail}),paper(3,7,{activityEvidence:detail})];
  const result=buildActivityStorylines({observations});
  assert.equal(result.goals.length,1);
  assert.match(result.goals[0].progress,/第 7 \/ 12 页/);
  const records=dayActivityReading(result).goals[0].records;
  for(const [i,page] of [2,7].entries()) {
    assert.ok(JSON.stringify(records[i]).includes('第 '+page+' / 12 页'));
    for(const line of detail.visibleLines) assert.ok(JSON.stringify(records[i]).includes(line));
  }
  for(const position of [undefined,{page:24,total:12}]) {
    const item={...observations[0],paper:{...observations[0].paper,position}};
    assert.doesNotMatch(JSON.stringify(buildActivityStorylines({observations:[item]})),/第\s*\d+\s*\//);
  }
});

test('a valid semantic name cannot extend an explicit manual task assignment onto unassigned visible facts',()=>{
  const observations=visitRows().slice(0,2);
  observations[1]={...observations[1],taskId:'owned',attribution:{manual:true,revision:'manual',canUndo:true}};
  const review={observations},result=buildActivityStorylines(review,[{id:'owned',title:'人工指定任务'}],
    [{title:'查看能量转换原理',evidenceIds:storylineCandidates(review).map(row=>row.id)}]);
  assert.equal(result.goals.length,2);
  assert.equal(result.goals.find(goal=>evidence(goal).some(row=>row.id==='o:'+observations[0].id)).taskId,undefined);
  assert.equal(result.goals.find(goal=>evidence(goal).some(row=>row.id==='o:'+observations[1].id)).taskId,'owned');
});

test('independent unnamed visits need matching body objects beyond their shared section heading',()=>{
  const observations=visitRows().slice(0,2).map((row,i)=>({...row,screenVisitId:randomUUID(),activityEvidence:{
    kind:'reading',readingSource:'visible-content',title:'研究方法',visibleLines:i ?
      ['焊接接头通过剪切载荷记录疲劳裂纹的研究方法','焊接接头的公开示例说明与本页可见信息'] :
      ['海藻叶片利用叶绿素吸收光照的研究方法','海藻叶片的公开示例说明与本页可见信息'],
  }}));
  const review={observations};
  assert.equal(buildActivityStorylines(review,[],[{title:'查看研究方法',evidenceIds:storylineCandidates(review).map(row=>row.id)}]).goals.length,2);
  const same=visitRows().slice(0,2).map(row=>({...row,screenVisitId:randomUUID()})),sameReview={observations:same};
  const linked=buildActivityStorylines(sameReview,[],[{title:'查看能量转换原理',evidenceIds:storylineCandidates(sameReview).map(row=>row.id)}]);
  assert.equal(linked.goals.length,1);assert.equal(linked.goals[0].segments.length,2);
});

const sharedVisit=(subject='河口溶氧剖面')=>{
  const visit=randomUUID();
  const content=[
    [subject+'用于比较近岸和外海的浓度。','现场记录将'+subject+'与潮汐阶段逐一对照。'],
    ['这张图中的'+subject+'包含深层样本。','仪器沿'+subject+'的中段设置观测点。'],
    ['分析'+subject+'可以核对垂直方向的变化。','本次'+subject+'的测量采用成对参照。'],
  ];
  return content.map((visibleLines,i)=>observe(i+1,'画面显示两条正文。',{appName:'Viewer',screenVisitId:visit,
    activityEvidence:{kind:'reading',readingSource:'visible-content',title:['入水断面','采集配置','参数校核'][i],visibleLines}}));
};

test('a unique concrete object repeated in different visit sections supplies a source-backed label without separators or a model',()=>{
  const observations=sharedVisit(),review={observations},before=JSON.stringify(review);
  const result=buildActivityStorylines(review);
  assert.equal(result.goals.length,1);assert.match(result.goals[0].title,/河口溶氧剖面/);
  assert.equal(evidence(result.goals[0]).length,3);assert.equal(JSON.stringify(review),before);
});

test('valid visit membership survives unsupported model title modifiers and requires each current request to name the source object',()=>{
  const observations=sharedVisit(),sessions=[ai(5,{userExcerpt:'解释河口溶氧剖面的采样误差。',assistantExcerpt:'采样误差需要结合观测点核对。'})];
  const review={observations,aiSessions:sessions},decision={title:'核对河口溶氧剖面的公开说明与解释',evidenceIds:storylineCandidates(review).map(row=>row.id)};
  const result=buildActivityStorylines(review,[],[decision]);
  assert.equal(result.goals.length,1);assert.match(result.goals[0].title,/河口溶氧剖面/);
  assert.doesNotMatch(result.goals[0].title,/公开说明|解释/);assert.equal(evidence(result.goals[0]).length,5);
  for(const [minute,userExcerpt] of [[5,'举例说明河口溶氧剖面阅读器怎么设计。'],[5,'不要解释河口溶氧剖面，帮我安排借书。'],[50,'解释河口溶氧剖面的采样误差。'],[5,'继续，刚才那个怎么办？']]) {
    const changed={observations,aiSessions:[ai(minute,{userExcerpt,assistantExcerpt:'河口溶氧剖面只是之前的参考。',conversationTitle:'河口溶氧剖面'})]};
    for(const title of [decision.title,'讨论河口溶氧剖面']) {
      const actual=buildActivityStorylines(changed,[],[{...decision,title,evidenceIds:storylineCandidates(changed).map(row=>row.id)}]);
      assert.equal(actual.goals.length,2,userExcerpt+' '+minute+' '+title);
    }
  }
});

test('generic prose, multiple repeated objects and mixed source topics cannot manufacture a unique visit object',()=>{
  const original=sharedVisit();
  for(const lines of [
    ['本页可见信息是公开示例说明。','实验方法与结果说明需要根据页面内容核对。'],
    ['河口溶氧剖面与林地根系密度采用不同的统计标准。','林地根系密度和河口溶氧剖面记录在两份独立材料中。'],
  ]) {
    const observations=original.map(row=>({...row,activityEvidence:{...row.activityEvidence,visibleLines:lines}}));
    const result=buildActivityStorylines({observations});
    assert.equal(result.goals[0].title,'入水断面');
  }
  const mixed=original.map((row,i)=>({...row,activityEvidence:{...row.activityEvidence,
    visibleLines:row.activityEvidence.visibleLines.map(line=>line.replaceAll('河口溶氧剖面',['河口溶氧剖面','林地根系密度','近海声波反射'][i]))}}));
  assert.equal(buildActivityStorylines({observations:mixed}).goals[0].title,'入水断面');
});


test('a current request cannot choose between two nearby unnamed visits with the same common object',()=>{
  const first=sharedVisit(),second=sharedVisit().map((row,i)=>({...row,id:'return-'+i,at:at(i+9)}));
  const review={observations:[...first,...second],aiSessions:[ai(14,{userExcerpt:'解释河口溶氧剖面的观测点。',assistantExcerpt:'该剖面有多组参照。'})]};
  const ids=storylineCandidates(review).filter(row=>!row.id.startsWith('o:return-')).map(row=>row.id);
  for(const members of [ids,storylineCandidates(review).map(row=>row.id)]) {
    const result=buildActivityStorylines(review,[],[{title:'讨论河口溶氧剖面',evidenceIds:members}]);
    assert.equal(result.goals.length,3);
  }
});

test('visit object recovery keeps a literal multiword identifier without assuming a Chinese delimiter',()=>{
  const observations=sharedVisit('Reed Basket Fibres'),result=buildActivityStorylines({observations});
  assert.equal(result.goals.length,1);assert.match(result.goals[0].title,/Reed Basket Fibres/);
});

test('weak concrete objects stay original-text evidence, and manual ownership disables display repetition',()=>{
  const line='Sediment layers were measured beside the river.';
  const observation={id:'weak-object',at:visitStamp(0),source:'automatic',appName:'Gemini',summary:'原文摘录',
    activityEvidence:{kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',title:'本屏可见 · Sediment layers',
      visibleLines:[line,'Field transects were marked along the estuary.']}};
  const result=buildActivityStorylines({observations:[observation]});
  assert.equal(result.goals[0].evidenceKind,'screen-text');const fact=evidence(result.goals[0])[0];
  assert.equal(fact.excerptLabel,observation.activityEvidence.title);assert.deepEqual(fact.excerptLines,observation.activityEvidence.visibleLines);
  assert.ok(fact.excerptRepeatKey);assert.equal(result.goals[0].taskId,undefined);
  for(const fields of [{source:'manual'},{attribution:{manual:true}},{taskId:'owned'}]) {
    const owned=buildActivityStorylines({observations:[{...observation,...fields}]});
    assert.equal(evidence(owned.goals[0])[0].excerptRepeatKey,undefined);
  }
});
