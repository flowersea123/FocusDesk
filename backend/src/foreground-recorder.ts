import type { VisibleReply } from './visible-reply.ts';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { captureAppKey, captureModeFor, isCaptureGapReason, isMaterialEdgeCrop, isNativeConversationApp, type AppCaptureRule, type CaptureGapReason, type CaptureHealth, type CropGeometry, type RecognitionSkipReason, type RecorderStatus } from '../../contracts/foreground-recorder.ts';
import { createCapturePreferences } from './recorder-preferences.ts';
import { PAPER_READER, VISIBLE_DESKTOP, SCREEN_VISIT_EVIDENCE_GAP_MS, desktopExcerptSummary, readerPageSummary, validActivityEvidence, validArxivPaper, validReadingDocument, type ArxivPaper, type ReadingPosition, type ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { expandsPaperTitle, paperInWindow, readerBrowserFamily, type ReaderPage, type ReaderResult } from './arxiv-paper.ts';
import { materialWindowTitle, readingSummary } from './study-material.ts';
import { CheckpointError, CheckpointCapacityError, CheckpointWriteError } from './checkpoint-store.ts';
import { isPrivateVisibleText } from '../../contracts/visible-topic.ts';
import { WriteRequestError } from './write-policy.ts';

export type {CropGeometry} from '../../contracts/foreground-recorder.ts';
export function validCropGeometry(value:unknown): value is CropGeometry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const crop = value as CropGeometry;
  const fields = ['x','y','width','height','windowWidth','windowHeight'] as const;
  if (Object.keys(crop).length !== fields.length || !fields.every(key=>Object.hasOwn(crop,key) &&
    Number.isFinite(crop[key]) && crop[key]>=0 && crop[key]<=100_000)) return false;
  return crop.width>0 && crop.height>0 && crop.x+crop.width<=crop.windowWidth && crop.y+crop.height<=crop.windowHeight &&
    (crop.width<crop.windowWidth || crop.height<crop.windowHeight);
}

export interface ForegroundFrame {
  image: string;
  sourceScope?: 'visible-desktop';
  partial?: true;
  crop?: CropGeometry;
  app: string;
  pageKey: string;
  pageTitle?: string;
  /** Independently verified OS window metadata, never inferred from a crop. */
  windowTitle?: string;
  paper?: ArxivPaper;
  paperTitleContradicted?: true;
  document?: VisibleDocument;
  /** Existing pixels show competing document panes, a menu/chat surface or protected text. */
  documentSurfaceBlocked?: true;
  visibleReply?: VisibleReply;
}
export type VisibleDocument = { title: string; source?: string; section?: string; position?: ReadingPosition; passages?: string[] };
type ObservedPage = Pick<ScreenCheckpoint, 'taskId' | 'summary' | 'nextStep' | 'progress' | 'activityEvidence' | 'completedParts' | 'readingDocument' | 'readingSection' | 'readingPosition'> &
  {matchedReadingLine?: string};
export type AppOnlySample = { kind:'app-only'; app:string; reason:'obscured' | 'policy'; pageKey?:string; windowTitle?:string };
type CaptureGap = { kind:'unavailable'; reason:CaptureGapReason|'window-timeout'; app?:never };
export type CaptureResult = ForegroundFrame | AppOnlySample | CaptureGap | null;
export interface CaptureSession {
  capture(signal: AbortSignal, rules?: readonly AppCaptureRule[]): Promise<CaptureResult>;
  close(): void | Promise<void>;
}
type Support = { supported: boolean; message: string };
export type CaptureEnd = 'user' | 'disconnected' | 'error';
export interface RecorderOptions {
  platform: RecorderStatus['platform'];
  preferences?: ReturnType<typeof createCapturePreferences>;
  support(): Promise<Support>;
  open(options: { signal: AbortSignal; onStop: (reason?: string, cause?: CaptureEnd) => void }): Promise<CaptureSession>;
  analyze(image: string, signal: AbortSignal, targetTaskId?: string,
    context?: {pageTitle?: string; appName?: string; sourceScope?:'visible-desktop'; partial?:true; crop?:CropGeometry; visibleDocument?: VisibleDocument;
      webIdentityChecked?: boolean; screenVisitId?:string; capturedAt?:string},
    onSkip?: (reason:RecognitionSkipReason)=>void): Promise<ObservedPage | null>;
  readWebDocument?(frame: ForegroundFrame, signal: AbortSignal): Promise<VisibleDocument | undefined>;
  identifyDocument?(document: VisibleDocument): Promise<string | null>;
  identifyPaper?(paper: ArxivPaper, preferredTask?: string, reference?:{abstract:string; signal:AbortSignal}): Promise<{title?:string; taskId:string | null; ambiguous?:boolean}>;
  save(record: ScreenCheckpoint, signal: AbortSignal): Promise<void>;
  recordAppSpan?(appName: string, from: number, to: number): Promise<void>;
  recordCaptureGap?(reason: CaptureGapReason, from: number, to: number): Promise<void>;
  flushAppSpans?(): Promise<void>;
  readVisibleReply?(frame: ForegroundFrame, signal: AbortSignal): Promise<VisibleReply | undefined>;
  observeVisibleReply?(reply: VisibleReply, signal: AbortSignal, targetTaskId?: string): Promise<ObservedPage>;
  monitorAi?(signal: AbortSignal, mode: 'screen' | 'ai'): Promise<void>;
  now?: () => number;
  pollMs?: number;
  samePageMs?: number;
  storageRetryMs?:number;
}
type CropRetry = { at?: number; emptyRecheckScheduled?: true };
type Sample = { cropRetry?: CropRetry; rules:readonly AppCaptureRule[]; pageVisit:number; screenVisitId?:string; frame: ForegroundFrame; capturedAt: string; targetTaskId: string | null; generation: number; previousPaper?: ArxivPaper };

