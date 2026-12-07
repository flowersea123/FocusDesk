import {projectReviewEcho} from './review-echo.ts';
import type { AttributionInfo } from './activity-attribution.ts';
import type { CaptureGapReason } from './foreground-recorder.ts';
import { checkpointSourceLabel, isReaderObservation, validReadingDocument, type ActivityEvidence, type ArxivPaper, type ReadingPosition, type CheckpointSource } from './screen-checkpoint.ts';
import { observedScreenTopic, isPrivateVisibleText, isReportedActivity } from './visible-topic.ts';
import { calendarDay } from './calendar.ts';

export interface ReviewObservation {
  attribution?: AttributionInfo;
  source?: CheckpointSource;
  detailSource?: 'window-title';
  pageTitle?: string;
  appName?: string;
  taskId?: string | null;
  activityEvidence?: ActivityEvidence;
  /** Optional opaque continuity hint; never a display title or task identity. */
  screenVisitId?: string;
  sourceScope?: 'visible-desktop';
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

/** A generated subject and a caption copied from the page have different evidential weight. */
export function screenExcerptCaption(detail: ActivityEvidence) {
  if (detail.titleSource === 'visible-heading') return {text:'画面标题《' + detail.title + '》', weak:false};
  if (detail.titleSource === 'excerpt-topic') return {text:'摘录主题 · ' + detail.title, weak:false};
  // Some legacy captures used the speaker's opening sentence as the title.
  // Repeating that sentence on screen establishes the quotation, not a work topic.
  if (!detail.titleSource && isReportedActivity(detail.title)) return {text:'画面摘录',weak:true};
  // Older captures could select a cropped opening sentence as the heading. Retain its
  // original record, but do not promote a clause with no corroborating excerpt to a goal.
  const legacyClause = !detail.titleSource && /(?:^|\s)(?:…|\.{3})|(?:…|\.{3})$|\S.{3}[,，;；。!?！？]\s*\S.{3}/u.test(detail.title) &&
    !detail.visibleLines?.some(line => line.includes(detail.title));
  if (detail.titleSource === 'fragment-label' || legacyClause || (!detail.titleSource&&/^(?:可见答复片段|查看可见答复片段|画面摘录)$/u.test(detail.title))) {
    const suffix=detail.titleSource==='fragment-label'&&detail.title.startsWith('本屏可见 · ')?detail.title.slice('本屏可见 · '.length):'';
    function supported(objects:string[]) {
      const matches=objects.map(object=>{
        if(!object.trim()||object!==object.trim()||object.length>80||isPrivateVisibleText(object)||!validReadingDocument(object))return [];
        return (detail.visibleLines??[]).flatMap((line,i)=>{
          if(isPrivateVisibleText(line))return [];
          for(let at=line.indexOf(object);at>=0;at=line.indexOf(object,at+1)) {
            if(!(/[A-Za-z0-9]/u.test(object[0])&&/[A-Za-z0-9]/u.test(line[at-1]??''))&&
              !(/[A-Za-z0-9]/u.test(object.at(-1)!)&&/[A-Za-z0-9]/u.test(line[at+object.length]??'')))return [i];
          }
          return [];
        });
      });
      return objects.length>=1&&objects.length<=2&&new Set(objects).size===objects.length&&matches.every(rows=>rows.length)&&
        (objects.length===1||matches[0].some(first=>matches[1].some(second=>first!==second)));
    }
    // A literal expression can itself contain a spaced division sign.
    const objects=supported([suffix])?[suffix]:suffix.split(' / ');
    return {text:supported(objects)?'本屏可见 · '+objects.join(' / '):'画面摘录',weak:true};
  }
  return {text:'记录主题 · ' + detail.title, weak:false};
}

/** A literal preview, not a generated subject. Prefer the source's two richer
 * rows to a short opening transition; full rows remain available unchanged. */
export function screenExcerptPreview(lines:readonly string[]):string {
  const candidates=lines.map((line,index)=>({line,index,weight:(line.match(/\p{Script=Han}/gu)?.length??0)+(line.match(/[A-Za-z0-9]+/gu)?.length??0)*2}))
    .filter(row=>row.line.trim()&&!isPrivateVisibleText(row.line));
  const selected=candidates.sort((a,b)=>b.weight-a.weight||a.index-b.index).slice(0,2).sort((a,b)=>a.index-b.index);
  return '原文：'+selected.map(({line})=>line.length>80?line.slice(0,80).replace(/[\uD800-\uDBFF]$/u,'')+'…':line).join(' / ');
}

/** Project per-frame citations without changing the stored checkpoint or its correction ID. */
function screenReviewSamples(row: ReviewObservation, day: {date?:string;timezone?:string}): ReviewObservation[] {
  const detail = row.activityEvidence;
  if (detail?.readingSource !== 'visible-content' || !detail.visibleFrames?.length) return [row];
  const {visibleFrames,...shared} = detail;
  const frames = day.date && day.timezone
    ? visibleFrames.filter(frame => calendarDay(Date.parse(frame.capturedAt),day.timezone!) === day.date)
    : visibleFrames;
  const wholeVisit = frames.length === visibleFrames.length;
  return frames.map(frame => {
    const activityEvidence:ActivityEvidence = {...shared,visibleLines:frame.lines,
      ...(!wholeVisit ? {title:'画面摘录',titleSource:'fragment-label' as const} : {})};
    return {...row,at:frame.capturedAt,id:frame.capturedAt === row.at ? row.id : row.id + '@' + frame.capturedAt,
      activityEvidence,summary:[screenExcerptCaption(activityEvidence).text,...frame.lines].join(' · ')};
  });
}

/** A later corroborated sequence can cite an excerpt that was already saved at its original clock. */
export function screenReviewObservations(rows:ReviewObservation[], day:{date?:string;timezone?:string}):ReviewObservation[] {
  if (!rows.some(row=>row.activityEvidence?.visibleFrames?.length)) {
    const projected=rows.flatMap(row=>{const kept=projectReviewEcho(row);return kept?[kept]:[];});
    return projected.length===rows.length&&projected.every((row,i)=>row===rows[i])?rows:projected;
  }
  const samples=rows.flatMap(row=>screenReviewSamples(row,day)).flatMap(row=>{const kept=projectReviewEcho(row);return kept?[kept]:[];});
  const covered=new Map<string,Set<string>>();
  const key=(row:ReviewObservation)=>JSON.stringify([row.screenVisitId,row.appName,row.at]);
  const unassigned=(row:ReviewObservation)=>row.source==='automatic' && !!row.screenVisitId && !row.taskId && !row.attribution?.manual;
  for (const row of samples) {
    const detail=row.activityEvidence;
    if (!unassigned(row) || detail?.readingSource!=='visible-content' || !detail.visibleLines || screenExcerptCaption(detail).weak) continue;
    const id=key(row), lines=covered.get(id) ?? new Set<string>();
    for (const line of detail.visibleLines) lines.add(line);
    covered.set(id,lines);
  }
  return samples.flatMap(row=>{
    const detail=row.activityEvidence;
    if (!unassigned(row) || detail?.titleSource!=='fragment-label' || !detail.visibleLines) return [row];
    const seen=covered.get(key(row));
    if (!seen) return [row];
    const lines=detail.visibleLines.filter(line=>!seen.has(line));
    if (!lines.length) return [];
    return [{...row,activityEvidence:{...detail,visibleLines:lines},summary:['画面摘录',...lines].join(' · ')}];
  });
}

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

/** A producer-attested material sighting, without a page, outcome or duration. */
export interface MaterialSighting {title:string; excerpt?:string}

export function validMaterialSighting(value:unknown): value is MaterialSighting {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const material = value as MaterialSighting;
  return Object.hasOwn(material,'title') && Object.keys(material).every(key=>key==='title' || key==='excerpt') &&
    validReadingDocument(material.title) && !isPrivateVisibleText(material.title) &&
    (material.excerpt === undefined || (validReadingDocument(material.excerpt) &&
      material.excerpt.length<=120 && !isPrivateVisibleText(material.excerpt)));
}

/** Render from attested fields. A stored caption never supplies new identity or prose. */
export function materialSightingDescription(material:MaterialSighting):string {
  const caption = '查看《'+material.title+'》';
  if (!material.excerpt) return caption;
  const prefix = ' · 正文提到“';
  const budget = Math.min(120,240-caption.length-prefix.length-1);
  const excerpt = material.excerpt.length<=budget ? material.excerpt :
    material.excerpt.slice(0,budget-1).replace(/[\uD800-\uDBFF]$/u,'')+'…';
  return caption+prefix+excerpt+'”';
}

/** A source-backed point in time. A gap between two points is not measured activity. */
export interface ActivityStorylineEvidence {
  id: string;
  /** Verbatim text from an observed screen whose subject could not be verified. */
  excerptLines?: string[];
  /** A source-quoted object label; remains a weak excerpt, never a work topic. */
  excerptLabel?: string;
  /** Opaque automatic, unassigned source scope; only for display of repeated original text. */
  excerptRepeatKey?: string;
  /** Supporting original run bounds do not establish an exact human input time. */
  sourceRunId?: string;
  sourceFrom?: string;
  origin?: 'ai-session';
  /** observed-material attests identity only, without a page, outcome or duration. */
  basis?: 'observed' | 'observed-material' | 'ai-question' | 'ai-reply';
  /** Set only by the material producer; legacy evidence may omit it. */
  material?: MaterialSighting;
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

/** Read-only projection of measured foreground spans; never a task or topic duration. */
export interface ForegroundCoveragePeriod {
  from:string; to:string; seconds:number;
  kind:'foreground' | 'capture-gap' | 'unobserved';
  appName?:string;
  reason?:CaptureGapReason | 'conflicting-apps';
  bodyEvidence:{id:string;at:string}[];
  titles:{id:string;at:string;title:string}[];
}
export interface ForegroundCoverage {
  from:string; to:string;
  foregroundSeconds:number;
  periods:ForegroundCoveragePeriod[];
}

/** A display subject organized from cited screen excerpts; never measured work. */
export type ExcerptSubject = {title:string; evidenceIds:string[]};

export interface FocusReview {
  date: string;
  today: string;
  timezone: string;
  trackingSince: string;
  partial: boolean;
  totalSeconds: number;
  sessions: ReviewSegment[];
  appSessions?: AppSession[];
  foregroundCoverage?: ForegroundCoverage;
  excerptSubjects?: ExcerptSubject[];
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
export function reviewObservationSummary(row:Pick<ReviewObservation,'source'|'summary'|'activityEvidence'|'paper'|'readingDocument'|'pageTitle'> & Partial<Pick<ReviewObservation,'attribution'|'readingConfirmed'>>) {
  const projected=projectReviewEcho(row);
  if(!projected)return '';
  row=projected;
  if (row.source !== 'automatic') return row.summary;
  const detail = row.activityEvidence;
  if (detail?.readingSource === 'visible-content' && detail.visibleLines?.length) {
    return [screenExcerptCaption(detail).text,...detail.visibleLines].join(' · ');
  }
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
  observations=screenReviewObservations(observations,{});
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
