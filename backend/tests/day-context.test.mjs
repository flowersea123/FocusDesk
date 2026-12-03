import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDayContext } from '../src/day-context.ts';
import { buildActivityStorylines } from '../src/activity-storylines.ts';

const date = '2026-12-02', timezone = 'Asia/Shanghai';
const at = time => date + 'T' + time + ':00+08:00';
const utc = time => new Date(at(time)).toISOString();
const base = fields => ({date,today:date,timezone,trackingSince:'2026-11-01T00:00:00.000Z',partial:false,
  totalSeconds:0,sessions:[],observations:[],summary:'',suggestion:null,experiment:null,previousExperimentDate:null,...fields});
const rows = dossier => dossier.pages.flatMap(page=>page.evidence);
const task = (id,title,status='todo') => ({id,title,status,due_at:null});
const run = (id,from,to,fields={}) => ({appName:'Codex',runId:id,conversationId:'sample-conversation',conversationTurnId:'one',
  title:'示例计划',conversationTitle:'桦木账簿',from:at(from),to:at(to),state:'finished',...fields});

test('one chronology relates investment material across apps, with the original ordered actor, stage and exact clocks', () => {
  const tasks = [task('private-task-id','核对桦木账簿')];
  const review = base({
    observations:[
      {id:'doc',at:at('09:01'),summary:'查看现金流折现的第一张表。',appName:'表格',source:'automatic',taskId:tasks[0].id,
        activityEvidence:{kind:'reading',title:'桦木账簿',section:'现金流折现'}},
      {id:'note',at:at('11:00'),summary:'我把利率修正并存下新表。',source:'manual',taskId:tasks[0].id},
    ],
    aiSessions:[run('owner','09:02','09:24',{taskId:tasks[0].id,userExcerpt:'请找出桦木账簿的贴现率。',
      assistantExcerpt:'草稿用 4.5%。还没有提交。'}),run('worker','09:03','10:51')],
    sessions:[{from:at('09:00'),to:at('09:25'),seconds:1500,title:tasks[0].title,taskId:tasks[0].id,end:'expired'}],totalSeconds:1500,
    appSessions:[{appName:'表格',from:at('09:00'),to:at('09:06'),seconds:360}],
    captureGaps:[{from:at('09:06'),to:at('10:45'),seconds:5940,reason:'screen-locked'}],
  });
  const context=buildDayContext(review,tasks), all=rows(context);
  const question=all.find(row=>row.kind==='ai-question'),reply=all.find(row=>row.kind==='ai-reply');
  assert.equal(question.at,utc('09:02')); assert.equal(question.localTime,'09:02:00');
  assert.equal(reply.at,utc('09:24')); assert.equal(reply.text,'草稿用 4.5%。还没有提交。');
  assert.equal(question.turnId,reply.turnId);
  assert.equal(question.topicId,all.find(row=>row.kind==='screen-observation').topicId);
  const group=context.topics.find(t=>t.id===question.topicId);
  assert.ok(group.sources.includes('表格') && group.sources.includes('Codex'));
  assert.deepEqual(all.filter(row=>row.at).map(row=>row.at),all.filter(row=>row.at).map(row=>row.at).sort());
  assert.equal(all.find(row=>row.at===utc('11:00')).kind,'confirmed-note');
  assert.equal(all.filter(row=>row.kind==='ai-question' || row.kind==='ai-reply').length,2);
  assert.equal(all.find(row=>row.kind==='capture-gap').localEnd,'10:45:00');
  assert.equal(context.totals.focusTimerSeconds,1500);
  assert.deepEqual(context.totals.foreground,[{app:'表格',seconds:360}]);
  assert.doesNotMatch(JSON.stringify(context),/private-task-id|sample-conversation/);
});

