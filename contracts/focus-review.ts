import type { AttributionInfo } from './activity-attribution.ts';
import type { CaptureGapReason } from './foreground-recorder.ts';
import { checkpointSourceLabel, isReaderObservation, type ActivityEvidence, type ArxivPaper, type ReadingPosition, type CheckpointSource } from './screen-checkpoint.ts';
import { observedScreenTopic } from './visible-topic.ts';

export interface ReviewObservation {
  attribution?: AttributionInfo;
  source?: CheckpointSource;
  detailSource?: 'window-title';
  pageTitle?: string;
  appName?: string;
  taskId?: string | null;
  activityEvidence?: ActivityEvidence;
  paper?: ArxivPaper;
  readingDocument?: string;
  readingSection?: string;
  readingPosition?: ReadingPosition;
  readingConfirmed?: true;
  completedParts?: string[];
  progress?: { percent: number; evidence: string } | null;
  id: string;
  at: string;
  summary: string;
  nextStep?: string;
}

/** Older integrations supply manually confirmed observations without a source field. */
export type ConfirmedObservation = ReviewObservation;

export interface ReviewSegment {
  taskId: string;
  title: string;
  from: string;
  to: string;
  seconds: number;
  end: 'running' | 'stopped' | 'expired' | 'unobserved' | 'continued';
}

export interface ReviewExperiment {
  date: string;
  plan: string;
  outcome: string;
  revision: string;
  reviewedOn?: string;
}

/** Current saved text, projected only on its known feedback date; this is not a revision history. */
export interface ReviewExperimentFeedback {
  planDate: string;
  reviewedOn: string;
  plan: string;
  outcome: string;
}

export interface AppSession {
  appName: string;
  from: string;
  to: string;
  seconds: number;
}

export interface AiConversationFields {
  conversationId?: string;
  conversationTurnId?: string;
  conversationTitle?: string;
  userExcerpt?: string;
  assistantExcerpt?: string;
}

/** A running source stays current only while its actual signals continue. */
export const AI_RUN_FRESHNESS_MS = 30_000;

export interface TurnSummary { title:string; summary:string }

export interface AiSession extends AiConversationFields {
  /** Original private journal bounds, before a day/read window clips the run track. */
  sourceFrom?: string;
  sourceTo?: string;
  turnSummary?: TurnSummary;
  attribution?: AttributionInfo;
  taskId?: string;
  taskTitle?: string;
  runId: string;
  appName: string;
  title: string;
  from: string;
  to: string;
  state: 'running' | 'finished' | 'interrupted';
}

export interface DailyWorkActivity {
  title: string;
  completedItems: { document: string; label: string }[];
  answeredItems?: { document: string; label: string }[];
  events: { at: string; kind: 'work' | 'reading' | 'discussion'; text: string; source: string; evidence: string }[];
}

/** A source-backed point in time. A gap between two points is not measured activity. */
export interface ActivityStorylineEvidence {
  id: string;
  /** Supporting original run bounds do not establish an exact human input time. */
  sourceRunId?: string;
  sourceFrom?: string;
  origin?: 'ai-session';
  /** observed-material attests identity only, without a page, outcome or duration. */
  basis?: 'observed' | 'observed-material' | 'ai-question' | 'ai-reply';
  at: string;
  source: string;
  description: string;
}

export interface ActivityStorylineSegment {
  from: string;
  to: string;
  evidence: ActivityStorylineEvidence[];
}

export interface ActivityStoryline {
  id: string;
  evidenceKind?: 'screen-text';
  title: string;
  progress: string;
  taskId?: string;
  taskTitle?: string;
  segments: ActivityStorylineSegment[];
}

export interface ActivityStorylines {
  goals: ActivityStoryline[];
  unknownCount: number;
}

export interface FocusReview {
  date: string;
  today: string;
  timezone: string;
  trackingSince: string;
  partial: boolean;
  totalSeconds: number;
  sessions: ReviewSegment[];
  appSessions?: AppSession[];
  captureGaps?: { from: string; to: string; seconds: number; reason: CaptureGapReason }[];
  aiSessions?: AiSession[];
  aiUnavailable?: boolean;
  aiConversationSummaries?: Record<string, string>;
  workActivities?: DailyWorkActivity[];
  storylines?: ActivityStorylines;
  observations: ReviewObservation[];
  summary: string;
  suggestion: { action: string; evidence: string; checkpointId?: string } | null;
  experiment: ReviewExperiment | null;
  previousExperimentDate: string | null;
  pendingExperiments?: Pick<ReviewExperiment, 'date' | 'plan'>[];
  experimentFeedbacks?: ReviewExperimentFeedback[];
  earliestNewExperimentDate?: string;
}

