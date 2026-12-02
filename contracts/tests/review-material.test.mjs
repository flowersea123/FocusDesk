import test from 'node:test';
import assert from 'node:assert/strict';
import { joinAiParts, readAiParts, readableReviewDay, reviewMaterials } from '../review-material.ts';

const time = minute => '2026-12-01T08:' + String(minute).padStart(2, '0') + ':00Z';
const question = '用户摘录：核对三处。\n答复摘录：这行在问题里。';
const answer = '答复摘录：第③处留空。\n\n第二版还没送出。';
function row(id, end, q=question, a=answer, extra={}) {
  return {id, at:time(0), source:'Codex', kind:'ai-turn', ref:'group-1',
    ...joinAiParts(['样稿', 'AI 运行结束 · ' + time(end), q, a, ''], 'turn-1'), ...extra};
}
const copies = (rows, value) => rows.map(r=>r.text).join('\n').split(value).length-1;

test('deduplicates each role inside a verified selected turn, preserving multiline content, revisions and every window', () => {
  const changed = '答复摘录：更正为十七，已看到回执。';
  const rows = [row('long', 9), row('first', 2), row('correction', 10, question, changed), row('alone', 11, question, answer, {ref:'another-task'})];
  const {records, contentIds, conversationTurns} = reviewMaterials(rows);
  assert.deepEqual(records.map(r=>r.id), rows.map(r=>r.id));
  assert.equal(copies(records, question), 2);
  assert.equal(copies(records, answer), 2);
  assert.equal(copies(records, changed), 1);
  assert.deepEqual([...contentIds].sort(), ['alone','correction','first']);
  assert.deepEqual(conversationTurns.map(t=>t.evidence), [['first','correction'],['alone']]);
  assert.equal(records[0].kind, 'ai-run');
  assert(records[0].text.includes(time(9)) && records[0].text.includes('同 first'));
  assert(!JSON.stringify(records).includes('aiLayout'));
  assert.equal(readableReviewDay({records:[rows[0]]}).records[0].text, rows[0].text);
  assert(!JSON.stringify(readableReviewDay({records:[rows[0]]})).includes('correction'));
});

test('unlinked runs, distinct source turns and identically worded roles are independent', () => {
  const base = row('base', 3);
  const legacy = {...base, aiLayout:undefined};
  const other = {...base, id:'other', aiLayout:{...base.aiLayout,turn:'turn-2'}};
  const result=reviewMaterials([base, other, {...legacy,id:'unknown-1'}, {...legacy,id:'unknown-2'}]);
  assert.equal(copies(result.records, answer), 4);
  assert.equal(result.contentIds.size, 4);
  assert.equal(result.repeatedIds.size, 0);
  const parts=['文档\n第2节', 'AI 运行结束 · '+time(2), question, answer, '已有摘要：无\n'];
  const joined=joinAiParts(parts,'turn-6');
  assert.deepEqual(readAiParts(joined.text,joined.aiLayout),parts);
  for(const layout of [{turn:'turn-6',lines:[1,1,2,3,0]}, {turn:'private-key',lines:joined.aiLayout.lines},
    {turn:'turn-6',lines:[-1,1,2,3,0]}, {turn:'turn-6',lines:[1,2,2,3,0]}]) assert.equal(readAiParts(joined.text, layout),undefined);
});