function clean(value: string | undefined, limit: number) {
  return Array.from((value ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()).slice(0, limit).join('');
}
/** Match the native caption safety contract; persistence below is more conservative about URLs. */
export function validNativeWindowTitle(value:unknown): value is string {
  return typeof value==='string' && [...value].length<=160 && value===value.trim() &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) && value.length>0 &&
    !/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:password|passcode|api[ _-]?key|access[ _-]?token|密码|密钥|验证码)\s*[:：=]\s*\S+|\b(?:sk-[a-z\d_-]{8,}|gh[pousr]_[a-z\d]{12,}|Bearer\s+\S+)|https?:\/\/\S*[?&#](?:token|secret|password|key|code|email|user)=|\[(?:已隐藏|邮箱|链接)\]/iu.test(value) &&
    !/(?:incognito|private browsing|无痕|隐私浏览|受保护|protected content|\[(?:redacted|已隐藏)\])/iu.test(value);
}
function nativeWindowTitle(sample:{windowTitle?:string;app:string}) {
  const title=sample.windowTitle;
  return validNativeWindowTitle(title) && /\p{L}/u.test(title) && !isPrivateVisibleText(title) && captureAppKey(title)!==captureAppKey(sample.app) &&
    !/^(?:new (?:tab|chat)|untitled|home|新建标签页|新对话|未命名|首页)$/iu.test(title) ? title : undefined;
}
function permittedSample(sample:CaptureResult, rules:readonly AppCaptureRule[]): CaptureResult {
  if (!sample) return null;
  if ('kind' in sample && sample.kind === 'unavailable') return {kind:'unavailable',reason:sample.reason};
  const mode = captureModeFor(sample.app, rules);
  if (mode === 'skip') return null;
  if (mode === 'time-only') return {kind:'app-only', app:sample.app, reason:'policy'};
  if (!('kind' in sample) && sample.sourceScope !== undefined) {
    if (sample.sourceScope !== 'visible-desktop' || sample.partial!==true || !validCropGeometry(sample.crop)) return null;
    if (captureModeFor(VISIBLE_DESKTOP,rules)!=='detail') return {kind:'app-only',app:sample.app,reason:'policy'};
    return {app:sample.app,image:sample.image,pageKey:sample.pageKey,partial:true,crop:sample.crop,sourceScope:'visible-desktop'};
  }
  if ('kind' in sample || !sample.partial) return sample;
  // A visible crop cannot vouch for a title, page number, or browser reply
  // from a part of the original window that may be hidden under an overlay.
  return {app:sample.app, image:sample.image, pageKey:sample.pageKey, partial:true,
    ...(nativeWindowTitle(sample) ? {windowTitle:sample.windowTitle} : {}),
    ...(validCropGeometry(sample.crop) ? {crop:sample.crop} : {})};
}

function captureHealth(sample:CaptureResult, stamp:string, previous?:CaptureHealth): CaptureHealth {
  const app = sample?.app?.trim();
  const kind = !sample ? 'unavailable' : 'kind' in sample ? sample.kind : 'content';
  const reason = sample && 'kind' in sample ? sample.reason : undefined;
  const frameArea = sample && !('kind' in sample) ? !sample.partial ? 'window' : isMaterialEdgeCrop(sample.crop) ? 'edge' : 'crop' : undefined;
  const unchanged = previous && previous.kind === kind && previous.app === (app || undefined) &&
    previous.reason === reason && previous.frameArea === frameArea;
  return {kind, ...(frameArea ? {frameArea} : {}), ...(app ? {app} : {}), ...(reason ? {reason} : {}),
    since:unchanged ? previous.since : stamp, lastContentAt:kind === 'content' ? stamp : previous?.lastContentAt ?? null};
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : '前台页面记录暂时不可用，请重新开始。';
}

export function observedDocument({title, source, section, position, passages}: VisibleDocument, taskId: string | null): ObservedPage {
  const line = passages?.find(text=>!isPrivateVisibleText(text));
  return {taskId, summary:readingSummary(title,(section ? ' · ' + section : '') +
    (position ? '（第 ' + position.page + ' / ' + position.total + ' 页）' : ''),line),
    nextStep:'', progress:null, completedParts:[],
    activityEvidence:{kind:'reading', title, ...(source ? {subject:source} : {}), ...(section ? {section} : {}), ...(position ? {position} : {})},
    ...(taskId && (section || position) ? {readingDocument:title, readingSection:section, readingPosition:position} : {}),
  };
}

