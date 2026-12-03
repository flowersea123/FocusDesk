import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { attributedStudyRecords, matchStudyTask } from '../src/study-material.ts';
import { createCheckpointStore } from '../src/checkpoint-store.ts';
import { attributeStudyDiscussions } from '../src/study-discussions.ts';

const task = {id:'course',title:'用GPT学习应用统计',status:'todo'};
const chapterSix = {id:'chapter-six',title:'学习应用统计Chapter Six',status:'todo'};
const pdf = '6. Parameter Estimation (1).pdf';
const titleRow = {id:randomUUID(), source:'automatic', appName:'Google Chrome', pageTitle:pdf, detailSource:'window-title',
  capturedAt:'2026-11-21T01:00:00.000Z', taskId:null, summary:'Google Chrome', nextStep:'', progress:null, completedParts:[]};

test('specific course concepts link across languages, generic and ambiguous evidence stays unassigned', () => {
  assert.equal(matchStudyTask([task],[pdf]),task);
  assert.equal(matchStudyTask([task],['样本均值为什么是无偏估计量？']),task);
  assert.equal(matchStudyTask([task],['average','sample','Google Chrome']),undefined);
  assert.equal(matchStudyTask([task,{id:'other',title:'Review Mathematical Statistics'}],[pdf]),undefined);
  assert.equal(matchStudyTask([{...task,status:'done'}],[pdf]),undefined);
  const discrete = {id:'dm',title:'Study Discrete Mathematics with ChatGPT'};
  assert.equal(matchStudyTask([task,discrete],['Discrete Mathematics · Chapter One']),discrete);
});

test('chapter-scoped tasks require a matching chapter and course in Chinese or English', () => {
  const chapterSeven = {id:'chapter-seven',title:'复习应用统计第七章',status:'todo'};
  assert.equal(matchStudyTask([task,chapterSix,chapterSeven],[pdf]),chapterSix);
  assert.equal(matchStudyTask([chapterSix,chapterSeven],['应用统计第六章']),chapterSix);
  assert.equal(matchStudyTask([chapterSix,chapterSeven],['Chapter Seven', 'Sampling distribution']),chapterSeven);
  assert.equal(matchStudyTask([chapterSix],['置信区间']),undefined);
  assert.equal(matchStudyTask([chapterSix],['应用统计第七章，回顾第六章的方法']),undefined);
  assert.equal(matchStudyTask([chapterSix],['6. Graph Theory.pdf']),undefined);
  assert.equal(matchStudyTask([chapterSix],['横向比较 6. Parameter Estimation.pdf 和 7. Statistical Inference.pdf']),undefined);
});

test('a continuing lesson keeps its supported chapter across long and short questions and respects scope changes', () => {
  const date = Date.parse('2026-11-21T09:00:00Z');
  function turn(id, question, answer, conversation = 'lesson') {
    const start = date + id * 1000;
    return {appName:'Codex',runId:'run-'+id,conversationId:conversation,conversationTitle:'梳理 PPT 讲解链路',
      title:'课程交流',state:'finished',from:new Date(start).toISOString(),to:new Date(start + 800).toISOString(),
      userExcerpt:question,assistantExcerpt:answer};
  }
  const sessions = [
    turn(0,'请讲解《' + pdf + '》。','先阅读讲义的第一部分。'),
    turn(1,'我的理解是把观测值加总后除以样本量，这样对吗？','正确。这一节的样本均值就按这个步骤计算。'),
    turn(2,'如果我们更多抽到住校生，对总体的估计会偏低吗？','是的，偏向住校生的抽样可能导致结果偏低。'),
    turn(3,'',''),
    turn(4,'继续','把样本方差和样本均值分开记。'),
    turn(5,'那数量有什么影响？','样本量影响标准误。'),
    turn(6,'继续','下一部分讲点估计和矩估计。'),
    turn(7,'继续','第七章用相同的数据讲假设检验。'),
    turn(8,'继续','看后面的计算过程。'),
    turn(9,'继续','另一个会话里提到样本均值。','different'),
    turn(10,'请讲解应用统计第六章。','先复习讲义。'),
    turn(11,'接着讲这节的方差，我另外打开了《New Assignment.pdf》。','讲样本方差。'),
    turn(12,'继续','讲下面的内容。'),
  ];
  assert.deepEqual(attributeStudyDiscussions(sessions,[chapterSix],[]).map(row=>row.taskId),[
    chapterSix.id,chapterSix.id,chapterSix.id,undefined,chapterSix.id,chapterSix.id,chapterSix.id,
    undefined,undefined,undefined,chapterSix.id,undefined,undefined,
  ]);
});

