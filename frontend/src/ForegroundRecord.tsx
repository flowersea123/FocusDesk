import { useCallback, useEffect, useRef, useState } from 'react';
import { CAPTURE_RULE_LIMIT, validCaptureApp, type CaptureMode, type RecorderStatus } from '../../contracts/foreground-recorder';
import { workspaceClock } from './data/workspace-clock';
import { calendarDay } from '../../contracts/calendar';
import { conversationSessionOnDay } from '../../contracts/ai-conversations';
import {AI_RUN_FRESHNESS_MS, type AiSession, type FocusReview} from '../../contracts/focus-review';
import './foreground-record.css';

type Action = 'start' | 'start-ai' | 'stop' | 'target';
type Command = { action: Action; taskId?: string | null } | { action: 'set-capture-mode'; app: string; mode: CaptureMode };
const states = ['idle', 'starting', 'recording', 'stopping', 'error', 'unavailable'];
const validDate = (value: unknown) => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));

function validCaptureInfo({captureRules: rules, captureHealth: health, recognitionSkip}: RecorderStatus) {
  if (recognitionSkip !== undefined && (!recognitionSkip || typeof recognitionSkip.at !== 'string' || !validDate(recognitionSkip.at) ||
    typeof recognitionSkip.partial !== 'boolean' || !Object.hasOwn(skippedRecognition,recognitionSkip.reason))) return false;
  if (rules !== undefined && (!Array.isArray(rules) || rules.length > CAPTURE_RULE_LIMIT ||
      !rules.every(rule => rule && validCaptureApp(rule.app) && ['detail','time-only','skip'].includes(rule.mode)))) return false;
  if (health === undefined) return true;
  return health && ['content','app-only','unavailable'].includes(health.kind) &&
    (health.frameArea === undefined || (health.kind === 'content' && ['window','crop','edge'].includes(health.frameArea))) &&
    typeof health.since === 'string' && validDate(health.since) && validDate(health.lastContentAt) &&
    (health.app === undefined || validCaptureApp(health.app));
}

async function requestStatus(signal: AbortSignal, command?: Command): Promise<RecorderStatus> {
  const response = await fetch('/api/v1/recorder', {
    signal, cache: 'no-store', redirect: 'error',
    ...(command && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }),
  });
  const value = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof value?.error === 'string' ? value.error : value?.error?.message || value?.message || '无法连接本机录制服务。');
  }
  if (!value || !states.includes(value.state) || typeof value.message !== 'string' || typeof value.supported !== 'boolean' ||
      (value.targetTaskId != null && typeof value.targetTaskId !== 'string') ||
      (value.observedTaskId != null && typeof value.observedTaskId !== 'string') ||
      (value.observedAt != null && !validDate(value.observedAt)) ||
      (value.observedVia !== undefined && value.observedVia !== 'paper-reader') ||
      !Number.isSafeInteger(value.savedCount) || value.savedCount < 0 || !validDate(value.lastSavedAt) || !validDate(value.sessionStartedAt) ||
      !['darwin', 'win32', 'linux', 'other'].includes(value.platform) || !validCaptureInfo(value)) throw new Error('本机服务返回的记录状态无法读取。');
  return value;
}

function failureMessage(cause: unknown) {
  return cause instanceof TypeError ? '无法连接本机录制服务。' : cause instanceof Error ? cause.message : '暂时无法读取记录状态。';
}

