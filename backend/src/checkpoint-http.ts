import type { IncomingMessage, ServerResponse } from 'node:http';
import { isLocalRequest, checkWritePolicy, readUpdateBody, WriteRequestError } from './write-policy.ts';
import { CheckpointError, createCheckpointStore } from './checkpoint-store.ts';
import type { DailyOverview } from '../../contracts/daily-overview.ts';
import { aiAttributionKeys, checkpointAttributionKey, projectCheckpointAttributions, rememberCapturedCheckpoint, resolveCheckpointAttributions, type AttributionState, type AttributionStore } from './activity-attribution.ts';
import { resolveCodexConversations } from './codex-conversations.ts';
import type { AiSession } from '../../contracts/focus-review.ts';
import type { ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';

export function privateJson(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}
export function checkPrivateRequest(request: IncomingMessage) {
  const { origin, host } = request.headers;
  if (!isLocalRequest(request.socket.remoteAddress, host) || (origin && origin !== 'http://' + host) || request.headers['sec-fetch-site'] === 'cross-site') {
    throw new WriteRequestError(403, 'LOCAL_ONLY', '请在本机 FocusDesk 面板打开。');
  }
}
export async function privateInput(request: IncomingMessage, maxBytes = 16 * 1024) {
  checkWritePolicy(request.socket.remoteAddress, request.headers.host, request.headers.origin, request.headers['content-type']);
  let input;
  try { input = JSON.parse(await readUpdateBody(request, 8_000, maxBytes)); }
  catch (error) {
    if (error instanceof WriteRequestError) throw error;
    throw new WriteRequestError(400, 'INVALID_JSON', '请求格式无效。');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WriteRequestError(400, 'INVALID_JSON', '请求格式无效。');
  return input;
}
/** Always acquire attribution protection before entering the store queue. Both capture and POST use this path. */
export async function saveCheckpoint(store:ReturnType<typeof createCheckpointStore>, input:ScreenCheckpoint,
  load:()=>Promise<DailyOverview>, attribution?:AttributionStore, readPinned:()=>Promise<string|null> = async()=>null,
  signal?:AbortSignal) {
  const tasks=(await load()).tasks;
  if (input.taskId && !tasks.some(t=>t.id===input.taskId)) throw new CheckpointError(409,'所选任务已移除，请重新选择。');
  const run=async(protectedIds:Set<string>,edits:AttributionState)=>{
    const pinned=await readPinned();
    await store.add(input,signal,{protectedIds,pinned,tasks,project:rows=>projectCheckpointAttributions(rows,tasks,edits)});
  };
  if (attribution) await attribution.withProtectedCheckpoints(run);else await run(new Set(),new Map());
  // This acquires attribution's queue, so it must happen after the protected transaction releases it.
  if (attribution) await rememberCapturedCheckpoint(input,tasks,attribution);
}

export function createCheckpointHttp(store: ReturnType<typeof createCheckpointStore>, load: () => Promise<DailyOverview>,
  attribution?:AttributionStore, readPinned:()=>Promise<string|null> = async()=>null) {
  async function archive(preview:boolean, key?:unknown) {
    const run = async (protectedIds:Set<string>, edits:AttributionState) => {
      const [pinned,overview] = await Promise.all([readPinned(),load()]);
      const project = (rows:readonly ScreenCheckpoint[]) => projectCheckpointAttributions(rows,overview.tasks,edits);
      if (preview) return store.previewArchive(protectedIds,pinned,overview.tasks,project);
      await store.archive(key,protectedIds,pinned,overview.tasks,project);
      return {saved:true};
    };
    return attribution ? attribution.withProtectedCheckpoints(run) : run(new Set(),new Map());
  }
  return async (request: IncomingMessage, response: ServerResponse) => {
    try {
      checkPrivateRequest(request);
      if (request.method === 'GET') {
        const query = new URL(request.url!, 'http://localhost').searchParams;
        if (query.get('archive')==='preview') { privateJson(response,200,await archive(true)); return; }
        const limit = Number(query.get('limit') ?? 12);
        if (!Number.isSafeInteger(limit) || limit < 1) throw new CheckpointError(400, '记录条数无效。');
        const [state, tasks] = await Promise.all([store.history(), load().then(overview => overview.tasks, () => [])]);
        const latest = (await resolveCheckpointAttributions(state.records,tasks,attribution)).sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
        privateJson(response, 200, { records: latest.slice(0, limit), capacity:state.capacity, ...(latest.length > limit ? {hasMore: true} : {}) });
        return;
      }
      if (!['POST','PATCH','DELETE'].includes(request.method ?? '')) { response.setHeader('Allow', 'GET, POST, PATCH, DELETE'); privateJson(response, 405, { error: '不支持此操作。' }); return; }
      const input = await privateInput(request);
      if (request.method==='POST' && input.action==='archive') { privateJson(response,200,await archive(false,input.key)); return; }
      if (request.method === 'DELETE') {
        if (attribution && typeof input.id === 'string') await attribution.removeCheckpoint(input.id,()=>store.remove(input.id));
        else await store.remove(input.id);
      }
      else if (request.method === 'PATCH') {
        const tasks = (await load()).tasks;
        const edits = await attribution?.read() ?? new Map();
        await store.confirmReading(input.id,input.readingSection,tasks,row=>projectCheckpointAttributions([row],tasks,edits)[0]);
      }
      else {
        await saveCheckpoint(store,input,load,attribution,readPinned);
      }
      privateJson(response, 200, { saved: true });
    } catch (error) {
      response.setHeader('Connection', 'close');
      if (error instanceof CheckpointError || error instanceof WriteRequestError) privateJson(response, error.status, { error: error.message });
      else privateJson(response, 503, { error: '本机记录暂时不可用，请稍后重试。' });
    }
  };
}

export function createAttributionHttp(store:ReturnType<typeof createCheckpointStore>, attribution:AttributionStore,
  load:()=>Promise<DailyOverview>, readAi:()=>Promise<AiSession[]>) {
  return async (request:IncomingMessage,response:ServerResponse) => {
    try {
      checkPrivateRequest(request);
      if (request.method !== 'PATCH') {
        response.setHeader('Allow','PATCH'); privateJson(response,405,{error:'不支持此操作。'}); return;
      }
      const input = await privateInput(request);
      const result = await attribution.change(input, async (target,taskId) => {
        if (taskId && !(await load()).tasks.some(t => t.id === taskId)) throw new CheckpointError(409,'所选任务已移除，请重新选择。');
        if (target.kind === 'ai') return aiAttributionKeys(target,await resolveCodexConversations(await readAi()));
        if (!(await store.read()).records.some(r => r.id === target.id)) throw new CheckpointError(409,'这条活动已移除，请刷新。');
        return [checkpointAttributionKey(target.id)];
      });
      privateJson(response,200,result);
    } catch (error) {
      if (error instanceof CheckpointError || error instanceof WriteRequestError) privateJson(response,error.status,{error:error.message});
      else privateJson(response,503,{error:'活动归属暂时不可用。'});
    }
  };
}
