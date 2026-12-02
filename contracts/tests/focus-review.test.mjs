import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeReview } from '../focus-review.ts';

const partial = {id:'unreadable',at:'2026-11-26T08:02:00Z',source:'automatic',summary:'前台窗口部分可见，尚未核实具体活动。'};
const topic = {id:'visa',at:'2026-11-26T08:01:00Z',source:'automatic',
  summary:'查看学习内容 · General:。可见文字：Vietnamese visa is a',
  activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'General:'}};
const summarize = rows => summarizeReview([],0,rows,[]);

test('summarizes the last specific screen topic, including when a newer capture was unreadable', () => {
  const result = summarize([{...topic,nextStep:'复核申请条件'},partial]);
  assert.match(result.summary,/画面文字 · Vietnamese visa/);
  assert.doesNotMatch(result.summary,/部分可见|General|学习/);
  assert.equal(result.suggestion.checkpointId,topic.id);
  assert.match(result.suggestion.evidence,/画面文字 · Vietnamese visa/);
  const empty = summarize([partial,{...topic,summary:'可见文字：Overview'}]);
  assert.doesNotMatch(empty.summary,/部分可见|General|Overview/);
  assert.equal(empty.suggestion,null);
});

test('retains saved actions with their own source, and quotes manually confirmed notes verbatim', () => {
  const saved = summarize([topic,{...partial,nextStep:'打开材料'}]);
  assert.match(saved.summary,/Vietnamese visa/);
  assert.equal(saved.suggestion.action,'打开材料');
  assert.equal(saved.suggestion.checkpointId,partial.id);
  assert.equal(saved.suggestion.evidence,'来自自动记录的屏幕观察。');
  for (const source of ['manual',undefined]) {
    const note = {...topic,source,summary:'General: 是我记下的章节名',nextStep:'校对摘要'};
    const reviewed = summarize([note,partial]);
    assert.ok(reviewed.summary.includes(note.summary));
    assert.ok(reviewed.suggestion.evidence.includes(note.summary));
  }
});