function shortDuration(seconds: number) {
  if (seconds < 60) return String(seconds) + ' 秒';
  return Math.floor(seconds / 60) + ' 分钟';
}

export function isPartialWindowFallback(summary:string) {
  return /^前台窗口部分可见[，,]\s*尚未核实具体活动[。.！!]?$/u.test(summary.trim());
}

/** The raw observation remains available in history. Only automatic text needs interpretation. */
export function reviewObservationSummary(row:Pick<ReviewObservation,'source'|'summary'|'activityEvidence'|'paper'|'readingDocument'|'pageTitle'>) {
  if (row.source !== 'automatic') return row.summary;
  const topic = observedScreenTopic(row);
  if (topic !== undefined) return topic ? '画面文字 · ' + topic : '';
  if (isPartialWindowFallback(row.summary)) {
    const document = row.readingDocument || row.paper?.title || row.activityEvidence?.title;
    if (document) return '记录到的文档 · ' + document;
    if (row.pageTitle) return '窗口标题 · ' + row.pageTitle;
    return '';
  }
  return row.summary;
}

export function summarizeReview(sessions: ReviewSegment[], total: number, observations: ReviewObservation[], appSessions: AppSession[]) {
  const evidence = observations.flatMap(row => {
    const summary = reviewObservationSummary(row);
    return summary ? [{...row,summary}] : [];
  });
  const last = evidence.at(-1);
  const observationName = (o: ReviewObservation) => isReaderObservation(o) ? '论文阅读器记录' : '屏幕观察';
  const includesReader = evidence.some(isReaderObservation);
  const most = sessions.reduce((best, s) => !best || s.seconds > best.seconds ? s : best, null as ReviewSegment | null);
  const timer = most ? '共 ' + sessions.length + ' 段计时，合计 ' + shortDuration(total) + '。' +
    '最长一段用于「' + most.title + '」。' : '这一天没有留下专注计时记录。';
  const appTotals = new Map<string, number>();
  for (const session of appSessions) appTotals.set(session.appName, (appTotals.get(session.appName) ?? 0) + session.seconds);
  const longestApp = [...appTotals].sort((a, b) => b[1] - a[1])[0];
  const appSummary = longestApp ? '记录到的前台应用中，' + longestApp[0] + ' 的时长最多，合计 ' +
    shortDuration(Math.floor(longestApp[1])) + '。' : '';
  const summary = (most || !appSummary ? timer : '') + appSummary + (last ? '最近一次' + checkpointSourceLabel(last.source) + '的' + observationName(last) + '写道：“' + last.summary + '”' :
    observations.length ? '采样没有读到足够的内容。' : '');
  let next: ReviewObservation | undefined;
  for (let i = observations.length - 1; i >= 0; i--) {
    if (observations[i].nextStep?.trim()) { next = observations[i]; break; }
  }
  let suggestion: FocusReview['suggestion'] = null;
  if (next) {
    const text = reviewObservationSummary(next);
    suggestion = {action:next.nextStep!,checkpointId:next.id,evidence:'来自' + checkpointSourceLabel(next.source) + '的' + observationName(next) + (text ? '：“' + text + '”' : '。')};
  }
  else if (most) suggestion = {
    action: '下次开始「' + most.title + '」前，写下一项能在一段计时内检查的成果。结束后记下是否做到。',
    evidence: '该任务今天有一段 ' + shortDuration(most.seconds) + ' 的计时记录。',
  };
  else if (last) suggestion = {
    action: includesReader ? '下次阅读时从记录的页码继续。' : '下次开始前写下要完成的一个动作，结束时再确认一次屏幕观察，核对前后的变化。',
    evidence: '这一天有 ' + evidence.length + (includesReader ? ' 条可回看的页面记录。' : ' 条可回看的屏幕观察。'),
  };
  return { summary, suggestion };
}
