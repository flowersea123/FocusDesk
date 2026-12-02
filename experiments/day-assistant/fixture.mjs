import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoServer } from '../../backend/src/service.ts';
import { createCheckpointStore } from '../../backend/src/checkpoint-store.ts';
import { createFocusReview } from '../../backend/src/focus-review.ts';

export const fiction = JSON.parse(await readFile(new URL('./fiction.json', import.meta.url), 'utf8'));

/** Everything served by this loopback-only Hub comes from the frozen fiction. */
export async function openFictionHub({ model, now = fiction.now, distPath } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'focusdesk-fiction-day-'));
  const dataPath = path.join(dir, 'tasks.json');
  let server;
  async function close() {
    try {
      if (server?.listening) {
        await server.stopRecording();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    } finally { await rm(dir, { recursive:true, force:true }); }
  }
  try {
    const overview = {date:fiction.date, timezone:fiction.timezone, tasks:fiction.tasks};
    await writeFile(dataPath, JSON.stringify(overview), {mode:0o600});
    const notes = createCheckpointStore(dataPath);
    for (const [index, {at, ...note}] of fiction.notes.entries()) {
      await notes.add({
        id:'11111111-2222-3333-4444-' + String(index + 1).padStart(12, '0'),
        capturedAt:new Date(at).toISOString(), taskId:null, nextStep:'', progress:null, ...note,
      });
    }
    const journal = createFocusReview(dataPath, {now:() => Date.parse(fiction.notes[0].at)});
    await journal.observe({...overview, focus:null});
    const span = fiction.foreground;
    await journal.recordAppSpan(span.app, Date.parse(span.from), Date.parse(span.to));
    const gap = fiction.gap;
    await journal.recordCaptureGap(gap.reason, Date.parse(gap.from), Date.parse(gap.to));
    await journal.flushAppSpans();

    for (const turn of fiction.aiTurns) {
      const common = {appName:'虚构对话', title:'展览交接', runId:turn.id, userExcerpt:turn.question,
        conversationId:'fiction-' + turn.id, conversationTurnId:'turn-1'};
      const start = Date.parse(turn.from), end = Date.parse(turn.to);
      await journal.aiActivity.record([{...common, at:start, state:'running'}], start, start);
      await journal.aiActivity.record([{...common, at:end, state:'finished', assistantExcerpt:turn.answer}], start, end);
    }
    server = createDemoServer({
      dataPath, distPath:distPath ?? fileURLToPath(new URL('../../frontend/dist', import.meta.url)), now:() => Date.parse(now),
      recorderDriver:{ support:async () => ({supported:false, message:'此示例未启用屏幕采集。'}), open:async () => { throw Error('未启用屏幕采集'); } },
      aiSourceFactory:() => ({poll:async () => []}), ...(model && {dayAssistantModel:model}),
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function ask(question, {date=fiction.date, history=[]} = {}) {
      const response = await fetch(origin + '/api/v1/day-assistant', {
        method:'POST', headers:{origin, 'Content-Type':'application/json'},
        body:JSON.stringify({date, question, history}),
      });
      return {status:response.status, body:await response.json()};
    }
    async function day(date=fiction.date) {
      const response = await fetch(origin + '/api/v1/day-assistant?date=' + encodeURIComponent(date));
      if (!response.ok) throw Error('读取虚构日材料失败（HTTP ' + response.status + '）。');
      return response.json();
    }
    return {origin, ask, day, close};
  } catch (error) {
    await close();
    throw error;
  }
}
