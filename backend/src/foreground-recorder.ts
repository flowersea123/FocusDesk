import type { VisibleReply } from './visible-reply.ts';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { captureAppKey, captureModeFor, isCaptureGapReason, type AppCaptureRule, type CaptureGapReason, type CaptureHealth, type RecorderStatus } from '../../contracts/foreground-recorder.ts';
import { createCapturePreferences } from './recorder-preferences.ts';
import { PAPER_READER, readerPageSummary, validArxivPaper, validReadingDocument, type ArxivPaper, type ReadingPosition, type ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { expandsPaperTitle, paperInWindow, readerBrowserFamily, type ReaderPage, type ReaderResult } from './arxiv-paper.ts';
import { materialWindowTitle, readingSummary } from './study-material.ts';
import { CheckpointCapacityError } from './checkpoint-store.ts';
import { WriteRequestError } from './write-policy.ts';

export interface ForegroundFrame {
  image: string;
  partial?: true;
  app: string;
  pageKey: string;
  pageTitle?: string;
  paper?: ArxivPaper;
  paperTitleContradicted?: true;
  document?: VisibleDocument;
  visibleReply?: VisibleReply;
}
export type VisibleDocument = { title: string; source?: string; section?: string; position?: ReadingPosition; passages?: string[] };
type ObservedPage = Pick<ScreenCheckpoint, 'taskId' | 'summary' | 'nextStep' | 'progress' | 'activityEvidence' | 'completedParts' | 'readingDocument' | 'readingSection' | 'readingPosition'> &
  {matchedReadingLine?: string};
export type AppOnlySample = { kind:'app-only'; app:string; reason:'obscured' | 'policy' };
type CaptureGap = { kind:'unavailable'; reason:CaptureGapReason|'window-timeout'; app?:never };
export type CaptureResult = ForegroundFrame | AppOnlySample | CaptureGap | null;
export interface CaptureSession {
  capture(signal: AbortSignal, rules?: readonly AppCaptureRule[]): Promise<CaptureResult>;
  close(): void | Promise<void>;
}
type Support = { supported: boolean; message: string };
export interface RecorderOptions {
  platform: RecorderStatus['platform'];
  preferences?: ReturnType<typeof createCapturePreferences>;
  support(): Promise<Support>;
  open(options: { signal: AbortSignal; onStop: (reason?: string) => void }): Promise<CaptureSession>;
  analyze(image: string, signal: AbortSignal, targetTaskId?: string,
    context?: {pageTitle?: string; appName?: string; partial?:true; visibleDocument?: VisibleDocument; webIdentityChecked?: boolean}): Promise<ObservedPage | null>;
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
}
type CropRetry = { at?: number; emptyRecheckScheduled?: true };
type Sample = { cropRetry?: CropRetry; rules:readonly AppCaptureRule[]; pageVisit:number; frame: ForegroundFrame; capturedAt: string; targetTaskId: string | null; generation: number; previousPaper?: ArxivPaper };

function clean(value: string | undefined, limit: number) {
  return Array.from((value ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim()).slice(0, limit).join('');
}
function permittedSample(sample:CaptureResult, rules:readonly AppCaptureRule[]): CaptureResult {
  if (!sample) return null;
  if ('kind' in sample && sample.kind === 'unavailable') return {kind:'unavailable',reason:sample.reason};
  const mode = captureModeFor(sample.app, rules);
  if (mode === 'skip') return null;
  if (mode === 'time-only') return {kind:'app-only', app:sample.app, reason:'policy'};
  if ('kind' in sample || !sample.partial) return sample;
  // A visible crop cannot vouch for a title, page number, or browser reply
  // from a part of the original window that may be hidden under an overlay.
  return {app:sample.app, image:sample.image, pageKey:sample.pageKey, partial:true};
}

function captureHealth(sample:CaptureResult, stamp:string, previous?:CaptureHealth): CaptureHealth {
  const app = sample?.app?.trim();
  const kind = !sample ? 'unavailable' : 'kind' in sample ? sample.kind : 'content';
  const reason = sample && 'kind' in sample ? sample.reason : undefined;
  const unchanged = previous && previous.kind === kind && previous.app === (app || undefined) && previous.reason === reason;
  return {kind, ...(app ? {app} : {}), ...(reason ? {reason} : {}),
    since:unchanged ? previous.since : stamp, lastContentAt:kind === 'content' ? stamp : previous?.lastContentAt ?? null};
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : '前台页面记录暂时不可用，请重新开始。';
}

export function observedDocument({title, source, section, position}: VisibleDocument, taskId: string | null): ObservedPage {
  return {taskId, summary:'正在查看《' + title + '》' + (section ? ' · ' + section : '') +
    (position ? '（第 ' + position.page + ' / ' + position.total + ' 页）' : '') + '。',
    nextStep:'', progress:null, completedParts:[],
    activityEvidence:{kind:'reading', title, ...(source ? {subject:source} : {}), ...(section ? {section} : {}), ...(position ? {position} : {})},
    ...(taskId && (section || position) ? {readingDocument:title, readingSection:section, readingPosition:position} : {}),
  };
}

export function createForegroundRecorder({ platform, preferences = createCapturePreferences(), support, open, analyze, readWebDocument, identifyPaper, identifyDocument, save, recordAppSpan, recordCaptureGap, flushAppSpans, monitorAi, readVisibleReply, observeVisibleReply, now = Date.now, pollMs = 4_000, samePageMs = 45_000 }: RecorderOptions) {
  const status: RecorderStatus = { platform, state: 'idle', supported: true, message: '',
    savedCount: 0, lastSavedAt: null, sessionStartedAt: null, targetTaskId: null, observedTaskId: null, observedAt: null };
  let current: AbortController | undefined;
  function setObservation(taskId: string | null, at: string | null, via?: RecorderStatus['observedVia']) {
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
  function snapshot() { return {...status, captureRules:preferences.current}; }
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
      status.message = reason;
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
    const openSession = () => open({signal, onStop:reason => stop(reason || '已从桌面停止记录。')});
    let previous: { app?: string; gap?: CaptureGap['reason']; at:number; rules:readonly AppCaptureRule[] } | undefined;
    let pageVisit = 0;
    let currentPage: string | undefined;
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
    let retryStorageAt = 0;
    const storageNotice = '检查点已满，新的画面观察暂停保存。前台时长和 AI 记录继续。可在屏幕记录中归档旧记录，腾出名额后将在一分钟内重试。';
    const titleNotice = '本机图文模型暂不可用。当前采样只记录窗口标题，已核实的网页内容和文档页码仍会保存。';
    const partialModelNotice = '已取得可见区域，但本机模型暂时无法读取内容。将在一分钟内重试。';
    const modelIssues = new Set(['MODEL_CONFIG', 'MODEL_UNAVAILABLE', 'MODEL_TIMEOUT', 'INVALID_OBSERVATION', 'INCOMPLETE_OBSERVATION', 'OBSERVATION_BUSY']);

    async function record({ frame, capturedAt, targetTaskId, generation, previousPaper, rules, cropRetry, pageVisit:visit }: Sample, headerOnly = false, knownDocumentTask?: string) {
      if (rules !== preferences.current) return;
      let observation: ObservedPage;
      let titleOnly = false;
      const appName = frame.app.trim();
      const pageTitle = clean(frame.pageTitle, 160);
      const titlePaper = frame.paperTitleContradicted ? undefined : paperInWindow(appName, pageTitle);
      let paper = validArxivPaper(frame.paper) ? frame.paper : titlePaper;
      const document = frame.partial || paper || frame.visibleReply ? undefined : frame.document ?? await readWebDocument?.(frame, signal);
      const documentTask = document ? knownDocumentTask ?? await identifyDocument?.(document) ?? null : null;
      if (rules !== preferences.current) return;
      let modelUnavailable = false;
      if (frame.visibleReply && observeVisibleReply) {
        observation = await observeVisibleReply(frame.visibleReply, signal, targetTaskId ?? undefined);
      } else if (document && documentTask) {
        observation = observedDocument(document, documentTask);
      } else if (headerOnly) {
        observation = {taskId:null, summary:'', nextStep:'', progress:null};
      } else try {
        // A header-only checkpoint is saved first. When inspecting the body, verify
        // an abstract in this frame; a PDF or a title alone supplies no passages.
        const abstract = paper?.view === 'abstract' && paper.title && !frame.paperTitleContradicted
          ? await readWebDocument?.({...frame,paper},signal) : undefined;
        if (rules !== preferences.current) return;
        const verified = document ?? abstract ?? (frame.paper?.title ? {title:frame.paper.title,source:'arxiv'} : undefined);
        const analyzed = (await analyze(frame.image, signal, targetTaskId ?? undefined,
          frame.partial ? {partial:true, appName, webIdentityChecked:true} :
          {pageTitle, appName, visibleDocument:verified, webIdentityChecked:!!readWebDocument || !!frame.paperTitleContradicted})) ??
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
            setObservation(null,null);
          }
          return;
        }
        observation = analyzed;
        if (document && !observation.taskId && (!observation.activityEvidence || observation.activityEvidence.readingSource === 'visible-topic')) observation = observedDocument(document, null);
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof WriteRequestError && modelIssues.has(error.code))) throw error;
        if (frame.partial) {
          if (cropRetry && lastSample?.cropRetry === cropRetry && rules === preferences.current &&
              visit === pageVisit && generation === targetGeneration) {
            cropRetry.at = now() + 60_000;
            if (!status.message || status.message === titleNotice) status.message = partialModelNotice;
          }
          return;
        }
        modelUnavailable = true;
        if (document) observation = observedDocument(document, null);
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
      const facts = JSON.stringify([paper, activity?.kind, activity?.title, activity?.subject, activity?.section,
        [...(activity?.answeredItems ?? [])].sort(), [...(activity?.completedItems ?? [])].sort(), observation.taskId, observation.summary, observation.readingDocument, observation.readingSection,
        observation.readingPosition?.page, observation.readingPosition?.total, observation.progress?.percent, [...(observation.completedParts ?? [])].sort()]);
      const {matchedReadingLine: _transientLine, ...storedObservation} = observation;
      const row: ScreenCheckpoint = { id: randomUUID(), source: 'automatic', appName, capturedAt,
        ...(pageTitle ? { pageTitle } : {}), ...(paper ? {paper} : {}),
        ...(frame.paperTitleContradicted ? {paperTitleContradicted:true} : {}),
        ...(titleOnly ? { detailSource: 'window-title' as const } : {}), ...storedObservation };
      if (retryStorageAt || lastSaved?.visit !== visit || lastSaved.page !== frame.pageKey || lastSaved.facts !== facts || lastSaved.titleOnly !== titleOnly) {
        try {
          await trackPolicyIO(save(row, signal));
        } catch (error) {
          if (!(error instanceof CheckpointCapacityError)) throw error;
          retryStorageAt = now() + 60_000;
          status.message = storageNotice;
          queue.length = 0;
          lastSample = undefined;
          return;
        }
        retryStorageAt = 0;
        if (status.message === storageNotice) status.message = '';
        if (!lastSaved || capturedAt >= lastSaved.at) {
          lastSaved = { at:capturedAt, page:frame.pageKey, visit, facts, titleOnly, retryVision };
          status.lastSavedAt = capturedAt;
        }
        status.savedCount++;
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
      Object.assign(status, { state: 'recording', supported: true, message: '', sessionStartedAt: new Date(now()).toISOString() });
      if (monitorAi) {
        monitoring = Promise.resolve().then(() => monitorAi(signal,mode)).catch(() => {
          if (!signal.aborted) status.message = 'AI 活动记录暂时不可用。';
        });
      }
      while (!signal.aborted) {
        const generation = targetGeneration;
        const targetTaskId = status.targetTaskId ?? null;
        const rules = preferences.current;
        const captured = await trackPolicyIO(device.capture(signal, rules));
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
        if (frame?.pageKey !== currentPage || rules !== lastRules) {
          currentPage = frame?.pageKey;
          if (status.message === partialModelNotice || status.message === titleNotice) status.message = '';
          lastRules = rules;
          pageVisit++;
          setObservation(null, null);
        }
        // Attribute only the time between adjacent witnesses to the same app or protection.
        if (previous?.rules === rules && at > previous.at && at - previous.at <= 12_000) {
          if (name && previous.app === name) await recordAppSpan?.(name, previous.at, at);
          else if (gap && previous.gap === gap) await recordCaptureGap?.(gap, previous.at, at);
        }
        previous = name || gap ? {app:name, gap, at, rules} : undefined;
        if (frame && rules === preferences.current && generation === targetGeneration && at >= retryStorageAt) {
          const digest = createHash('sha256').update(frame.image).digest('hex');
          const reply = !frame.partial && readVisibleReply ? await trackPolicyIO(readVisibleReply(frame, signal)) : undefined;
          signal.throwIfAborted();
          const priorReply = lastSample && lastSample.page === frame.pageKey && lastSample.digest === digest &&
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
          const intervalElapsed = !lastSample || at - lastSample.at >= samePageMs;
          const cropRetry: CropRetry | undefined = frame.partial ? (!changedPage && !newPixels && lastSample?.cropRetry) || {} : undefined;
          const retry = (cropRetry?.at !== undefined && at >= cropRetry.at) ||
            (!frame.partial && lastSaved?.page === frame.pageKey && lastSaved.retryVision && at >= retryTitleAt);
          // A settled PDF page is worth reading promptly. A video can change on every sample.
          if (changedPage || pendingDetail || (newPixels && (changingImage === digest || intervalElapsed)) || (retry && intervalElapsed)) {
            if (cropRetry) delete cropRetry.at;
            lastSample = { app:frame.app, page:frame.pageKey, digest, paper, document, at, generation, cropRetry, reply:frame.visibleReply };
            changingImage = undefined;
            const sample: Sample = { frame, capturedAt:stamp, targetTaskId, generation, rules, pageVisit, cropRetry };
            const documentOwner = !header && frame.document && changedPage ? await identifyDocument?.(frame.document) : undefined;
            if (header && changedPage) {
              // Save a verified transition on the capture loop. Slow model work for
              // other apps cannot delay it or evict it from the bounded image queue.
              await record(sample, true);
              pendingDetail = header;
            } else if (documentOwner) {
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
        if (consecutiveTimeouts >= 3 && at >= nextReopenAt) {
          // A single slow window only loses its own sample. A stuck helper can be
          // reopened without changing the session, privacy rules, task or AI listener.
          nextReopenAt = at + 120_000;
          consecutiveTimeouts = 0;
          await device.close();
          signal.throwIfAborted();
          device = await openSession();
          signal.throwIfAborted();
        }
        await delay(pollMs, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) failure = messageOf(error);
    } finally {
      controller.abort();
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
    await trackPolicyIO(save(record,session.signal));
    if (current === session && !session.signal.aborted) {
      status.savedCount++;
      if (!status.lastSavedAt || capturedAt >= status.lastSavedAt) status.lastSavedAt = capturedAt;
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
