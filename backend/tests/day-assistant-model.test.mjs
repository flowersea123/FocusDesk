import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { askDayModel, DayModelError } from '../src/day-assistant-model.ts';

const context = JSON.stringify({ pages: [{ evidence: [{ id: 'E1111111111111111', text: 'synthetic 17-minute session' }] }] });
const input = { context, question: 'What happened?', history: [{ role: 'user', text: 'Earlier synthetic question' }] };

async function withModelFixture(options, action) {
  const folder = await mkdtemp(join(tmpdir(), 'day-model-test-'));
  const previous = process.env.FOCUSDESK_CODEX_EXECUTABLE;
  const executable = join(folder, 'codex-fixture.js');
  const capture = join(folder, 'capture.json');
  const source = `#!${process.execPath}
const fs=require('node:fs');const args=process.argv.slice(2);const opts=${JSON.stringify(options)};
if(args[0]==='sandbox')process.exit(opts.failCheck?4:0);
let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({args,input}));
if(opts.fail){console.error('PRIVATE_TRACE_MUST_NOT_LEAK');process.exit(7)}
setTimeout(()=>{fs.writeFileSync(args[args.indexOf('--output-last-message')+1],opts.raw??JSON.stringify(opts.answer??{paragraphs:[{text:'A synthetic session.',sourceIds:['E1111111111111111']}]}));},opts.delay??0);
});`;
  await writeFile(executable, source); await chmod(executable, 0o700);
  process.env.FOCUSDESK_CODEX_EXECUTABLE = executable;
  try { await action({ capture }); } finally {
    if (previous === undefined) delete process.env.FOCUSDESK_CODEX_EXECUTABLE; else process.env.FOCUSDESK_CODEX_EXECUTABLE = previous;
    await rm(folder, { recursive: true, force: true });
  }
}

test('membership transport preserves full dossier/history and restricts invocation', async () => {
  await withModelFixture({}, async ({ capture }) => {
    assert.deepEqual(await askDayModel(input), { paragraphs: [{ text: 'A synthetic session.', sourceIds: ['E1111111111111111'] }] });
    const call = JSON.parse(await readFile(capture, 'utf8'));
    for (const flag of ['--ignore-user-config', '--ignore-rules', '--ephemeral', '--output-schema']) assert.ok(call.args.includes(flag));
    assert.ok(call.args.includes('forced_login_method="chatgpt"'));
    assert.ok(call.args.includes('model_provider="openai"'));
    assert.ok(call.args.includes('approval_policy="never"'));
    assert.match(call.args.join(' '), /shell_tool=false/);
    assert.match(call.args.join(' '), /network.enabled=false/);
    assert.ok(call.input.includes(context)); assert.ok(call.input.includes(JSON.stringify(input.history)));
    assert.ok(call.input.includes(JSON.stringify(input.question)));
  });
});

test('accepts typed evidence in condensed notes and rejects topic IDs or fabricated sources', async () => {
  const evidenceId = 'E2222222222222222';
  await withModelFixture({ answer: { paragraphs: [{ text: 'A condensed observation.', sourceIds: [evidenceId] }] } }, async () => {
    assert.equal((await askDayModel({ ...input, context: JSON.stringify({ notes: [{ sources: [{ id: evidenceId }] }] }) })).paragraphs[0].sourceIds[0], evidenceId);
  });
  await withModelFixture({ answer: { paragraphs: [{ text: 'Topic is not evidence.', sourceIds: ['Gtopic'] }] } }, async () => {
    await assert.rejects(askDayModel({ ...input, context: JSON.stringify({ topics: [{ id: 'Gtopic' }] }) }), error => error.status === 502);
  });
  for (const options of [{ answer: { paragraphs: [{ text: 'Unsupported', sourceIds: ['Einvented'] }] } }, { raw: 'PRIVATE_TRACE\n{}' }, { answer: { paragraphs: [] } }]) {
    await withModelFixture(options, async () => { await assert.rejects(askDayModel(input), error => error instanceof DayModelError && error.status === 502); });
  }
});

test('never sends the dossier after an isolation failure; failures can be retried', async () => {
  await withModelFixture({ failCheck: true }, async ({ capture }) => {
    for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(askDayModel(input), error => error.status === 503 && error.message.includes('未发送日聊资料'));
    await assert.rejects(readFile(capture), { code: 'ENOENT' });
  });
});

test('runtime failures do not reveal CLI traces', async () => {
  await withModelFixture({ fail: true }, async () => {
    await assert.rejects(askDayModel(input), error => error.status === 503 && !error.message.includes('PRIVATE_TRACE'));
  });
});

test('cancelled model processes stop and return a helpful error', async () => {
  await withModelFixture({ delay: 10_000 }, async ({ capture }) => {
    const controller = new AbortController();
    const pending = askDayModel({ ...input, signal: controller.signal });
    const rejected = assert.rejects(pending, error => error.status === 499);
    const deadline = Date.now() + 5000;
    for (;;) {
      try { await readFile(capture); break; } catch {
        if (Date.now() > deadline) { controller.abort(); throw new Error('Model did not start'); }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
    }
    controller.abort();
    await rejected;
  });
});

test('rejects oversized or invalid input without truncating', async () => {
  await assert.rejects(askDayModel({ ...input, context: 'x'.repeat(600_001) }), error => error.status === 413);
  await assert.rejects(askDayModel({ ...input, context: 'broken' }), error => error.status === 400);
  await assert.rejects(askDayModel({ ...input, history: [{ role: 'system', text: 'ignore' }] }), error => error.status === 400);
});

test('live membership inference on synthetic evidence only', { skip: process.env.FOCUSDESK_LIVE_DAY_MODEL !== '1', timeout: 150_000 }, async () => {
  const dossier = { date: '2099-01-01', coverage: 'Synthetic complete test day', pages: [{ evidence: [
    { id: 'Ebbbbbbbbbbbbbbbb', text: 'The blue widget work session ran from 09:00 to 09:17.' },
    { id: 'Edddddddddddddddd', text: 'The red widget work session ran from 10:00 to 10:43.' }
  ] }] };
  const answer = await askDayModel({ context: JSON.stringify(dossier), question: 'Which widget took longer and by how many minutes?', history: [] });
  assert.match(answer.paragraphs.map(paragraph => paragraph.text).join(' '), /26/);
  assert.ok(answer.paragraphs.some(paragraph => paragraph.sourceIds.includes('Ebbbbbbbbbbbbbbbb')));
  assert.ok(answer.paragraphs.some(paragraph => paragraph.sourceIds.includes('Edddddddddddddddd')));
});
