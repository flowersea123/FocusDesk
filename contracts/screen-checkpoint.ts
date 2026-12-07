import type { AttributionInfo } from './activity-attribution.ts';
import { isPrivateVisibleText } from './visible-topic.ts';
export const SCREEN_VISIT_EVIDENCE_GAP_MS = 25 * 60_000;
export function validScreenVisitId(value:unknown):value is string {
  return typeof value==='string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(value);
}

export type CheckpointSource = 'manual' | 'automatic';
export const PAPER_READER = 'FocusDesk 论文阅读器';
export const VISIBLE_DESKTOP = '桌面可见材料（应用未定）';
export function desktopExcerptSummary(lines: readonly string[]): string {
  return ('桌面可见原文：' + lines.join(' · ')).slice(0,400);
}
export function isReaderObservation(row: { appName?: string; source?: CheckpointSource; paper?: ArxivPaper }): boolean {
  return row.source === 'automatic' && row.appName === PAPER_READER && row.paper?.view === 'pdf';
}

export type VisibleTitleSource = 'visible-heading' | 'excerpt-topic' | 'fragment-label';

/** Visible activity on a working document or reading material, independent of task ownership. */
export interface ActivityEvidence {
  kind: 'work' | 'reading';
  /** A visible reply or a topic read from exposed text, independent of completion. */
  readingSource?: 'ai-reply' | 'visible-topic' | 'visible-content';
  /** Distinct lines from one visible pane, or from the explicitly timestamped frames below. */
  visibleLines?: string[];
  /** How this label was established; absence on legacy rows remains unknown. */
  titleSource?: VisibleTitleSource;
  /** Original timestamps and excerpts from two or three distinct frames of one foreground visit. */
  visibleFrames?: {capturedAt:string;lines:string[]}[];
  /** The visible layout establishes a draft format, without identifying its document or author. */
  workSource?: 'visible-draft';
  title: string;
  subject?: string;
  section?: string;
  /** Visible page within a reading material, including observations with no task yet. */
  position?: ReadingPosition;
  /** Named questions with a visible personal answer; submission is tracked separately. */
  answeredItems?: string[];
  completedItems?: string[];
}
export interface ReadingPosition { page: number; total: number }
export function readerPageSummary(title: string, position: ReadingPosition) {
  return '正在查看《' + title + '》（第 ' + position.page + ' 页，共 ' + position.total + ' 页）。';
}
/** Only document identity and viewer location are retained from a paper frame. */
export interface ArxivPaper {
  id: string;
  view: 'abstract' | 'pdf';
  title?: string;
  position?: ReadingPosition;
}
export function validArxivId(value: unknown): value is string {
  return typeof value === 'string' &&
    /^(?:\d{2}(?:0[1-9]|1[0-2])\.\d{4,5}|[a-z][a-z.-]{1,30}\/\d{2}(?:0[1-9]|1[0-2])\d{3})(?:v[1-9]\d{0,3})?$/iu.test(value);
}
export function validArxivPaper(value: unknown): value is ArxivPaper {
  if (!value || typeof value !== 'object') return false;
  const paper = value as ArxivPaper;
  return validArxivId(paper.id) && (paper.view === 'abstract' || paper.view === 'pdf') &&
    (paper.title === undefined || (typeof paper.title === 'string' && !!paper.title.trim() &&
      [...paper.title].length <= 400 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(paper.title))) &&
    (paper.position === undefined || (paper.view === 'pdf' && validReadingPosition(paper.position)));
}
export function validReadingPosition(value: unknown): value is ReadingPosition {
  if (!value || typeof value !== 'object') return false;
  const { page, total } = value as ReadingPosition;
  return Number.isInteger(page) && Number.isInteger(total) && page >= 1 && page <= total && total <= 100_000;
}

export function checkpointSourceLabel(source?: CheckpointSource): string {
  return source === 'automatic' ? '自动记录' : '手动确认';
}

/** Earlier records were all reviewed manually and omit source. Only text is stored. */
export interface ScreenCheckpoint {
  /** Read-time metadata; the captured observation retains its original source. */
  attribution?: AttributionInfo;
  id: string;
  source?: CheckpointSource;
  /** Verified application name, or VISIBLE_DESKTOP when the material's application is unknown. */
  appName?: string;
  /** The physical display showed this text, but no individual app was established as its author. */
  sourceScope?: 'visible-desktop';
  /** Page title reported by the foreground application at capture time. */
  pageTitle?: string;
  paper?: ArxivPaper;
  /** Browser address evidence ruled out an arXiv identity written in the title. */
  paperTitleContradicted?: true;
  activityEvidence?: ActivityEvidence;
  /** Opaque local continuity hint for one unassigned neutral-material visit, never an identity or outcome. */
  screenVisitId?: string;
  /** The system supplied the page title while local image analysis was unavailable. */
  detailSource?: 'window-title';
  capturedAt: string;
  taskId: string | null;
  summary: string;
  nextStep: string;
  completedParts?: string[];
  /** Visible document section. Only a separate, explicit reader confirmation completes it. */
  readingSection?: string;
  readingDocument?: string;
  readingPosition?: ReadingPosition;
  readingConfirmed?: true;
  progress: { percent: number; evidence: string } | null;
}