export function createForegroundRecorder({ platform, preferences = createCapturePreferences(), support, open, analyze, readWebDocument, identifyPaper, identifyDocument, save, recordAppSpan, recordCaptureGap, flushAppSpans, monitorAi, readVisibleReply, observeVisibleReply, now = Date.now, pollMs = 4_000, samePageMs = 45_000, storageRetryMs = 60_000 }: RecorderOptions) {
  const status: RecorderStatus = { platform, state: 'idle', supported: true, message: '',
    savedCount: 0, lastSavedAt: null, sessionStartedAt: null, targetTaskId: null, observedTaskId: null, observedAt: null };
  let current: AbortController | undefined;
  type WaitingWrite={row:ScreenCheckpoint;rules:readonly AppCaptureRule[];nextAt:number;onSaved?:()=>void;waiter?:{resolve:()=>void;reject:(error:unknown)=>void}};
  let waitingWrite:WaitingWrite|undefined;
  let savingCheckpoint=false;
  const storageNotice='本机暂时未能完成记录周转，1 条原始记录留在内存待写，尚未计为已保存；后续画面只继续记录前台时长和 AI 状态。将自动重试，请保持应用运行并检查磁盘。';
  const retryableStorage=(error:unknown)=>error instanceof CheckpointCapacityError || (error instanceof CheckpointWriteError && error.retryable);
  function markSaved(row:ScreenCheckpoint) {status.savedCount++;if (!status.lastSavedAt || row.capturedAt>=status.lastSavedAt) status.lastSavedAt=row.capturedAt;}
  async function saveOrWait(row:ScreenCheckpoint,signal:AbortSignal,rules:readonly AppCaptureRule[],onSaved?:()=>void,wait=false):Promise<boolean> {
    if (waitingWrite || savingCheckpoint) throw new WriteRequestError(503,'STORAGE_BUSY','已有 1 条原始记录正在等候本机写入，本次页面尚未接受，请稍后重试。');
    savingCheckpoint=true;
    try {await trackPolicyIO(save(row,signal));markSaved(row);return true;}
    catch(error) {
      if (!retryableStorage(error)) throw error;
      waitingWrite={row,rules,nextAt:now()+storageRetryMs,onSaved};status.message=storageNotice;
      if (wait && signal.aborted) throw new WriteRequestError(409,'NO_SESSION','记录已暂停，原记录仍在内存待写。');
      if (wait) await new Promise<void>((resolve,reject)=>{waitingWrite!.waiter={resolve,reject};});
      return false;
    } finally {savingCheckpoint=false;}
  }
  async function retryWaiting(signal:AbortSignal) {
    const pending=waitingWrite;if (!pending) return;
    if (pending.rules!==preferences.current) {waitingWrite=undefined;pending.waiter?.reject(new WriteRequestError(409,'CAPTURE_POLICY_CHANGED','记录规则已更改，这条尚未写入的旧画面已取消。'));if(status.message===storageNotice)status.message='记录规则已更改，已取消尚未写入的旧画面。';return;}
    if (now()<pending.nextAt) return;
    try {await trackPolicyIO(save(pending.row,signal));}
    catch(error) {if (retryableStorage(error)&&!signal.aborted) {pending.nextAt=now()+storageRetryMs;status.message=storageNotice;return;}pending.waiter?.reject(error);throw error;}
    if (waitingWrite!==pending) return;
    waitingWrite=undefined;markSaved(pending.row);pending.onSaved?.();pending.waiter?.resolve();if (status.message===storageNotice)status.message='';
  }
  function setObservation(taskId: string | null, at: string | null, via?: RecorderStatus['observedVia']) {
    delete status.recognitionSkip;
    status.observedTaskId = taskId;
    status.observedAt = at;
    if (via) status.observedVia = via;
    else delete status.observedVia;
  }
  let finished: Promise<void> = Promise.resolve();
  let targetGeneration = 0;
  // A policy update is acknowledged only after already-started capture or
  // storage I/O has settled. Slow model work uses the policy snapshot at save.
  const policyIO = new Set<Promise<unknown>>();
  function trackPolicyIO<T>(operation:Promise<T>): Promise<T> {
    policyIO.add(operation);
    return operation.finally(() => policyIO.delete(operation));
  }
  let capability: { checked: number; result: Promise<Support> } | undefined;

  function getSupport() {
    if (!capability || Date.now() - capability.checked > 30_000) {
      capability = { checked: Date.now(), result: support().catch(() => ({ supported: false, message: '无法检查当前桌面的录制能力。' })) };
    }
    return capability.result;
  }
  function snapshot() { return {...status,...(waitingWrite?{pendingWrites:1}:{}),...(waitingWrite && status.state==='recording'?{message:storageNotice}:{}),captureRules:preferences.current}; }
  async function readStatus() {
    await preferences.ready();
    if (current) return snapshot();
    const possible = await getSupport();
    if (!current && (status.state === 'idle' || status.state === 'unavailable')) {
      if (!possible.supported) Object.assign(status, { state: 'unavailable', supported: false, message: possible.message });
      else if (status.state === 'unavailable') Object.assign(status, { state: 'idle', supported: true, message: '' });
    }
    return snapshot();
  }

  function stop(reason = '记录已停止。') {
    if (current && !current.signal.aborted) {
      status.state = 'stopping';
      status.message = reason+(waitingWrite?' 仍有 1 条记录尚未写入；重新开始后按原记录重试，退出应用会丢失这条待写内容。':'');
      current.abort();
    }
    return snapshot();
  }

  async function run(controller: AbortController, mode: 'screen' | 'ai') {
    const { signal } = controller;
    let device: CaptureSession | undefined;
    let failure = '';
    let consecutiveTimeouts = 0;
    let nextReopenAt = 0;
    let disconnected = false;
    const openSession = () => open({signal, onStop(message, cause) {
      if (signal.aborted) return;
      if (cause === 'disconnected') {
        disconnected = true;
        status.message = '采集助手已退出，正在重新连接。';
      } else if (cause === 'error') {
        failure = message || '采集助手遇到错误。';
        controller.abort();
      } else {
        stop(message || '已从桌面停止记录。');
      }
    }});
    let previous: { app?: string; gap?: CaptureGap['reason']; at:number; rules:readonly AppCaptureRule[] } | undefined;
    let pageVisit = 0;
    let currentPage: string | undefined;
    let currentScope: ForegroundFrame['sourceScope'];
    let screenVisit: {id:string;app:string;page:string;visit:number;generation:number;rules:readonly AppCaptureRule[];at:number;started:number;evidenceAt?:number} | undefined;
    let lastRules: readonly AppCaptureRule[] | undefined;
    let draining: Promise<void> | undefined;
    let monitoring: Promise<void> | undefined;
    // Keep at most three pending samples while the local model reads an earlier page.
    const queue: Sample[] = [];
    let lastSample: { app: string; page: string; digest: string; cropRetry?: CropRetry; reply?: VisibleReply; paper?: string; document?: string; at: number; generation: number } | undefined;
    let changingImage: string | undefined;
    let pendingDetail: ArxivPaper | undefined;
    let lastSaved: { at: string; page: string; visit: number; facts: string; titleOnly: boolean; retryVision: boolean } | undefined;
    let retryTitleAt = 0;

    const titleNotice = '本次画面内容暂时无法可靠识别，当前只记录窗口标题；这不表示已阅读、修改或完成。能核实的正文和文档位置仍会保存，并会自动重试。';
    const partialModelNotice = '已取得可见区域，但本机模型暂时无法读取内容。将在一分钟内重试。';
    const modelIssues = new Set(['MODEL_CONFIG', 'MODEL_UNAVAILABLE', 'MODEL_TIMEOUT', 'INVALID_OBSERVATION', 'INCOMPLETE_OBSERVATION', 'OBSERVATION_BUSY']);

    async function recordWindowTitle(sample:{app:string;pageKey?:string;windowTitle?:string;documentSurfaceBlocked?:true;image?:string;partial?:true}, capturedAt:string, rules:readonly AppCaptureRule[], generation:number, visit:number) {
      const title=nativeWindowTitle(sample);
      if (!title || sample.documentSurfaceBlocked || !sample.pageKey || signal.aborted || rules!==preferences.current || generation!==targetGeneration ||
          visit!==pageVisit || sample.pageKey!==currentPage || waitingWrite || savingCheckpoint ||
          (lastSaved && capturedAt<lastSaved.at) ||
          (lastSaved?.visit===visit && lastSaved.page===sample.pageKey && (!lastSaved.titleOnly || lastSaved.facts===title))) return;
      const row:ScreenCheckpoint={id:randomUUID(),source:'automatic',appName:sample.app.trim(),capturedAt,pageTitle:title,
        detailSource:'window-title',taskId:null,summary:sample.app.trim()+' 的前台窗口标题为「'+title+'」。',
        nextStep:'',progress:null,completedParts:[]};
      const retryVision=!!sample.image && !sample.partial;
      const remember=()=>{
        if (current!==controller || signal.aborted) return;
        if (!lastSaved || capturedAt>=lastSaved.at) lastSaved={at:capturedAt,page:sample.pageKey!,visit,facts:title,titleOnly:true,retryVision};
        if (rules===preferences.current && visit===pageVisit && generation===targetGeneration) {
          setObservation(null,capturedAt);status.message=titleNotice;
        }
      };
      if (retryVision) retryTitleAt=now()+60_000;
      try {if (await saveOrWait(row,signal,rules,remember)) remember();}
      catch(error) {if (!(error instanceof CheckpointError && error.status===400)) throw error;}
    }

    async function record({ frame, capturedAt, targetTaskId, generation, previousPaper, rules, cropRetry, pageVisit:visit, screenVisitId }: Sample, headerOnly = false, knownDocumentTask?: string) {
      if (rules !== preferences.current) return;
      let observation: ObservedPage;
      let titleOnly = false;
      const desktop = frame.sourceScope === 'visible-desktop';
      const appName = desktop ? VISIBLE_DESKTOP : frame.app.trim();
      const pageTitle = clean(frame.pageTitle, 160);
      const titlePaper = frame.paperTitleContradicted ? undefined : paperInWindow(appName, pageTitle);
      let paper = validArxivPaper(frame.paper) ? frame.paper : titlePaper;
      const document = frame.partial || frame.documentSurfaceBlocked || paper || frame.visibleReply ? undefined : frame.document ?? await readWebDocument?.(frame, signal);
      const documentTask = document ? knownDocumentTask ?? await identifyDocument?.(document) ?? null : null;
      if (rules !== preferences.current) return;
      let modelUnavailable = false;
      let skipReason:RecognitionSkipReason='unverified-content';
      function noteSkipped(reason:RecognitionSkipReason) {
        const latest=status.observedAt ?? status.recognitionSkip?.at;
        if (signal.aborted || rules!==preferences.current || visit!==pageVisit || generation!==targetGeneration || (latest && capturedAt<latest)) return;
        setObservation(null,null);
        status.recognitionSkip={at:capturedAt,partial:!!frame.partial,reason};
      }
      if (frame.visibleReply && observeVisibleReply) {
        observation = await observeVisibleReply(frame.visibleReply, signal, targetTaskId ?? undefined);
      } else if (document && (documentTask || (document.passages?.length ?? 0) >= 2)) {
        observation = observedDocument(document, documentTask);
      } else if (headerOnly) {
        observation = {taskId:null, summary:'', nextStep:'', progress:null};
      } else try {
        if(frame.documentSurfaceBlocked)throw new WriteRequestError(502,'INVALID_OBSERVATION','当前画面不能确认单一材料正文。');
        // A header-only checkpoint is saved first. When inspecting the body, verify
        // an abstract in this frame; a PDF or a title alone supplies no passages.
        const abstract = paper?.view === 'abstract' && paper.title && !frame.paperTitleContradicted
          ? await readWebDocument?.({...frame,paper},signal) : undefined;
        if (rules !== preferences.current) return;
        const verified = document ?? abstract ?? (frame.paper?.title ? {title:frame.paper.title,source:'arxiv'} : undefined);
        const analyzed = (await analyze(frame.image, signal, desktop ? undefined : targetTaskId ?? undefined,
          {appName, ...(desktop ? {sourceScope:'visible-desktop' as const} : {screenVisitId}), capturedAt, ...(frame.partial
            ? {partial:true as const, webIdentityChecked:true,...(frame.crop ? {crop:frame.crop} : {})}
            : {pageTitle, visibleDocument:verified, webIdentityChecked:!!readWebDocument || !!frame.paperTitleContradicted})},
          reason=>{skipReason=reason;})) ??
          (document ? observedDocument(document,null) : null);
        // Foreground timing is recorded separately. A crop without corroborated content adds no checkpoint.
        if (!analyzed) {
          if (!signal.aborted && rules === preferences.current && visit === pageVisit && generation === targetGeneration &&
              (!status.observedAt || capturedAt >= status.observedAt)) {
            // Retry one empty reading of unchanged pixels. A second abstention leaves only foreground time.
            if (cropRetry && lastSample?.cropRetry === cropRetry && !cropRetry.emptyRecheckScheduled) {
              cropRetry.at = now() + 60_000;
              cropRetry.emptyRecheckScheduled = true;
            }
            if (status.message === partialModelNotice) status.message = '';
            noteSkipped(skipReason);
          }
          await recordWindowTitle(frame,capturedAt,rules,generation,visit);
          return;
        }
        if (desktop) {
          const detail=analyzed.activityEvidence;
          if (!validActivityEvidence(detail) || detail.readingSource!=='visible-content' || detail.titleSource!=='fragment-label' ||
              !detail.visibleLines || detail.visibleLines.length<2) {noteSkipped('unverified-content');return;}
          const visibleLines=detail.visibleLines;
          observation={taskId:null,nextStep:'',progress:null,completedParts:[],summary:desktopExcerptSummary(visibleLines),
            activityEvidence:{kind:'reading',readingSource:'visible-content',titleSource:'fragment-label',title:'画面摘录',visibleLines}};
        } else observation = analyzed;
        if (document && !observation.taskId && (!observation.activityEvidence || observation.activityEvidence.readingSource === 'visible-topic')) observation = observedDocument(document, null);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof WriteRequestError && modelIssues.has(error.code))) throw error;
        if (frame.partial) {
          const serviceUnavailable = !['INVALID_OBSERVATION', 'INCOMPLETE_OBSERVATION'].includes(error.code);
          noteSkipped(serviceUnavailable ? 'model-unavailable' : skipReason);
          if (cropRetry && lastSample?.cropRetry === cropRetry && rules === preferences.current &&
              visit === pageVisit && generation === targetGeneration) {
            cropRetry.at = now() + 60_000;
            if (serviceUnavailable && (!status.message || status.message === titleNotice)) status.message = partialModelNotice;
          }
          await recordWindowTitle(frame,capturedAt,rules,generation,visit);
          return;
        }
        modelUnavailable = true;
        if (document) observation = observedDocument(document, null);
        else if (!paper && nativeWindowTitle(frame)) {
          await recordWindowTitle(frame,capturedAt,rules,generation,visit);
          return;
        }
        else {
          titleOnly = true;
          const title = !paper && materialWindowTitle(pageTitle, appName);
          const taskId = title ? await identifyDocument?.({title}) ?? null : null;
          const summary = title ? '打开《' + title + '》。' :
            pageTitle ? appName + ' 的前台页面标题为「' + pageTitle + '」。' : appName + ' 位于前台。';
          observation = { taskId, summary, nextStep: '', progress: null, completedParts: [] };
        }
      }
      const retryVision = modelUnavailable && (!paper || (paper.view === 'pdf' && !paper.position));
      if (paper) {
        if (!paper.title && titlePaper?.id === paper.id && titlePaper.title) paper = {...paper, title:titlePaper.title};
        const identity = await identifyPaper?.(paper, targetTaskId ?? observation.taskId ?? undefined);
        const title = paper.title && !expandsPaperTitle(paper.title,identity?.title) ? paper.title : identity?.title;
        const document = title || 'arXiv:' + paper.id;
        const readingEvidence = observation.activityEvidence?.kind === 'reading' ? observation.activityEvidence : undefined;
        // A paper lookup can identify the document without knowing which project
        // it supports. Keep a body-based match only for that very same paper.
        const key = (value:string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
        const observedTitle = readingEvidence?.title ?? observation.readingDocument;
        const sameDocument = !!observedTitle && [title,paper.id,'arXiv:'+paper.id]
          .some(value => value && key(value) === key(observedTitle));
        const conflictingTitle = Boolean(title && observedTitle && !sameDocument);
        const position = paper.view === 'pdf' ? paper.position ?? (conflictingTitle ? undefined : observation.readingPosition) : undefined;
        paper = {...paper, ...(title ? {title} : {}), ...(position ? {position} : {})};
        const material = conflictingTitle ? undefined : readingEvidence;
        const contentOwner = sameDocument && !identity?.ambiguous ? observation.taskId : null;
        const taskId = identity ? identity.taskId ?? contentOwner : observation.taskId;
        const section = !conflictingTitle && observation.taskId === taskId && taskId ? observation.readingSection : undefined;
        // The preceding capture already saved the header. An independent follow-up
        // frame is worth recording only if it reveals an additional section or page.
        if (previousPaper && !section && !material?.section && !contentOwner && (previousPaper.position || !position)) {
          if (retryVision && lastSaved?.page === frame.pageKey && capturedAt >= lastSaved.at) {
            retryTitleAt = now() + 60_000;
            lastSaved.retryVision = true;
          }
          return;
        }
        const quote = !headerOnly && contentOwner && contentOwner === taskId ? observation.matchedReadingLine : undefined;
        observation = {taskId, nextStep:'', progress:null, completedParts:[],
          summary:readingSummary(document,position ? '（第 ' + position.page + ' 页，共 ' + position.total + ' 页）' :
            paper.view === 'abstract' ? '的摘要页' : '的 PDF',quote),
          ...(validReadingDocument(document) ? {activityEvidence:{kind:'reading', title:document,
            ...(material?.subject ? {subject:material.subject} : {}),
            ...(material?.section || section ? {section:material?.section || section} : {})}} : {}),
          ...(taskId && (section || position) && validReadingDocument(document) ? {readingDocument:document,
            ...(section ? {readingSection:section} : {}), ...(position ? {readingPosition:position} : {})} : {})};
        titleOnly = false;
      }
      signal.throwIfAborted();
      if (rules !== preferences.current) return;
      if (retryVision) retryTitleAt = now() + 60_000;
      const activity = observation.activityEvidence;
      const neutralVisit=!desktop && screenVisitId && !paper && observation.taskId===null && !observation.readingDocument &&
        activity?.readingSource==='visible-content' ? screenVisitId : undefined;
      const facts = JSON.stringify([neutralVisit, paper, activity?.kind, activity?.readingSource, activity?.title, activity?.subject, activity?.section, activity?.visibleLines,
        [...(activity?.answeredItems ?? [])].sort(), [...(activity?.completedItems ?? [])].sort(), observation.taskId, observation.summary, observation.readingDocument, observation.readingSection,
        observation.readingPosition?.page, observation.readingPosition?.total, observation.progress?.percent, [...(observation.completedParts ?? [])].sort()]);
      const {matchedReadingLine: _transientLine, screenVisitId:_untrustedVisit, ...storedObservation} = observation as ObservedPage & {screenVisitId?:unknown};
      if (waitingWrite || savingCheckpoint) {queue.length=0;lastSample=undefined;return;}
      const row: ScreenCheckpoint = { id: randomUUID(), source: 'automatic', appName, capturedAt,
        ...(desktop ? {sourceScope:'visible-desktop' as const} : {}),
        ...(pageTitle ? { pageTitle } : {}), ...(paper ? {paper} : {}),
        ...(frame.paperTitleContradicted ? {paperTitleContradicted:true} : {}),
        ...(titleOnly ? { detailSource: 'window-title' as const } : {}), ...storedObservation,
        ...(neutralVisit ? {screenVisitId:neutralVisit} : {}) };
      if (lastSaved?.visit !== visit || lastSaved.page !== frame.pageKey || lastSaved.facts !== facts || lastSaved.titleOnly !== titleOnly) {
        const remember=()=>{
          if (current!==controller || signal.aborted) return;
          if (neutralVisit && screenVisit?.id===neutralVisit) screenVisit.evidenceAt=Math.max(screenVisit.evidenceAt ?? 0,Date.parse(capturedAt));
          if (!lastSaved || capturedAt>=lastSaved.at) lastSaved={at:capturedAt,page:frame.pageKey,visit,facts,titleOnly,retryVision};
          if (rules===preferences.current && visit===pageVisit && generation===targetGeneration && (!status.observedAt || capturedAt>=status.observedAt)) setObservation(row.taskId,capturedAt);
        };
        try {
          if (!await saveOrWait(row,signal,rules,remember)) {queue.length=0;lastSample=undefined;return;}
        } catch (error) {
          // A rejected automatic candidate must not stop future capture. Storage,
          // permissions and corrupt-history errors remain fatal/retryable as before.
          if (!(error instanceof CheckpointError && error.status===400)) throw error;
          console.warn('[FocusDesk recorder] Skipped invalid automatic observation at '+capturedAt);
          noteSkipped('unverified-content');
          return;
        }
        remember();
      }
      if (rules === preferences.current && visit === pageVisit && generation === targetGeneration && (!status.observedAt || capturedAt >= status.observedAt)) {
        if (!status.message || status.message === titleNotice || status.message === partialModelNotice) status.message = titleOnly ? titleNotice : '';
        setObservation(row.taskId, capturedAt);
      }
    }

    async function drain() {
      try {
        while (queue.length && !signal.aborted) await record(queue.shift()!);
      } catch (error) {
        if (!signal.aborted) { failure = messageOf(error); controller.abort(); }
      } finally { draining = undefined; }
    }

    try {
      if (mode === 'ai') {
        if (!monitorAi) throw new Error('AI 活动记录暂时不可用。');
        Object.assign(status, { state: 'recording', supported: true, message: '', sessionStartedAt: new Date(now()).toISOString() });
        await monitorAi(signal,mode);
        return;
      }
      const possible = await getSupport();
      signal.throwIfAborted();
      if (!possible.supported) {
        Object.assign(status, { state: 'unavailable', supported: false, message: possible.message });
        return;
      }
      await preferences.ready();
      signal.throwIfAborted();
      device = await openSession();
      signal.throwIfAborted();
      Object.assign(status, { state: 'recording', supported: true, message: waitingWrite?storageNotice:'', sessionStartedAt: new Date(now()).toISOString() });
      if (monitorAi) {
        monitoring = Promise.resolve().then(() => monitorAi(signal,mode)).catch(() => {
          if (!signal.aborted) status.message = 'AI 活动记录暂时不可用。';
        });
      }
      while (!signal.aborted) {
        await retryWaiting(signal);
        const generation = targetGeneration;
        const targetTaskId = status.targetTaskId ?? null;
        const rules = preferences.current;
        // The socket may close while a capture is in flight or between polls.
        const captured = disconnected ? null : await trackPolicyIO(device.capture(signal, rules)).catch(error => {
          if (disconnected) return null;
          throw error;
        });
        signal.throwIfAborted();
        const at = now();
        // An in-flight sample may cross a privacy change. Apply the effective
        // policy again before accounting, decoding pixels or calling the model.
        const allowed = rules === preferences.current ? permittedSample(captured, rules) : null;
        const stamp = new Date(at).toISOString();
        status.captureHealth = captureHealth(allowed, stamp, status.captureHealth);
        consecutiveTimeouts = status.captureHealth.reason === 'window-timeout' ? consecutiveTimeouts + 1 : 0;
        const name = status.captureHealth.app;
        const gap = isCaptureGapReason(status.captureHealth.reason) ? status.captureHealth.reason : undefined;
        let frame = allowed && !('kind' in allowed) ? allowed : null;
        if (rules !== lastRules) {
          queue.length = 0;
          lastSample = undefined;
          changingImage = undefined;
          pendingDetail = undefined;
        }
        const metadata = allowed && 'kind' in allowed && allowed.kind==='app-only' && allowed.reason==='obscured' && nativeWindowTitle(allowed) ? allowed : undefined;
        const pageKey=frame?.pageKey ?? metadata?.pageKey;
        const scopeChanged = currentScope !== frame?.sourceScope;
        if (pageKey !== currentPage || scopeChanged || rules !== lastRules) {
          currentPage = pageKey;
          currentScope = frame?.sourceScope;
          if (scopeChanged) {
            lastSample = undefined;
            pendingDetail = undefined;
            changingImage = undefined;
          }
          if (status.message === partialModelNotice || status.message === titleNotice) status.message = '';
          lastRules = rules;
          pageVisit++;
          setObservation(null, null);
        }
        if (frame && !frame.sourceScope && rules===preferences.current && generation===targetGeneration) {
          const boundary=!screenVisit || screenVisit.app!==frame.app || screenVisit.page!==frame.pageKey || screenVisit.visit!==pageVisit ||
            screenVisit.rules!==rules || screenVisit.generation!==generation || at<screenVisit.at || at-screenVisit.at>12_000 ||
            new Date(at).toDateString()!==new Date(screenVisit.at).toDateString() ||
            at-(screenVisit.evidenceAt ?? screenVisit.started)>SCREEN_VISIT_EVIDENCE_GAP_MS;
          if (boundary) screenVisit={id:randomUUID(),app:frame.app,page:frame.pageKey,visit:pageVisit,generation,rules,at,started:at};
          else screenVisit!.at=at;
        } else screenVisit=undefined;
        // Attribute only the time between adjacent witnesses to the same app or protection.
        if (previous?.rules === rules && at > previous.at && at - previous.at <= 12_000) {
          if (name && previous.app === name) await recordAppSpan?.(name, previous.at, at);
          else if (gap && previous.gap === gap) await recordCaptureGap?.(gap, previous.at, at);
        }
        previous = name || gap ? {app:name, gap, at, rules} : undefined;
        if (metadata && !draining && !queue.length) await recordWindowTitle(metadata,stamp,rules,generation,pageVisit);
        if (frame && rules === preferences.current && generation === targetGeneration && !waitingWrite) {
          const digest = createHash('sha256').update(frame.image).digest('hex');
          const reply = !frame.partial && readVisibleReply ? await trackPolicyIO(readVisibleReply(frame, signal)) : undefined;
          signal.throwIfAborted();
          const priorReply = !frame.partial && lastSample && lastSample.page === frame.pageKey && lastSample.digest === digest &&
            lastSample.generation === generation ? lastSample.reply : undefined;
          const visibleReply = reply ?? priorReply;
          if (visibleReply) frame = {...frame, visibleReply};
          const header = validArxivPaper(frame.paper) ? frame.paper :
            frame.paperTitleContradicted ? undefined : paperInWindow(frame.app, frame.pageTitle);
          const paper = JSON.stringify(header);
          const document = JSON.stringify([frame.document, frame.visibleReply]);
          const changedPage = lastSample?.app !== frame.app || lastSample?.page !== frame.pageKey || lastSample?.generation !== generation ||
            Boolean(lastSample?.cropRetry) !== Boolean(frame.partial) ||
            paper !== lastSample?.paper || document !== lastSample?.document;
          const newPixels = digest !== lastSample?.digest;
          // Continuous scrolling never yields two identical frames. Sample chat text often
          // enough to corroborate it across frames, while static pages remain deduplicated.
          const changedImageInterval = isNativeConversationApp(frame.app) ? Math.min(samePageMs,15_000) : samePageMs;
          const intervalElapsed = !lastSample || at - lastSample.at >= changedImageInterval;
          const cropRetry: CropRetry | undefined = frame.partial ? (!changedPage && !newPixels && lastSample?.cropRetry) || {} : undefined;
          const retry = (cropRetry?.at !== undefined && at >= cropRetry.at) ||
            (!frame.partial && lastSaved?.page === frame.pageKey && lastSaved.retryVision && at >= retryTitleAt);
          // A settled PDF page is worth reading promptly. A video can change on every sample.
          if (changedPage || pendingDetail || (newPixels && (changingImage === digest || intervalElapsed)) || (retry && intervalElapsed)) {
            if (cropRetry) delete cropRetry.at;
            lastSample = { app:frame.app, page:frame.pageKey, digest, paper, document, at, generation, cropRetry, reply:frame.visibleReply };
            changingImage = undefined;
            const sample: Sample = { frame, capturedAt:stamp, targetTaskId, generation, rules, pageVisit, cropRetry,screenVisitId:screenVisit?.id };
            const documentOwner = !header && frame.document && changedPage ? await identifyDocument?.(frame.document) : undefined;
            if (header && changedPage) {
              // Save a verified transition on the capture loop. Slow model work for
              // other apps cannot delay it or evict it from the bounded image queue.
              await record(sample, true);
              pendingDetail = header;
            } else if (documentOwner || (frame.document?.passages?.length ?? 0) >= 2) {
              await record(sample, false, documentOwner);
              pendingDetail = undefined;
            } else {
              if (pendingDetail && !changedPage) sample.previousPaper = pendingDetail;
              pendingDetail = undefined;
              const queued = queue.at(-1);
              if (queued?.pageVisit === pageVisit && queued.generation === generation && JSON.stringify(queued.frame.paper) === JSON.stringify(frame.paper)) queue[queue.length - 1] = sample;
              else {
                if (queue.length === 3) queue.shift();
                queue.push(sample);
              }
              draining ??= drain();
            }
          } else changingImage = newPixels ? digest : undefined;
        } else {
          // An ineligible foreground (e.g. the lock screen) breaks continuity.
          lastSample = undefined;
          changingImage = undefined;
          pendingDetail = undefined;
        }
        if (disconnected && at < nextReopenAt) throw new Error('采集助手重复退出，屏幕记录已中断。请重新开始记录。');
        if (disconnected || (consecutiveTimeouts >= 3 && at >= nextReopenAt)) {
          // A single slow window only loses its own sample. A stuck helper can be
          // reopened without changing the session, privacy rules, task or AI listener.
          nextReopenAt = at + 120_000;
          consecutiveTimeouts = 0;
          disconnected = false;
          previous = undefined;
          screenVisit = undefined;
          await device.close();
          signal.throwIfAborted();
          device = await openSession();
          signal.throwIfAborted();
          if (!disconnected && status.message === '采集助手已退出，正在重新连接。') status.message = waitingWrite ? storageNotice : '';
        }
        await delay(pollMs, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) failure = messageOf(error);
    } finally {
      controller.abort();
      waitingWrite?.waiter?.reject(new WriteRequestError(409,'NO_SESSION','记录已暂停，原记录仍在内存待写。'));if (waitingWrite)waitingWrite.waiter=undefined;
      queue.length = 0;
      try { await device?.close(); } catch (error) { failure ||= messageOf(error); }
      await Promise.all([draining, monitoring]);
      await Promise.allSettled([...policyIO]);
      try { if (device) await flushAppSpans?.(); } catch (error) { failure ||= messageOf(error); }
      if (failure) Object.assign(status, { state: 'error', message: failure });
      else if (status.state !== 'unavailable') status.state = 'idle';
      status.targetTaskId = null;
      delete status.mode;
      delete status.captureHealth;
      delete status.recognitionSkip;
      current = undefined;
    }
  }

  function start(targetTaskId: string | null = null, mode: 'screen' | 'ai' = 'screen') {
    if (!current) {
      current = new AbortController();
      setObservation(null, null);
      Object.assign(status, { state: 'starting', mode, message: mode === 'screen' && platform === 'darwin' ? '首次使用时，请允许 macOS 的屏幕录制请求。' : '',
        targetTaskId, savedCount: 0, sessionStartedAt: null, lastSavedAt: null });
      finished = run(current, mode);
    }
    return snapshot();
  }

  function target(taskId: string | null) {
    if (status.state !== 'recording' && status.state !== 'starting') throw new WriteRequestError(409, 'NO_SESSION', '请先开始记录。');
    if (status.mode === 'ai') throw new WriteRequestError(409, 'NO_CAPTURE', '仅记录 AI 状态期间无法选择截图识别的目标任务。');
    if (status.targetTaskId !== taskId) {
      status.targetTaskId = taskId;
      setObservation(null, null);
      targetGeneration++;
    }
    return snapshot();
  }
  // An open reader reports only the displayed public PDF page. It never changes native capture health or foreground time.
  async function recordReaderPage({id, title, position, abstract}:ReaderPage, browser?:string, seenAt = now()):Promise<ReaderResult> {
    const session = current;
    const rules = preferences.current;
    if (status.mode !== 'screen' || status.state !== 'recording' || !session || session.signal.aborted ||
        !status.sessionStartedAt || seenAt < Date.parse(status.sessionStartedAt)) {
      return {recorded:false,reason:'paused'};
    }
    const family = browser && readerBrowserFamily(browser);
    const limitedBrowser = rules.some(rule => {
      const candidate = readerBrowserFamily(rule.app);
      return rule.mode !== 'detail' && candidate && (!family || candidate === family);
    });
    if (captureModeFor(PAPER_READER,rules) !== 'detail' || limitedBrowser) {
      return {recorded:false,reason:'policy'};
    }
    const paper:ArxivPaper = {id,view:'pdf',title,position};
    const capturedAt = new Date(seenAt).toISOString();
    const task = await identifyPaper?.(paper, undefined, abstract ? {abstract,signal:session.signal} : undefined).catch(() => undefined);
    if (session.signal.aborted) return {recorded:false,reason:'paused'};
    if (rules !== preferences.current) return {recorded:false,reason:'policy'};
    const record:ScreenCheckpoint = {
      id:randomUUID(), source:'automatic', appName:PAPER_READER, capturedAt, paper, taskId:task?.taskId ?? null,
      summary:readerPageSummary(title, position), nextStep:'', progress:null,
      ...(validReadingDocument(title) ? {activityEvidence:{kind:'reading',title,position}} : {}),
      ...(task?.taskId && validReadingDocument(title) ? {readingDocument:title,readingPosition:position} : {}),
    };
    await saveOrWait(record,session.signal,rules,undefined,true);
    if (current === session && !session.signal.aborted) {
      if (!status.observedAt || capturedAt >= status.observedAt) {
        setObservation(record.taskId, capturedAt, 'paper-reader');
      }
    }
    return {recorded:true,taskId:record.taskId};
  }
  async function setCaptureMode(app:unknown, mode:unknown) {
    const before = preferences.current;
    await preferences.set(app, mode);
    if (before === preferences.current) return snapshot();
    const priorIO = [...policyIO];
    const health = status.captureHealth;
    const effective = health?.app ? captureModeFor(health.app, preferences.current) : 'detail';
    if (status.observedVia === 'paper-reader' && mode !== 'detail' && typeof app === 'string' &&
        (captureAppKey(app) === captureAppKey(PAPER_READER) || readerBrowserFamily(app))) setObservation(null, null);
    if (health?.app && typeof app === 'string' && captureAppKey(health.app) === captureAppKey(app) && effective !== 'detail') {
      const sample:AppOnlySample | null = effective === 'time-only' ? {kind:'app-only',app:health.app,reason:'policy'} : null;
      status.captureHealth = captureHealth(sample, new Date(now()).toISOString(), health);
      setObservation(null, null);
    }
    await Promise.allSettled(priorIO);
    return snapshot();
  }
  return { readStatus, start, stop, target, setCaptureMode, recordReaderPage, async close() { stop(); await finished; } };
}