export function useForegroundRecorder(enabled: boolean, onRecordsChanged: () => void) {
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [pending, setPending] = useState<Command['action'] | null>(null);
  const latest = useRef<RecorderStatus | null>(null);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<AbortController | null>(null);

  const accept = useCallback((value: RecorderStatus) => {
    const previous = latest.current;
    setReadError('');
    if (previous && JSON.stringify(previous) === JSON.stringify(value)) return;
    latest.current = value;
    setStatus(value);
    if (previous?.state !== value.state) setActionError('');
    const savesChanged = previous ? previous.lastSavedAt !== value.lastSavedAt || previous.savedCount !== value.savedCount : value.savedCount > 0;
    if (savesChanged) onRecordsChanged();
  }, [onRecordsChanged]);

  const refresh = useCallback(async () => {
    if (!enabled || reading.current || writing.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const timeout = setTimeout(() => controller.abort('timeout'), 8_000);
    try {
      const snapshot = await requestStatus(controller.signal);
      if (!controller.signal.aborted) accept(snapshot);
    } catch (cause) {
      if (controller.signal.reason === 'timeout') setReadError('读取记录状态超时。');
      else if (!controller.signal.aborted) setReadError(failureMessage(cause));
    } finally {
      clearTimeout(timeout);
      if (reading.current === controller) reading.current = null;
    }
  }, [enabled, accept]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (!disposed) timer = setTimeout(poll, 2_000);
    }
    const onVisible = () => { if (!document.hidden) void refresh(); };
    void poll();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
      reading.current?.abort(); reading.current = null;
      writing.current?.abort(); writing.current = null;
    };
  }, [enabled, refresh]);

  async function send(command: Command) {
    if (!enabled || writing.current) return false;
    const controller = new AbortController();
    writing.current = controller;
    // A read started before this click may still carry the old state.
    reading.current?.abort(); reading.current = null;
    setPending(command.action); setActionError('');
    const timeout = setTimeout(() => controller.abort('timeout'), 60_000);
    try {
      const snapshot = await requestStatus(controller.signal, command);
      if (controller.signal.aborted) return false;
      accept(snapshot);
      return true;
    } catch (cause) {
      if (controller.signal.reason === 'timeout') setActionError('操作回复超时，请查看最新记录状态。');
      else if (!controller.signal.aborted) setActionError(failureMessage(cause));
      return false;
    } finally {
      clearTimeout(timeout);
      if (writing.current === controller) {
        writing.current = null;
        setPending(null);
        void refresh();
      }
    }
  }

  function change(action: Action, taskId?: string | null) {
    return send({ action, ...(action === 'target' ? {taskId: taskId ?? null} : action === 'start' && taskId ? {taskId} : {}) });
  }

  function setCaptureMode(app: string, mode: CaptureMode) {
    return send({action:'set-capture-mode', app, mode});
  }

  return { status, readError, actionError, pending, refresh, change, setCaptureMode };
}

export type RecorderControls = ReturnType<typeof useForegroundRecorder>;

const stateLabel = {
  idle: '待机', starting: '正在启动', recording: '记录中', stopping: '正在停止', error: '记录异常', unavailable: '当前不可用',
};

export function captureStateLabel(status: RecorderStatus) {
  if (status.mode === 'ai') return '仅记录 AI 状态';
  const health = status.captureHealth;
  if (health?.frameArea === 'edge' && !hasCurrentObservation(status)) return '只截到窗口边缘';
  if (health?.kind === 'content' && status.recognitionSkip) return '最近画面仅记时长';
  if (health?.kind === 'content') {
    if (hasCurrentObservation(status)) return '屏幕记录中';
    return status.savedCount ? '正在识别画面' : '等待首条屏幕记录';
  }
  if (health?.kind === 'app-only') return health.reason === 'policy' ? '仅记前台时长' : '前台可见，正文暂不可读';
  if (health?.kind === 'unavailable') {
    if (health.reason === 'window-timeout') return '刚才的窗口读取超时，正在重试';
    if (health.reason === 'screen-locked') return '录制已开启 · 屏幕已锁定';
    return health.reason === 'secure-input' ? '安全输入期间暂停读取屏幕' : '录制已开启 · 等待可记录的窗口';
  }
  return '记录中';
}