test('same-day partial items, draft, title and stored next step have distinct provenance from current task status', () => {
  const tasks = [task('ledger','整理地图'),task('done','封存标本','done')];
  const context = buildDayContext(base({observations:[
    {id:'sheet',at:at('09:00'),source:'automatic',appName:'编辑器',detailSource:'window-title',pageTitle:'提交成功示例',
      summary:'用户可能已经提交',nextStep:'误导下一步',readingConfirmed:true},
    {id:'draft',at:at('09:03'),source:'automatic',summary:'版面出现一份草稿。',activityEvidence:{kind:'work',title:'草稿',workSource:'visible-draft'}},
    {id:'parts',at:at('10:02'),source:'automatic',summary:'标注练习。',taskId:'ledger',nextStep:'查看水系图',
      activityEvidence:{kind:'work',title:'地图练习',answeredItems:['图二'],completedItems:['图一']},
      completedParts:['经度表'],progress:{percent:25,evidence:'记录的比例'}},
  ]}),tasks,{projects:[{taskId:'ledger',title:'整理地图',percent:50,total:2,completed:['图一'],remaining:['图二'],automaticParts:['图一'],
    evidence:null,accomplishments:[{source:'manual',text:'准备材料',removable:true}]}]});
  const all=rows(context);
  assert.equal(all.find(r=>r.kind==='window-title').text,'仅记录窗口标题：提交成功示例');
  assert.ok(all.find(r=>r.kind==='visible-draft'));
  assert.doesNotMatch(JSON.stringify(context),/误导下一步|用户可能已经提交/);
  const partial=all.find(r=>r.kind==='screen-observation');
  assert.match(partial.text,/可见作答：图二/); assert.match(partial.text,/可见完成标记：图一/);
  assert.match(partial.text,/经度表/);assert.match(partial.text,/25%/);
  const current=all.find(r=>r.kind==='task-status' && r.taskId===partial.taskId);
  assert.equal(current.status,'todo');
  assert.equal(current.at,undefined);
  assert.ok(all.some(r=>r.kind==='task-status' && r.status==='done'));
  const project=all.find(r=>r.kind==='project-progress');
  assert.equal(project.at,undefined); assert.match(project.text,/图一（自动记录）/);assert.match(project.text,/剩余子项：图二/);
  assert.match(project.text,/手动登记：准备材料/);
});

test('today-only calendar and board snapshots consolidate published entries by stable task identity', () => {
  const tasks=[task('cal-one','短标题')],current={calendar:[
    {id:'cal-one',source:'mail',title:'当日样本文档的核对',plannedDate:date,dueDate:null,dueAt:null,status:'published'},
    {id:'cal-waiting',source:'manual',title:'排队的待办',plannedDate:date,dueDate:null,dueAt:null,status:'waiting'},
    {id:'cal-later',source:'manual',title:'未来日历项目',plannedDate:'2026-12-04',dueDate:null,dueAt:null,status:'scheduled'},
  ]};
  const all=rows(buildDayContext(base({}),tasks,current));
  assert.equal(all.filter(r=>r.kind==='task-status').length,1);
  assert.match(all.find(r=>r.kind==='task-status').text,/当日样本文档的核对.*已加入任务清单/);
  assert.deepEqual(all.filter(r=>r.kind==='calendar-item').map(r=>r.status),['waiting']);
  const old=buildDayContext(base({today:'2026-12-03'}),tasks,current);
  assert.doesNotMatch(JSON.stringify(old),/短标题|当日样本文档的核对|排队的待办|未来日历项目/);
  assert.equal(old.taskSnapshot.appliesToReview,false);
  assert.equal(rows(old).find(r=>r.id===old.coverage.evidenceId).kind,'coverage');
});

test('midnight, borrowed child excerpts and unfinished results cannot supply a human observation or a completed answer', () => {
  const midnight='2026-12-03T00:00:00+08:00';
  const owner='codex-'+'a'.repeat(24),child='codex-'+'b'.repeat(24);
  const review=base({aiSessions:[
    {...run('overnight','23:58','23:59',{userExcerpt:'请核对卷号。',assistantExcerpt:'明日才出的答案。'}),to:midnight,sourceTo:midnight},
    run('unfinished','12:00','12:10',{state:'interrupted',assistantExcerpt:'中断的答复。'}),
    run(child,'14:00','15:00',{conversationTurnId:owner,userExcerpt:'子进程借用提问。',assistantExcerpt:'子进程借用答复。'}),
  ],aiUnavailable:true,partial:true});
  const context=buildDayContext(review,[]);
  assert.doesNotMatch(JSON.stringify(context),/明日才出的答案|中断的答复|子进程借用/);
  assert.deepEqual(rows(context).filter(r=>r.kind==='ai-question').map(r=>r.text),['请核对卷号。']);
  assert.equal(rows(context).filter(r=>r.kind==='ai-reply').length,0);
  assert.match(rows(context).find(r=>r.kind==='coverage').text,/读取失败/);
  const result=buildDayContext(base({date:'2026-12-03',today:'2026-12-03',
    aiSessions:[{...review.aiSessions[0],from:midnight,to:midnight,sourceFrom:at('23:58')}]}),[]);
  assert.equal(rows(result).filter(r=>r.kind==='ai-question').length,0);
  assert.deepEqual(rows(result).filter(r=>r.kind==='ai-reply').map(r=>r.text),['明日才出的答案。']);
});

test('date-only experiments and feedback retain their own dates without inferring an execution time', () => {
  const review=base({experiment:{date,plan:'先核对月份',outcome:'次日才复核的结果',reviewedOn:'2026-12-03',revision:'private'},
    experimentFeedbacks:[{planDate:'2026-12-01',reviewedOn:date,plan:'确认总数',outcome:'发现重复一行'}]});
  const all=rows(buildDayContext(review,[]));
  assert.equal(all.find(r=>r.kind==='experiment-plan').at,undefined);
  assert.equal(all.find(r=>r.kind==='experiment-feedback').at,undefined);
  assert.match(all.find(r=>r.kind==='experiment-feedback').text,/发现重复一行/);
  assert.doesNotMatch(JSON.stringify(all),/次日才复核的结果/);
});