test('legacy window titles supply only the opened document and never reassign a selected task', () => {
  const rows = [titleRow, {...titleRow, appName:'微信'}, {...titleRow, appName:'Finder'}, {...titleRow,pageTitle:'Google Chrome'},
    {...titleRow,pageTitle:'搜索 Parameter Estimation.pdf - Google Search'}, {...titleRow,taskId:'deleted-task'}];
  const [matched,...rest] = attributedStudyRecords(rows,[task]);
  assert.equal(matched.taskId,task.id);
  assert.equal(matched.summary,'打开《' + pdf + '》。');
  assert.equal(matched.detailSource,'window-title');
  assert.equal(matched.readingPosition,undefined); assert.equal(matched.readingSection,undefined);
  assert.equal(matched.progress,null); assert.deepEqual(matched.completedParts,[]);
  assert.deepEqual(rest,rows.slice(1));
  assert.equal(rows[0].taskId,null);
  for (const [appName,pageTitle] of [['Microsoft PowerPoint','Parameter Estimation - PowerPoint'],
    ['Google Chrome','Parameter Estimation - Google Slides - Google Chrome']]) {
    const [slide] = attributedStudyRecords([{...titleRow,appName,pageTitle}],[task]);
    assert.equal(slide.summary,'打开《Parameter Estimation》。');
  }
});

test('reopening a legacy material and confirming its actual section persist the same unambiguous task and page', async t => {
  const directory = await mkdtemp(path.join(tmpdir(),'focusdesk-study-material-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const store = createCheckpointStore(path.join(directory,'tasks.json'));
  const original = {...titleRow,detailSource:undefined,activityEvidence:{
    kind:'reading',title:pdf,section:'Point estimators',position:{page:8,total:108}}};
  await store.add(original);
  const [effective] = attributedStudyRecords((await store.read()).records,[task]);
  assert.equal(effective.readingDocument,pdf);
  assert.deepEqual(effective.readingPosition,{page:8,total:108});
  assert.equal(effective.readingConfirmed,undefined);
  await assert.rejects(store.confirmReading(original.id,'Wrong chapter',[task]),{status:409});
  await store.confirmReading(original.id,'Point estimators',[task]);
  const [confirmed] = (await store.read()).records;
  assert.equal(confirmed.taskId,task.id); assert.equal(confirmed.readingConfirmed,true);
  assert.equal(confirmed.progress,null);
  const titleOnly = {...titleRow,id:randomUUID(),taskId:task.id};
  await store.add(titleOnly);
  for (const invalid of [{readingPosition:{page:1,total:2}}, {completedParts:['Point estimators']}, {pageTitle:'Google Chrome'}])
    assert.throws(() => store.add({...titleOnly,...invalid}),{status:400});
});

test('a weak screen topic cannot acquire a task from its heading or an old automatic match; explicit owners survive', async()=>{
  const {projectCheckpointAttributions,checkpointAttributionKey}=await import('../src/activity-attribution.ts');
  const needle={...titleRow,pageTitle:undefined,detailSource:undefined,activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'应用统计 · 样本均值'},
    summary:'查看学习内容 · 应用统计 · 样本均值。可见文字：样本均值'};
  const key=checkpointAttributionKey(needle.id);
  const cached={automatic:task.id,keys:[key]};
  const project=(row,edit)=>projectCheckpointAttributions([row],[task],edit?new Map([[key,edit]]):new Map())[0];
  assert.equal(project(needle).taskId,null);
  assert.equal(project(needle,cached).taskId,null);
  assert.equal(project(needle,{...cached,taskId:task.id,revision:'accepted'}).taskId,task.id);
  assert.equal(project({...needle,taskId:task.id}).taskId,task.id);
});
