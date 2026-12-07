import test from 'node:test';import assert from 'node:assert/strict';
import {isReviewInterfaceSurface,projectReviewEcho} from '../review-echo.ts';
import {screenReviewObservations,reviewObservationSummary,summarizeReview} from '../focus-review.ts';
import {synthesisEvidence} from '../daily-synthesis.ts';
const caption='按最近记录排列。单次内容只标记录时刻，不推算工作时长。';
const row=(lines,extra={})=>({id:'echo',at:'2026-12-07T01:59:29.000Z',source:'automatic',appName:'ChatGPT',summary:'查看某项材料。',taskId:null,
  activityEvidence:{kind:'reading',readingSource:'visible-content',title:'误识别主题',titleSource:'excerpt-topic',visibleLines:lines},...extra});

test('independent review chrome identifies an echo including cropped OCR rows and the observed glyph substitution',()=>{
  for(const lines of [
    ['最近在看什么 最近一小时看到的材料与原文对您',caption,'09:59:29 · ChatGPT'],
    ['最近在看什么 最近一小时看到的材料与原文对您','09:59:29•ChatGPT','公开合成资料（2）'],
    ['最近在看什么','单次内容只标记录时刻','不推算工作时长。'],
    ['最近一小时看到的材料与原文对象','前台与记录空缺 · 已记前台1小时'],
  ]) {assert.equal(isReviewInterfaceSurface(lines),true);const input=row(lines),before=JSON.stringify(input);
    assert.deepEqual(screenReviewObservations([input],{}),[]);assert.equal(reviewObservationSummary(input),'');
    assert.deepEqual(synthesisEvidence({observations:[input]}),[]);assert.equal(JSON.stringify(input),before);
    assert.doesNotMatch(summarizeReview([],0,[input],[]).summary,/误识别主题|最近在看什么/);
  }
});
test('one UI sentence is cleaned without promoting an assistant continuation to a task or a completed action',()=>{
  const lines=['正常使用时写进时间轴的第一条记录。','是新版。接下来直接对照你正常使用时的画面',caption];
  const input=row(lines,{taskId:'wrong',progress:{percent:100,evidence:'错误归属'},completedParts:['错误完成']}),before=JSON.stringify(input);
  const projected=projectReviewEcho(input);assert.deepEqual(projected.activityEvidence.visibleLines,lines.slice(0,2));
  assert.equal(projected.activityEvidence.titleSource,'fragment-label');assert.equal(projected.taskId,null);assert.equal(projected.progress,null);
  assert.deepEqual(projected.completedParts,[]);assert.equal(JSON.stringify(input),before);
});
test('product names, a single heading and real research or UI discussions are not a self-capture fingerprint',()=>{
  for(const lines of [
    ['FocusDesk 的窗口识别采用了局部图像。','正文识别的结果仍需通过实际材料验证。'],
    ['最近在看什么','Salt marsh roots retain fine sediment during the flood.'],
    ['软件讨论引用“最近在看什么”这个标签。','说明文字“单次内容只标记录时刻，不推算工作时长。”需要显示清楚。'],
  ]) {const input=row(lines);assert.equal(projectReviewEcho(input),input);assert.deepEqual(screenReviewObservations([input],{}),[input]);}
});
test('manual corrections and independently identified papers or reading materials retain their original evidence',()=>{
  assert.equal(isReviewInterfaceSurface(['最近在看什么','09:59:29•ChatGPT']),false);
  const input=row(['最近在看什么',caption]);
  for(const proof of [{source:'manual'},{source:undefined},{attribution:{manual:true}},{readingConfirmed:true},
    {paper:{id:'2601.00001',title:'UI Evaluation'}},{readingDocument:'UI Evaluation'}]) {
    const trusted={...input,...proof};assert.equal(projectReviewEcho(trusted),trusted);
  }
});