/** The recorder can be running while screen content is inaccessible. */
export function RecorderIndicator({ recorder, onInspect }: {recorder: RecorderControls; onInspect: () => void}) {
  const {status, readError} = recorder;
  const state = status?.state;
  let label = state ? stateLabel[state] : '正在读取记录状态';
  let compact = state ? stateLabel[state] : '读取中';
  let tone = 'neutral';
  if (readError) {
    label = '记录状态待确认'; compact = '状态待确认'; tone = 'warning';
  } else if (status?.pendingWrites && state==='recording') {
    label='记录待写入';compact='待写入';tone='warning';
  } else if (status && state === 'recording') {
    const health = status.captureHealth?.kind;
    if (status.mode === 'ai') {
      label = '仅记录 AI 状态'; compact = '仅记 AI'; tone = 'live';
    } else if (health === 'content') {
      label = captureStateLabel(status);
      if (hasCurrentObservation(status)) { compact = label; tone = 'live'; }
      else if (status.captureHealth?.frameArea === 'edge') { compact = '仅窗口边缘'; tone = 'warning'; }
      else if (status.recognitionSkip) { compact = '仅记时长'; tone = 'warning'; }
      else { compact = '等待识别'; }
    } else {
      label = health ? captureStateLabel(status) : '已开启，等待画面状态';
      compact = health === 'app-only' ? '仅记窗口' : '等待画面';
      if (status.captureHealth?.reason === 'screen-locked') compact = '已锁屏';
      if (status.captureHealth?.reason === 'secure-input') compact = '安全输入';
      tone = health ? 'warning' : 'neutral';
    }
  } else if (state === 'idle') { label = '未在记录'; compact = '未记录'; }
  else if (state === 'error' || state === 'unavailable') {
    label = state === 'unavailable' ? '屏幕记录不可用' : '记录异常'; tone = 'warning';
  }
  return <button type="button" className="desk-source" data-tone={tone} data-compact={compact} title={label + '，查看记录控制'}
    aria-label={label + '，查看记录控制'} onClick={onInspect}><i aria-hidden="true"/><span>{label}</span></button>;
}

const skippedRecognition = {
  'unreadable-text':'未能读出足够的画面文字',
  'chat-layout':'未能分清聊天正文、侧栏和输入框',
  'unverified-content':'可见文字不足以确认当前材料',
  'model-unavailable':'本机识别暂时不可用',
} as const;

export function recognitionMessage(status:RecorderStatus) {
  if (status.captureHealth?.frameArea === 'edge' && !hasCurrentObservation(status))
    return '当前只截到窗口边缘，尚未从这张画面确认正文。';
  const skip=status.recognitionSkip;
  if (skip && status.captureHealth?.kind==='content') return (skip.partial ? '最近一次仅取得局部画面。' : '最近一次已取得画面。') +
    skippedRecognition[skip.reason]+'，该次只记录使用时段。';
  return status.captureHealth?.kind==='content' ? '已取得画面，正在核对内容' : '等待识别当前画面…';
}

export function hasCurrentObservation(status?: RecorderStatus | null) {
  if (!status?.observedAt || (status.state === 'recording' && status.mode === 'ai')) return false;
  if (status.state !== 'recording' || !status.captureHealth) return true;
  return (status.captureHealth.kind === 'content' || status.observedVia === 'paper-reader') &&
    Date.parse(status.observedAt) >= Date.parse(status.captureHealth.since);
}

export function RecorderButton({ recorder, taskId }: { recorder: RecorderControls; taskId?: string }) {
  const { status, readError, pending } = recorder;
  const state = status?.state;
  const retryRead = !!readError && state !== 'recording' && state !== 'starting';
  const stop = state === 'recording' || state === 'starting' || state === 'stopping';
  const disabled = !!pending || (!retryRead && (state === 'stopping' || (!stop && (!status?.supported || state === 'unavailable'))));
  const button = pending === 'start' ? '正在启动…' : pending === 'stop' ? '正在停止…' :
    retryRead ? '重新读取状态' : state === 'stopping' ? '正在停止…' : stop ? '停止记录' : '开始记录';
  return <button type="button" className={'recorder-toggle' + (stop ? ' is-active' : '')} disabled={disabled}
        title={stop ? '停止前台画面和 AI 活动记录' : '记录前台画面和已接入的 AI 轮次，更新任务活动和已完成事项'}
        onClick={() => retryRead ? void recorder.refresh() : void recorder.change(stop ? 'stop' : 'start', stop ? undefined : taskId)}>
        <span className="recorder-button-mark" aria-hidden="true" />{button}
    </button>;
}

export function RecorderFeedback({ recorder }: { recorder: RecorderControls }) {
  const { status, readError, actionError } = recorder;
  return <>
    {readError && <p className="recorder-error" role="alert">{readError}</p>}
    {!readError && status?.message && <p className={status.state === 'error' ? 'recorder-error' : 'recorder-note'}
      role={status.state === 'error' ? 'alert' : undefined}>{status.message}</p>}
    {actionError && <p className="recorder-error" role="alert">{actionError}</p>}
  </>;
}

