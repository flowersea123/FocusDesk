import { createActivityAttribution, resolveCheckpointAttributions, resolveAiAttributions } from './activity-attribution.ts';
import { resolveCodexConversations } from './codex-conversations.ts';
import { attributeStudyDiscussions } from './study-discussions.ts';
import { deviceTaskLabel } from '../../contracts/device-task-label.ts';
import { createHash } from 'node:crypto';
import { createFocusReview } from './focus-review.ts';
import { createAiActivitySources } from './ai-activity-sources.ts';
import { monitorAiActivity } from './ai-activity.ts';
import type { AiActivitySource } from './ai-activity-types.ts';
import { createReviewHttp } from './focus-review-http.ts';
import { projectStatus } from '../../contracts/project-progress.ts';
import type { DayModel } from './day-assistant-model.ts';
import { createDayConversations } from './day-assistant-conversations.ts';
import { createDayModelSettings } from './day-model-settings.ts';
import type {MemberIdentityProbe} from './member-identity.ts';
import { createCodexHandoff, createCodexHandoffHttp } from './codex-handoff.ts';
import { createToolLookup, createToolLookupHttp } from './tool-lookup.ts';
import { createStorylineSemantics } from './storyline-semantics.ts';
import { createExcerptSubjects } from './excerpt-subjects.ts';
import { createConversationSummaries } from './conversation-summary.ts';
import { createProjectProgress } from './project-progress.ts';
import { createServer, type ServerResponse } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createOverviewLoader, FocusActiveError, RevisionConflictError, SourceError } from './overview-loader.ts';
import { MAX_OVERVIEW_BYTES, OverviewValidationError, type DailyOverview } from '../../contracts/daily-overview.ts';
import { parseTaskUpdateText } from '../../contracts/task-update.ts';
import { parseFocusUpdateText } from '../../contracts/focus-update.ts';
import { parseWorkStateUpdateText } from '../../contracts/work-state.ts';
import { parseAISuggestionUpdateText } from '../../contracts/ai-suggestion.ts';
import { buildDisplaySnapshot, buildProjectDisplay } from '../../contracts/display-snapshot.ts';
import { checkWritePolicy, isLocalRequest, isLoopback, readUpdateBody, WriteRequestError } from './write-policy.ts';
import { getServerInfo } from './network-info.ts';
import { createDisplayAppearance } from './display-appearance.ts';
import { availableMailPage, builtInMailPreview, packagedOutlook } from './mail-launch.ts';
import { fileURLToPath } from 'node:url';
import type {ScreenCheckpoint} from '../../contracts/screen-checkpoint.ts';
import { createCheckpointStore } from './checkpoint-store.ts';
import { checkPrivateRequest, createAttributionHttp, createCheckpointHttp, saveCheckpoint, privateInput, privateJson } from './checkpoint-http.ts';
import { calendarDay, CalendarError } from '../../contracts/calendar.ts';
import { createScreenObservationService } from './screen-observation.ts';
import { createForegroundRecorder, type RecorderOptions } from './foreground-recorder.ts';
import { createCapturePreferences } from './recorder-preferences.ts';
import { createPaperReaderHttp } from './paper-reader-http.ts';
import { createRecorderHttp } from './recorder-http.ts';
import { expandsPaperTitle, knownPaperTitle } from './arxiv-paper.ts';
import { isGenericPaperTask, paperVisitCandidates } from './reading-attribution.ts';
import { matchDocumentTask } from './study-material.ts';

/** Older firmware reads the task DTO directly and can only draw ASCII. */
function deviceOverview(overview: DailyOverview) {
  const tasks = overview.tasks.map(task => ({
    id:task.id, title:deviceTaskLabel(task), status:task.status, due_at:task.due_at,
  }));
  const device = {...overview, tasks};
  if (Buffer.byteLength(JSON.stringify(device)) > MAX_OVERVIEW_BYTES) {
    for (const [i,task] of tasks.entries()) {
      if (!overview.tasks[i].device_title && Buffer.byteLength(JSON.stringify(task.title)) > Buffer.byteLength(JSON.stringify(overview.tasks[i].title))) task.title = String(i+1);
    }
  }
  return device;
}

