import assert from 'node:assert/strict';
import test from 'node:test';
import { fiction, openFictionHub } from './fixture.mjs';

const evidence = context => context.pages.flatMap(page => page.evidence);
function fixedReply({context}) {
  const row = evidence(JSON.parse(context))[0];
  return {paragraphs:[{text:'合成传输检查。', sourceIds:[row.id]}]};
}
function checkSources(body, context) {
  const rows = new Map(evidence(context).map(row => [row.id, row]));
  const cited = new Set(body.paragraphs.flatMap(p => p.sourceIds));
  assert.deepEqual(cited, new Set(body.sources.map(row => row.id)));
  for (const source of body.sources) {
    const original = rows.get(source.id);
    assert.ok(original, '引用编号必须来自该日证据');
    for (const field of ['source','text','at','localTime']) assert.equal(source[field], original[field]);
  }
}

test('all nine same-day questions, including a follow-up, reach the model with the identical whole day', async t => {
  const calls = [];
  const hub = await openFictionHub({model:async input => { calls.push(input); return fixedReply(input); }});
  t.after(hub.close);
  let previous;
  const canonical = await hub.day();
  assert.equal(calls.length, 0, '打开当天资料不应调用模型');
  for (const item of fiction.cases.filter(item => !item.date)) {
    const history = item.follows ? [{role:'user', text:previous.question}, {role:'assistant', text:previous.reply}] : [];
    const {status,body} = await hub.ask(item.question, {history});
    assert.equal(status, 200, JSON.stringify(body));
    const received = calls.at(-1);
    assert.equal(received.question, item.question);
    assert.deepEqual(received.history, history);
    assert.equal(received.context, calls[0].context, '不同问法或追问改变了模型收到的日材料');
    const day = JSON.parse(received.context);
    assert.deepEqual(day, canonical);
    checkSources(body, day);
    previous = {question:item.question, reply:body.paragraphs[0].text};
  }
  assert.equal(calls.length, 9);
  const day = JSON.parse(calls[0].context);
  const rows = evidence(day);
  assert.equal(day.date, fiction.date);
  assert.equal(day.timezone, fiction.timezone);
  assert.equal(day.totals.evidenceCount, rows.length);
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  for (const [kind, fragment] of [
    ['confirmed-note', '380'], ['confirmed-note', 'QY-714'], ['confirmed-note', '松绿色'],
    ['confirmed-note', '仍未回复'], ['visible-draft', '询价'], ['ai-reply', '已经发送'],
    ['window-title', '婚宴'], ['foreground-only', '虚构浏览器'], ['ai-question', '琥珀柜'],
  ]) assert.ok(rows.some(row => row.kind === kind && row.text.includes(fragment)), kind + ': ' + fragment);
  const gap = rows.find(row => row.kind === 'capture-gap');
  assert.deepEqual([gap.localTime, gap.localEnd, gap.seconds], ['12:05:00', '13:25:00', 4800]);
  assert.equal(rows.find(row => row.text.includes('380')).localTime, '09:00:00');
  const earlierPlan = fiction.notes.find(row => row.at.includes('T09:26:'));
  assert.ok(rows.some(row => row.localTime === '09:26:00' && row.text.includes(earlierPlan.nextStep)),
    '保留当时写下的下一步，即便晚上更新了计划');
  assert.doesNotMatch(calls[0].context, /蓝靛封条|木槿柜|JX-903/);
  for (const item of fiction.cases) assert.ok(!calls[0].context.includes(item.question), '验收问句进入了日材料');
});

test('the cross-midnight question and answer land on their own local dates', async t => {
  const calls = [];
  const hub = await openFictionHub({model:async input => { calls.push(input); return fixedReply(input); }});
  t.after(hub.close);
  const item = fiction.cases.find(item => item.id === 'next');
  assert.equal((await hub.ask(item.question, {date:item.date})).status, 200);
  const next = JSON.parse(calls[0].context);
  const rows = evidence(next);
  const reply = rows.find(row => row.kind === 'ai-reply' && row.text.includes('JX-903'));
  assert.equal(reply?.localTime, '00:00:08');
  assert.ok(rows.some(row => row.text.includes('木槿柜')));
  assert.doesNotMatch(calls[0].context, /蓝靛封条|琥珀柜|QY-714/);
});

test('a day with no observed activity has only coverage evidence and never borrows another day', async t => {
  const calls = [];
  const hub = await openFictionHub({model:async input => {
    calls.push(input);
    return {paragraphs:[{text:'没有当天的活动依据。', sourceIds:[]}]};
  }});
  t.after(hub.close);
  const date = '2026-11-28';
  const empty = await hub.day(date);
  assert.deepEqual(evidence(empty).map(row => row.kind), ['coverage']);
  assert.ok(empty.coverage.partial);
  assert.equal(calls.length, 0);
  const {status, body} = await hub.ask('我在这天下午确认了什么？', {date});
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(calls[0].context), empty);
  assert.deepEqual(body.sources, []);
});

test('a model or citation failure cannot be displayed as a grounded answer', async t => {
  let mode = 'unavailable';
  const hub = await openFictionHub({model:async () => {
    if (mode === 'unavailable') throw Error('虚构服务不可用');
    return {paragraphs:[{text:'已确认，不存在的凭证。', sourceIds:['fiction-missing']}]};
  }});
  t.after(hub.close);
  for (mode of ['unavailable', 'foreign-id']) {
    const {status, body} = await hub.ask(fiction.cases[0].question);
    assert.ok(status >= 400, mode);
    assert.ok(!body.paragraphs?.length, mode);
  }
});