export function readableAiSession(session: AiSession) {
  return typeof session.conversationId === 'string' && !!session.conversationId.trim() &&
    [session.userExcerpt,session.assistantExcerpt].some(text => typeof text === 'string' && !!text.trim());
}

/** An entry point needs current source evidence, not a count of background segments. */
export function currentRecorderAi(review: FocusReview | null, status: RecorderStatus | null, now = Date.now()) {
  if (!review || status?.state !== 'recording' || !status.sessionStartedAt || review.aiUnavailable ||
      review.date !== review.today || !Array.isArray(review.aiSessions)) return null;
  const started = Date.parse(status.sessionStartedAt);
  if (!Number.isFinite(started) || started > now) return null;
  try { if (calendarDay(now,review.timezone) !== review.date) return null; } catch { return null; }
  let latest: {session:AiSession; readable:boolean} | null = null;
  let recent: AiSession | undefined;
  for (const session of review.aiSessions) {
    if (!session || typeof session.runId !== 'string' || !session.runId || typeof session.appName !== 'string' || !session.appName.trim() ||
        !['running','finished','interrupted'].includes(session.state)) continue;
    const from = Date.parse(session.from), to = Date.parse(session.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > now || to > now || to < from || calendarDay(from,review.timezone) !== review.date) continue;
    if (session.state === 'running' && to >= started && now-to <= AI_RUN_FRESHNESS_MS && (!recent || to > Date.parse(recent.to))) recent = session;
    if (from < started) continue;
    // A title or timestamp by itself does not establish a readable conversation.
    const scoped = conversationSessionOnDay(session,review);
    const readable = readableAiSession(scoped);
    if (!latest || (readable && !latest.readable) || (readable === latest.readable && from > Date.parse(latest.session.from))) latest = {session:scoped,readable};
  }
  if (latest?.readable) return {...latest, recent};
  if (recent) return {session:recent, readable:false, recent};
  return latest && {...latest, recent};
}

export function RecorderStatusLine({ recorder, timezone }: { recorder: RecorderControls; timezone: string }) {
  const { status, readError } = recorder;
  const state = status?.state;
  const stop = state === 'recording' || state === 'starting' || state === 'stopping';
  const label = readError ? '状态待确认' : status?.pendingWrites && state==='recording' ? '记录待写入' : status?.state === 'recording' ? captureStateLabel(status) : state ? stateLabel[state] : '正在读取状态…';
  const health = !readError && status?.state === 'recording' && status.mode !== 'ai' ? status.captureHealth : undefined;
  const time = (value: string) => workspaceClock(timezone).format(new Date(value));

  return <div className="recorder-status" aria-live="polite" aria-atomic="true">
      <span className={'recorder-state' + (state === 'recording' && !readError ?
        (status?.mode === 'ai' || (hasCurrentObservation(status) && !status?.pendingWrites)) ? ' is-live' : ' is-limited' : '')}>
        <i aria-hidden="true" />{label}
      </span>
      {health && <span>{health.app && <>{health.app} · </>}<time dateTime={health.since}>{time(health.since)}</time> 起</span>}
      {health?.kind === 'app-only' && health.reason === 'obscured' && <span>当前无法确认哪块画面属于这个窗口，仅记录前台时长。</span>}
      {health?.reason === 'screen-locked' && <span>解锁后会自动尝试读取画面</span>}
      {health?.lastContentAt && health.kind !== 'content' && <span>上次读到画面 <time dateTime={health.lastContentAt}>{time(health.lastContentAt)}</time></span>}
      {status?.sessionStartedAt && stop && <span>开始于 <time dateTime={status.sessionStartedAt}>{time(status.sessionStartedAt)}</time></span>}
      {status && status.mode !== 'ai' && (stop || status.savedCount > 0) && <span>本次已存画面/阅读记录 {status.savedCount} 条</span>}
      {status?.lastSavedAt && <span>上次保存画面/阅读记录 <time dateTime={status.lastSavedAt}>{time(status.lastSavedAt)}</time></span>}
    </div>;
}