const API_PATH = '/api/v1/daily-overview';
const UPDATE_PATH = `${API_PATH}/tasks`;
const FOCUS_PATH = `${API_PATH}/focus`;
const WORK_STATE_PATH = `${API_PATH}/work-state`;
const AI_SUGGESTION_PATH = `${API_PATH}/ai-suggestion`;
const DISPLAY_PATH = '/api/v1/display-snapshot';
const CONNECT_PAGE = fileURLToPath(new URL('../public/connect.html', import.meta.url));
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf',
  '.wasm': 'application/wasm', '.icc': 'application/octet-stream',
  '.zip': 'application/zip', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

function send(response: ServerResponse, status: number, body: string | Buffer, type: string, head: boolean) {
  response.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(head ? undefined : body);
}

function json(response: ServerResponse, status: number, code: string, message: string, head: boolean) {
  send(response, status, JSON.stringify({ error: { code, message } }), 'application/json; charset=utf-8', head);
}

function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

type RecorderDriver = Pick<RecorderOptions, 'support' | 'open' | 'pollMs' | 'samePageMs' | 'storageRetryMs'>;
export function createDemoServer({ dataPath, distPath, writeTimeoutMs = 5_000, now, loader: sharedLoader, recorderDriver, aiSourceFactory, aiPollMs, dayAssistantModel, memberIdentity }: {
  dataPath: string; distPath: string; writeTimeoutMs?: number; now?: () => number;
  loader?: ReturnType<typeof createOverviewLoader>; recorderDriver?: RecorderDriver;
  aiSourceFactory?: (signal: AbortSignal) => AiActivitySource; aiPollMs?: number;
  dayAssistantModel?: DayModel;
  memberIdentity?:MemberIdentityProbe;
}) {
  const loader = sharedLoader ?? createOverviewLoader(dataPath, { now });
  const root = path.resolve(distPath);
  const displayAppearance = createDisplayAppearance(dataPath);
  const checkpoints = createCheckpointStore(dataPath);
  const attribution = createActivityAttribution(dataPath);
  const checkpointHttp = createCheckpointHttp(checkpoints, () => loader.load(), attribution, () => projects.pinnedTaskId());
  const reviews = createFocusReview(dataPath, { now });
  const aiSources = createAiActivitySources({ now });
  // Closing the Hub also releases in-flight local inference and any queued summary fetch.
  const lifetime = new AbortController();
  const mailPreview = builtInMailPreview(lifetime.signal);
  const outlook = packagedOutlook(lifetime.signal);
  const codexHandoffHttp = createCodexHandoffHttp(createCodexHandoff({signal:lifetime.signal}));
  const toolLookupHttp = createToolLookupHttp(createToolLookup({signal:lifetime.signal}));
  const backgroundFetch:typeof fetch = (url, init) => fetch(url, {...init, signal:init?.signal
    ? AbortSignal.any([lifetime.signal,init.signal]) : lifetime.signal});
  const summarizeChats = createConversationSummaries({fetcher:backgroundFetch});
  const excerptSubjects = createExcerptSubjects({fetcher:backgroundFetch, canInfer:() => !screenObservation.isBusy()});
  const reviewHttp = createReviewHttp(reviews, checkpoints, () => loader.load(), attribution, now, summarizeChats,
    createStorylineSemantics({fetcher:backgroundFetch}), {
      model:dayAssistantModel, models:createDayModelSettings(dataPath,dayAssistantModel,memberIdentity), conversations:createDayConversations(dataPath), signal:lifetime.signal,
      async taskContext(overview, records) {
        const [config, calendar] = await Promise.all([projects.readConfig(), loader.readCalendar()]);
        return {projects:overview.tasks.map(task => projectStatus(task,config.plans.find(plan => plan.taskId === task.id),records)), calendar:calendar.entries};
      },
    }, excerptSubjects);
  const attributionHttp = createAttributionHttp(checkpoints,attribution,() => loader.load(),() => {
    const at = (now ?? Date.now)();
    return reviews.aiActivity.read(0,at,at);
  });
  let reviewUnavailable = false;
  async function observe(overview: DailyOverview, cause: 'start' | 'stop' | 'snapshot' = 'snapshot') {
    try {
      await reviews.observe(overview, cause);
      reviewUnavailable = false;
    } catch {
      // A review history write can fail after a successful task update.
      if (!reviewUnavailable) console.warn('FocusDesk could not update the focus review history.');
      reviewUnavailable = true;
    }
  }
  const projects = createProjectProgress(dataPath, checkpoints, () => loader.load(), () => loader.readCalendar(), now, reviews.aiActivity.read, attribution, summarizeChats);
  async function rememberNewTurns(at:number) {
    const overview = await loader.load();
    const recent = await reviews.aiActivity.read(at - 86_400_000,at + 1,at);
    if (!recent.length) return;
    const records = await resolveCheckpointAttributions((await checkpoints.read()).records,overview.tasks,attribution);
    const sessions = attributeStudyDiscussions(await resolveCodexConversations(recent),overview.tasks,records);
    await resolveAiAttributions(sessions,overview.tasks,attribution);
  }
  async function confirmedReadingRecords() {
    const {records} = await checkpoints.read();
    const projected = await resolveCheckpointAttributions(records,(await loader.load()).tasks,attribution);
    return projected.filter(row => row.taskId && row.readingDocument && (row.source !== 'automatic' || row.attribution?.manual));
  }
  const normalizeTitle = (title: string) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const screenObservation = createScreenObservationService({
    getTasks: async () => (await loader.load()).tasks,
    getFocusTaskId: async () => (await loader.load()).focus?.task_id ?? null,
    getKnownDocuments: async taskId => [...new Set((await confirmedReadingRecords()).flatMap(row => row.taskId === taskId ? [row.readingDocument!] : []))],
    getDocumentOwners: async title => {
      const key = normalizeTitle(title);
      const records = await confirmedReadingRecords();
      return records.flatMap(r => normalizeTitle(r.readingDocument!) === key ? [r.taskId!] : []);
    },
  });
  const platform = process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'other';
  const driver = () => platform === 'darwin' ? import('./foreground-mac/adapter.ts') : import('./foreground-platform/index.ts');
  const captureSnapshots=new WeakMap<ScreenCheckpoint,DailyOverview>();
  const recorder = createForegroundRecorder({
    platform, preferences:createCapturePreferences(dataPath),
    support: async () => (await driver()).foregroundSupport(),
    open: async options => (await driver()).openForegroundCapture(options),
    ...recorderDriver,
    readVisibleReply: aiSources.readVisibleReply, observeVisibleReply: screenObservation.visibleReply,
    monitorAi: (signal,mode) => monitorAiActivity(aiSourceFactory ? aiSourceFactory(signal) : aiSources.open(signal,mode), reviews.aiActivity, signal, now, aiPollMs, rememberNewTurns),
    now, recordAppSpan: reviews.recordAppSpan, recordCaptureGap: reviews.recordCaptureGap, flushAppSpans: reviews.flushAppSpans,
    analyze: screenObservation.foreground,
    readWebDocument: platform === 'darwin' || platform === 'win32' ? async (frame, signal) =>
      (await import('./foreground-mac/web-document.ts')).readWebDocument(frame, signal) : undefined,
    identifyDocument: async document => {
      const overview = await loader.load();
      return matchDocumentTask(overview.tasks,document)?.id ?? null;
    },
    identifyPaper: async (paper, preferredTask, reference) => {
      const saved = !paper.title || /…|\.{3}/u.test(paper.title) ? knownPaperTitle((await checkpoints.read()).records,paper.id) : undefined;
      const title = paper.title && !expandsPaperTitle(paper.title,saved) ? paper.title : saved;
      const overview = await loader.load();
      const pending = overview.tasks.filter(task => task.status === 'todo');
      const candidates = paperVisitCandidates({title,id:paper.id},pending);
      if (reference && title && candidates.every(isGenericPaperTask)) {
        const owners = await screenObservation.publicPaperOwners(paper.id,title,reference.abstract,pending,reference.signal);
        if (owners.length) return {title,taskId:owners.length === 1 ? owners[0] : null,ambiguous:owners.length > 1};
      }
      const owner = candidates.length === 1 ? candidates[0] :
        candidates.find(task => task.id === (preferredTask ?? (reference ? undefined : overview.focus?.task_id)));
      return {title,taskId:owner?.id ?? null,ambiguous:!owner && candidates.length > 1};
    },
    save: async (record, signal) => {
      let captured=captureSnapshots.get(record);
      const first=!captured;
      if (!captured) {captured=await loader.load();captureSnapshots.set(record,captured);}
      const tasks=captured.tasks;
      if (first && record.taskId && !tasks.some(task => task.id === record.taskId && task.status === 'todo')) {
        record.taskId = null;
        record.progress = null;
        record.completedParts = [];
        delete record.readingSection;
        delete record.readingDocument;
        delete record.readingPosition;
      }
      await saveCheckpoint(checkpoints,record,async()=>captured!,attribution,()=>projects.pinnedTaskId(),signal);
    },
  });
  const recorderHttp = createRecorderHttp(recorder, async id => (await loader.load()).tasks.some(t => t.id === id && t.status === 'todo'));
  const paperReaderHttp = createPaperReaderHttp(recorder.recordReaderPage);
  const server = createServer(async (request, response) => {
    const head = request.method === 'HEAD';
    try {
      let pathname: string;
      try {
        pathname = decodeURIComponent((request.url ?? '/').split('?')[0]);
      } catch {
        json(response, 400, 'INVALID_PATH', 'Malformed request path.', head);
        return;
      }
      const segments = pathname.split('/');
      if (!pathname.startsWith('/') || /[\\\x00-\x1f:]/.test(pathname) || segments.some(part => part === '..' || (part.startsWith('.') && part !== ''))) {
        json(response, 403, 'FORBIDDEN_PATH', 'Path is not available.', head);
        return;
      }
      if (pathname === '/api/v1/display-appearance') { await displayAppearance.handle(request, response); return; }
      if (pathname.startsWith('/api/v1/paper-reader/')) { await paperReaderHttp(request,response,pathname.slice('/api/v1/paper-reader/'.length)); return; }
      if (pathname === '/api/v1/ai-browser') { await aiSources.handle(request, response); return; }
      if (pathname === '/api/v1/calendar') {
        try {
          checkPrivateRequest(request);
          if (request.method === 'GET') privateJson(response,200,await loader.readCalendar());
          else if (request.method === 'PUT' || request.method === 'DELETE')
            privateJson(response,200,await loader.updateCalendar(request.method,await privateInput(request)));
          else { response.setHeader('Allow','GET, PUT, DELETE'); privateJson(response,405,{error:'不支持此日历操作。'}); }
        } catch (error) {
          response.setHeader('Connection','close');
          if (error instanceof CalendarError || error instanceof WriteRequestError) privateJson(response,error.status,{error:error.message});
          else if (error instanceof RevisionConflictError) privateJson(response,409,{error:'任务清单已更新，请重试。'});
          else privateJson(response,503,{error:'本机日历暂时不可用。'});
        }
        return;
      }
      if (pathname === '/api/v1/focus-review/codex-handoff') { await codexHandoffHttp(request, response); return; }
      if (pathname === '/api/v1/focus-review/tool-lookup') { await toolLookupHttp(request, response); return; }
      if (['/api/v1/focus-review', '/api/v1/focus-review/experiment', '/api/v1/focus-review/synthesis', '/api/v1/day-assistant',
        '/api/v1/day-assistant/models','/api/v1/day-assistant/models/test','/api/v1/day-assistant/conversation'].includes(pathname)) {
        await reviewHttp(request, response);
        return;
      }
      if (pathname === '/api/v1/project-progress') { await projects.handle(request, response); return; }
      if (pathname === '/api/v1/recorder') { await recorderHttp(request, response); return; }
      if (pathname === '/api/v1/screen-observation') { await screenObservation.handle(request, response); return; }
      if (pathname === '/api/v1/activity-attribution') { await attributionHttp(request, response); return; }
      if (pathname === '/api/v1/checkpoints') { await checkpointHttp(request, response); return; }
      if (pathname === UPDATE_PATH || pathname === FOCUS_PATH || pathname === WORK_STATE_PATH || pathname === AI_SUGGESTION_PATH) {
        const focus = pathname === FOCUS_PATH;
        const workState = pathname === WORK_STATE_PATH;
        const aiSuggestion = pathname === AI_SUGGESTION_PATH;
        if (request.method !== 'PUT') {
          response.setHeader('Allow', 'PUT');
          json(response, 405, 'METHOD_NOT_ALLOWED', 'Only PUT is supported for updates.', head);
          return;
        }
        try {
          checkWritePolicy(request.socket.remoteAddress, request.headers.host, request.headers.origin, request.headers['content-type']);
          const body = await readUpdateBody(request, writeTimeoutMs);
          let overview;
          let cause: 'start' | 'stop' | 'snapshot' = 'snapshot';
          if (aiSuggestion) overview = await loader.updateAISuggestion(parseAISuggestionUpdateText(body));
          else if (workState) overview = await loader.updateWorkState(parseWorkStateUpdateText(body));
          else if (focus) {
            const input = parseFocusUpdateText(body);
            cause = input.action;
            overview = await loader.updateFocus(input);
          }
          else overview = await loader.update(parseTaskUpdateText(body));
          await observe(overview, cause);
          send(response, 200, JSON.stringify(overview), 'application/json; charset=utf-8', false);
        } catch (error) {
          // Rejected uploads need not be drained; close after the error so an
          // unfinished/oversized request cannot hold a keep-alive connection.
          response.setHeader('Connection', 'close');
          if (error instanceof WriteRequestError) json(response, error.status, error.code, error.message, false);
          else if (error instanceof CalendarError) json(response, error.status, 'CALENDAR_CONFLICT', error.message, false);
          else if (error instanceof OverviewValidationError) json(response, 400, aiSuggestion ? 'INVALID_AI_SUGGESTION' : workState ? 'INVALID_WORK_STATE_UPDATE' : focus ? 'INVALID_FOCUS_UPDATE' : 'INVALID_TASK_UPDATE', error.message, false);
          else if (error instanceof FocusActiveError) json(response, 409, 'FOCUS_ALREADY_ACTIVE', error.message, false);
          else if (error instanceof RevisionConflictError) json(response, 409, 'REVISION_CONFLICT', error.message, false);
          else if (error instanceof SourceError) json(response, 503, error.code, error.message, false);
          else json(response, 500, 'INTERNAL_ERROR', 'Tasks could not be saved.', false);
        }
        return;
      }
      if (pathname === '/mail/connect' && request.method === 'POST') {
        try {
          const page = await outlook.submit(request);
          response.writeHead(303, { Location:page, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' });
          response.end();
        } catch (error) {
          response.setHeader('Connection','close');
          if (error instanceof WriteRequestError) json(response,error.status,error.code,error.message,false);
          else send(response,503,'邮箱连接组件启动失败。请检查是否已有另一份组件正在运行，然后返回上一页重试。','text/plain; charset=utf-8',false);
        }
        return;
      }
      if (request.method !== 'GET' && !head) {
        response.setHeader('Allow', 'GET, HEAD');
        json(response, 405, 'METHOD_NOT_ALLOWED', 'Only GET and HEAD are supported.', head);
        return;
      }
      if (pathname === '/api/v1/server-info') {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Server not listening on TCP');
        send(response, 200, JSON.stringify(getServerInfo(address.address, address.port)), 'application/json; charset=utf-8', head);
        return;
      }
      if (pathname === '/connect') {
        send(response, 200, await readFile(CONNECT_PAGE), 'text/html; charset=utf-8', head);
        return;
      }
      if (pathname === '/mail' || pathname === '/mail/preview' || pathname === '/mail/connect') {
        if (!isLocalRequest(request.socket.remoteAddress, request.headers.host)) {
          json(response, 403, 'LOCAL_ONLY', '请在运行 FocusDesk 的电脑上打开邮件组件。', head);
          return;
        }
        const installed = pathname !== '/mail/preview' && await outlook.installed();
        let page: string | null | undefined;
        if (installed) page = await outlook.current()?.catch(() => undefined);
        else if (pathname !== '/mail/preview') page = await availableMailPage();
        if (!page && installed && pathname === '/mail/connect') {
          // Browsers also check form-action on the 303 to the installed mailbox's own port.
          const destinations = ["'self'", outlook.origin].filter(Boolean).join(' ');
          response.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action ${destinations}; frame-ancestors 'none'; base-uri 'none'`);
          send(response,200,await readFile(new URL('../public/mail-start.html', import.meta.url)), 'text/html; charset=utf-8',head);
          return;
        }
        if (!page && pathname !== '/mail/connect' && request.socket.localPort !== undefined) {
          page = await mailPreview(request.socket.localPort, request.socket.localAddress).catch(() => null);
        }
        if (page) {
          response.writeHead(302, { Location: page, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
          response.end();
        } else {
          send(response, 503, await readFile(new URL('../public/mail-unavailable.html', import.meta.url)), 'text/html; charset=utf-8', head);
        }
        return;
      }
      if (pathname === API_PATH || pathname === DISPLAY_PATH) {
        try {
          const overview = await loader.load();
          await observe(overview);
          let payload;
          if (pathname === DISPLAY_PATH) {
            const project = await projects.pinned(overview);
            if (project) {
              const snapshot = buildProjectDisplay(project, '');
              // Reading positions may change while all visible device pixels remain the same.
              snapshot.revision = 'project:' + createHash('sha256')
                .update(snapshot.layout_version).update(JSON.stringify(snapshot.commands)).digest('hex');
              payload = snapshot;
            } else {
              const date = calendarDay((now ?? Date.now)(), overview.timezone);
              const revision = createHash('sha256').update(date).update(overview.revision).digest('hex');
              const supportsMascots = new URLSearchParams(request.url?.split('?')[1]).get('mascots') === '1';
              const mascot = supportsMascots ? await displayAppearance.read().catch(() => null) : null;
              payload = buildDisplaySnapshot({ ...overview, date, revision }, mascot);
            }
          } else {
            const view = new URLSearchParams(request.url?.split('?')[1]).get('view');
            const legacyDevice = view === 'device' || (view !== 'workspace' && !isLoopback(request.socket.remoteAddress));
            payload = legacyDevice ? deviceOverview(overview) : overview;
          }
          const body = JSON.stringify(payload);
          if (Buffer.byteLength(body) > MAX_OVERVIEW_BYTES) throw new SourceError('DISPLAY_SNAPSHOT_TOO_LARGE', 'Display snapshot exceeds the response limit.');
          send(response, 200, body, 'application/json; charset=utf-8', head);
        } catch (error) {
          if (error instanceof CalendarError) json(response, error.status, 'CALENDAR_UNAVAILABLE', error.message, head);
          else if (error instanceof SourceError) json(response, 503, error.code, error.message, head);
          else json(response, 500, 'INTERNAL_ERROR', 'Overview could not be produced.', head);
        }
        return;
      }
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        json(response, 404, 'NOT_FOUND', 'API endpoint not found.', head);
        return;
      }
      const appPage = pathname === '/' || pathname === '/simulator' || pathname === '/simulator/';
      const target = path.resolve(root, appPage ? 'index.html' : `.${pathname}`);
      const type = mime[path.extname(target).toLowerCase()];
      if (!within(root, target) || !type) {
        json(response, 404, 'NOT_FOUND', 'Static resource not found.', head);
        return;
      }
      try {
        const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
        if (!within(realRoot, realTarget) || !(await stat(realTarget)).isFile()) {
          json(response, 403, 'FORBIDDEN_PATH', 'Path is not available.', head);
          return;
        }
        send(response, 200, await readFile(realTarget), type, head);
      } catch {
        json(response, 404, 'STATIC_NOT_FOUND', 'Build the Dashboard first or check the requested resource.', head);
      }
    } catch {
      if (!response.headersSent) json(response, 500, 'INTERNAL_ERROR', 'Request could not be completed.', head);
      else response.destroy();
    }
  });
  server.once('close', () => { lifetime.abort(); excerptSubjects.close(); void recorder.close(); });
  return Object.assign(server, { stopRecording: recorder.close });
}