export function validReadingSection(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 64 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export function validReadingDocument(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 180 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export function validActivityEvidence(value: unknown): value is ActivityEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as ActivityEvidence;
  if (item.readingSource === 'visible-content') {
    const lines = item.visibleLines;
    if (!Array.isArray(lines) || lines.length < (item.titleSource==='fragment-label' ? 1 : 2) || lines.length > 4 || !validReadingDocument(item.title) || isPrivateVisibleText(item.title) ||
        item.section !== undefined || item.subject !== undefined || item.position !== undefined ||
        !lines.every(line=>validReadingDocument(line) && line.length<=160 && !isPrivateVisibleText(line))) return false;
    if (lines.length===1 && (!/[.!?。！？][”’」』）)]?$/u.test(lines[0]) || /…|\.{3}/u.test(lines[0]) ||
        ((lines[0].match(/\p{Script=Han}/gu) ?? []).length<10 && (lines[0].match(/[A-Za-z]{2,}/gu) ?? []).length<6))) return false;
    const normalized = [item.title,...lines].map(text=>text.normalize('NFKC').trim().toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,''));
    if (normalized.some(text=>!text) || new Set(normalized).size !== normalized.length) return false;
  } else if (item.visibleLines !== undefined) return false;
  if (item.titleSource !== undefined && (item.readingSource!=='visible-content' ||
      !['visible-heading','excerpt-topic','fragment-label'].includes(item.titleSource))) return false;
  if (item.visibleFrames && item.titleSource!==undefined && item.titleSource!=='excerpt-topic') return false;
  if (item.visibleFrames !== undefined) {
    const frames=item.visibleFrames,lines=item.visibleLines;
    if (item.readingSource!=='visible-content' || !Array.isArray(frames) || frames.length<2 || frames.length>3 || !lines) return false;
    const times:number[]=[];const seen=new Set<string>(),priorLines=new Set<string>();
    for (const frame of frames) {
      if (!frame || typeof frame!=='object' || Object.keys(frame).some(key=>!['capturedAt','lines'].includes(key)) ||
          typeof frame.capturedAt!=='string' || !Number.isFinite(Date.parse(frame.capturedAt)) ||
          new Date(frame.capturedAt).toISOString()!==frame.capturedAt || !Array.isArray(frame.lines) ||
          frame.lines.length<1 || frame.lines.length>2 || new Set(frame.lines).size!==frame.lines.length ||
          !frame.lines.every(line=>typeof line==='string' && lines.includes(line))) return false;
      const time=Date.parse(frame.capturedAt),key=[...frame.lines].sort().join('\n');
      if ((times.length && (time<=times.at(-1)! || time-times.at(-1)!>45_000 || frame.lines.every(line=>priorLines.has(line)))) || seen.has(key)) return false;
      times.push(time);seen.add(key);frame.lines.forEach(line=>priorLines.add(line));
    }
    if (times.at(-1)!-times[0]>90_000 || !lines.every(line=>frames.some(frame=>frame.lines.includes(line)))) return false;
  }
  return Object.keys(item).every(key => ['kind','title','subject','section','readingSource','workSource','position','answeredItems','completedItems','visibleLines','visibleFrames','titleSource'].includes(key)) &&
    (item.kind === 'work' || item.kind === 'reading') && validReadingDocument(item.title) &&
    (item.readingSource === undefined || (item.kind === 'reading' &&
      (item.readingSource === 'ai-reply' || item.readingSource === 'visible-topic' || item.readingSource === 'visible-content'))) &&
    (item.readingSource !== 'visible-topic' || (item.section === undefined && item.position === undefined)) &&
    (item.workSource === undefined || (item.kind === 'work' && item.workSource === 'visible-draft' &&
      item.answeredItems === undefined && item.completedItems === undefined)) &&
    (item.subject === undefined || validReadingDocument(item.subject)) &&
    (item.section === undefined || (item.kind === 'reading' && validReadingSection(item.section))) &&
    (item.position === undefined || (item.kind === 'reading' && validReadingPosition(item.position))) &&
    [item.answeredItems, item.completedItems].every(items => items === undefined ||
      (item.kind === 'work' && Array.isArray(items) && items.length > 0 && items.length <= 8 && items.every(validReadingSection)));
}

export interface CheckpointHistory {
  records: ScreenCheckpoint[];
  hasMore?: true;
  capacity?: {used:number; limit:number; archived:number; overflow?:number};
}