test('every hour and every long excerpt piece stays accessible through bounded chronological pages and a complete topic index', () => {
  const long='角度数据😀'.repeat(840)+'唯一的最后一句';
  const observations=Array.from({length:150},(_,i)=>({id:'paper-'+i,
    at:new Date(Date.parse(at('05:00'))+i*6*60_000).toISOString(),source:'manual',appName:'笔记',
    summary:'第 '+i+' 次抄录：'+('对照色标。'.repeat(25))}));
  const review=base({observations,aiSessions:[run('long','20:00','21:00',{assistantExcerpt:long})]});
  review.storylines=buildActivityStorylines(review);
  const context=buildDayContext(review,[]),all=rows(context);
  assert.ok(context.pages.length>5);
  assert.equal(all.filter(r=>r.kind==='confirmed-note').length,150);
  assert.ok(context.pages.at(-1).evidence.some(r=>r.kind==='coverage'));
  assert.ok(context.pages.every(p=>Buffer.byteLength(JSON.stringify(p.evidence))<=12000 && p.evidence.length<=24));
  assert.deepEqual(context.pages.map(p=>p.number),context.pages.map((_,i)=>i+1));
  const reply=all.filter(r=>r.kind==='ai-reply');
  assert.ok(reply.length>1);
  assert.equal(reply.map(r=>r.text).join(''),long);
  assert.deepEqual(reply.map(r=>r.part),reply.map((_,i)=>i+1));
  for(const t of context.topics) assert.deepEqual(t.pages,context.pages.filter(p=>p.evidence.some(r=>r.topicId===t.id)).map(p=>p.number));
  assert.equal(new Set(all.map(r=>r.id)).size,context.totals.evidenceCount);
  assert.ok(all.every(r=>/^E[\da-f]{16}$/u.test(r.id)));
  const after=rows(buildDayContext({...review,observations:[{id:'first',at:at('04:00'),source:'manual',summary:'新记录'},...observations]},[]));
  for(const r of all.filter(r=>r.kind!=='coverage')) assert.ok(after.some(a=>a.id===r.id));
});

test('sensitive aliases, URL credentials, file paths and private journal references stay out of topics, excerpts and page indexes', () => {
  const review=base({observations:[{id:'secret-local-checkpoint',at:at('14:05'),source:'manual',appName:'笔记',
    summary:'请看 https://example.invalid/private 或 /Users/synthetic/secret.txt。密钥为 sk-12345678abc。'}]});
  const context=buildDayContext(review,[]),serialized=JSON.stringify(context);
  assert.doesNotMatch(serialized,/example\.invalid|synthetic|secret\.txt|sk-12345678|secret-local-checkpoint/);
  assert.match(serialized,/已隐藏/);
});

test('historical topic and page labels use the selected day even when the Hub already projected today’s renamed task and chat', () => {
  const rename='只在次日重命名的密封计划', oldTitle='昨日保存的计时标题', id='ledger';
  const review=base({today:'2026-12-03',
    observations:[{id:'sheet',taskId:id,at:at('08:12'),summary:'查看估算清单。',source:'automatic',appName:'表格',
      activityEvidence:{kind:'reading',title:'估算清单',subject:'昨天资料'}},
      {id:'note',taskId:id,at:at('11:15'),summary:'在红表中加了一行。',source:'manual'}],
    aiSessions:[run('owner','08:28','08:35',{taskId:id,taskTitle:rename,conversationTitle:rename,turnSummary:{title:rename,summary:rename},
      userExcerpt:'帮我核对估算清单。',assistantExcerpt:'估算清单尚缺运费。'})],
    sessions:[{from:at('08:00'),to:at('08:25'),seconds:1500,title:oldTitle,taskId:id,end:'expired'}],
  });
  const tasks=[task(id,rename)];
  review.storylines=buildActivityStorylines(review,tasks);
  for (const snapshot of [review,{...review,storylines:undefined}]) {
    const context=buildDayContext(snapshot,tasks);
    assert.doesNotMatch(JSON.stringify(context),new RegExp(rename));
    assert.ok(context.topics.some(t=>t.title===oldTitle || t.title.includes('估算清单')));
    assert.ok(rows(context).find(r=>r.kind==='ai-reply').text.includes('运费'));
  }
});

