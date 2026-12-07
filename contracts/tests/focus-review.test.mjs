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

test('weak object captions quote each source row and preserve literal division expressions',async()=>{
  const {screenExcerptCaption,screenExcerptPreview}=await import('../focus-review.ts');
  const detail={kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',title:'本屏可见 · Sediment layers / Field transects',
    visibleLines:['Sediment layers were measured beside the river.','Field transects were marked along the estuary.']};
  assert.deepEqual(screenExcerptCaption(detail),{text:detail.title,weak:true});
  for(const title of ['本屏可见 · Invented object','本屏可见 · Sediment layers / Field transects / Other'])
    assert.deepEqual(screenExcerptCaption({...detail,title}),{text:'画面摘录',weak:true});
  assert.equal(screenExcerptCaption({...detail,visibleLines:['Sediment layers and Field transects were measured.']}).text,'画面摘录');
  assert.equal(screenExcerptCaption({...detail,title:'本屏可见 · layers',visibleLines:['The multilayers persisted throughout the survey.']}).text,'画面摘录');
  assert.equal(screenExcerptCaption({...detail,title:'本屏可见 · a / b = c',visibleLines:['The expression a / b = c is visible here.']}).text,'本屏可见 · a / b = c');
  assert.equal(screenExcerptCaption({...detail,title:'本屏可见 · someone@example.com',visibleLines:['someone@example.com']}).text,'画面摘录');
  assert.equal(screenExcerptCaption({...detail,titleSource:undefined,title:'查看可见答复片段'}).weak,true);
  const promise='我会核对这份申请的提交状态。';
  assert.deepEqual(screenExcerptCaption({...detail,title:promise,titleSource:undefined,visibleLines:[promise,'请先看这一页的说明。']}),{text:'画面摘录',weak:true});
  const lines=['Next,','Sediment layers were measured beside the river.','Field transects were marked along the estuary.'];
  assert.equal(screenExcerptPreview(lines),'原文：'+lines.slice(1).join(' / '));
  assert.equal(screenExcerptPreview(['短句。','土壤在连续的干旱天气中保持较低含水量。','地表温度随日照时长增加而逐渐升高。']),'原文：土壤在连续的干旱天气中保持较低含水量。 / 地表温度随日照时长增加而逐渐升高。');
});