test('paragraph and table row boundaries survive and splitting a secret label across lines still redacts it', () => {
  const answer='两列数据\n\n月份 | 合计\n五月 | 15\n六月 | 30';
  const review=base({aiSessions:[run('table','10:00','10:02',{assistantExcerpt:answer,
    userExcerpt:'测试密钥：\nCANARY98765'})]});
  const all=rows(buildDayContext(review,[]));
  assert.equal(all.find(r=>r.kind==='ai-reply').text,answer);
  assert.doesNotMatch(JSON.stringify(all),/CANARY98765/);
});

test('superseded and completed-task notes remain dated while a current project step retains its original date', () => {
  const tasks=[task('archive','归档图册'),task('parcel','核对封面','done')];
  const observations=[
    {id:'old',taskId:'archive',at:at('08:12'),source:'manual',summary:'查过封面。',nextStep:'晨间原计划'},
    {id:'new',taskId:'archive',at:at('10:30'),source:'manual',summary:'完成页码清点。',nextStep:'最新计划'},
    {id:'later-done',taskId:'parcel',at:at('09:00'),source:'manual',summary:'检查颜色。',nextStep:'当时尚待打样'},
  ];
  const current={projects:[{taskId:'archive',title:'归档图册',completed:[],remaining:[],percent:null,total:null,evidence:null,
    nextStep:{text:'最新计划',capturedAt:utc('10:30'),checkpointId:'new',source:'manual'}}]};
  const withCurrent=rows(buildDayContext(base({observations}),tasks,current));
  const actual=withCurrent.filter(r=>r.kind==='confirmed-note');
  assert.deepEqual(actual.map(r=>[r.localTime,r.text.split('当时记录的下一步：')[1]]),
    [['08:12:00','晨间原计划'],['09:00:00','当时尚待打样'],['10:30:00','最新计划']]);
  const snapshot=withCurrent.find(r=>r.kind==='project-progress');
  assert.equal(snapshot.at,undefined); assert.match(snapshot.text,/累计记录.*02:30:00\.000Z.*最新计划/);
  const historical=rows(buildDayContext(base({observations,today:'2026-12-03'}),tasks,current));
  assert.equal(historical.filter(r=>r.kind==='project-progress' || r.kind==='task-status').length,0);
  assert.equal(historical.filter(r=>r.text.includes('当时记录的下一步')).length,3);
});

test('topic directory ranks sourced content and exposes one chronological citation per original, preserving weak navigation', () => {
  const tasks=[task('study','核对桦木的纤维谱')], longAnswer='对照第三页的纹理图。'.repeat(150);
  const review=base({observations:[
    {id:'early',at:at('07:20'),source:'automatic',detailSource:'window-title',pageTitle:'纸张报价.xlsx',appName:'表格',summary:'窗口标题可见。'},
    {id:'later',at:at('07:40'),source:'automatic',detailSource:'window-title',pageTitle:'纸张报价.xlsx',appName:'表格',summary:'窗口标题可见。'},
    {id:'reading',at:at('08:05'),source:'automatic',summary:'在文献中查看图 2。',readingDocument:'桦木纤维谱',readingPosition:{page:3,total:8},taskId:'study'},
    {id:'manual',at:at('10:06'),source:'manual',summary:'已核对图 2 的纹理标注。',taskId:'study'},
    {id:'sighting',at:at('12:10'),source:'automatic',summary:'可见文字：历史入库号',appName:'预览',
      activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'历史入库号'}},
  ],aiSessions:[run('source','09:32','09:46',{taskId:'study',userExcerpt:'请解释桦木纤维谱的图 2。',assistantExcerpt:longAnswer})]});
  const dossier=buildDayContext(review,tasks),all=rows(dossier);
  const topicOf=record=>dossier.topics.find(topic=>topic.id===record.topicId);
  const weakRows=all.filter(row=>row.kind==='window-title'), weak=topicOf(weakRows[0]);
  assert.equal(weakRows.length,2);assert.equal(weak.count,2);
  assert.equal(weak.support,'metadata-only');assert.equal(weak.contentCount,0);assert.deepEqual(weak.orderedContentIds,[]);
  assert.equal(weak.firstObservedAt,utc('07:20'));assert.equal(weak.lastObservedAt,utc('07:40'));
  assert.equal(topicOf(all.find(row=>row.kind==='visible-text')).support,'metadata-only');
  const strong=dossier.topics[0];
  assert.equal(strong.support,'content');
  assert.ok(all.filter(row=>row.kind==='ai-reply').length>1);
  assert.deepEqual(strong.orderedContentIds.map(id=>all.find(row=>row.id===id).kind),
    ['screen-observation','ai-question','ai-reply','confirmed-note']);
  assert.equal(strong.contentCount,4);assert.ok(strong.count>strong.contentCount);
  assert.equal(strong.firstObservedAt,utc('08:05'));assert.equal(strong.lastObservedAt,utc('10:06'));
  assert.ok(all.some(row=>row.kind==='ai-run'));
});
