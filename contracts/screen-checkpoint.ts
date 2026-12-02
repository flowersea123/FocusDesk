import type { AttributionInfo } from './activity-attribution.ts';
export type CheckpointSource = 'manual' | 'automatic';
export const PAPER_READER = 'FocusDesk 论文阅读器';
export function isReaderObservation(row: { appName?: string; source?: CheckpointSource; paper?: ArxivPaper }): boolean {
  return row.source === 'automatic' && row.appName === PAPER_READER && row.paper?.view === 'pdf';
}

/** Visible activity on a working document or reading material, independent of task ownership. */
export interface ActivityEvidence {
  kind: 'work' | 'reading';
  /** A visible reply or a topic read from exposed text, independent of completion. */
  readingSource?: 'ai-reply' | 'visible-topic';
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
  /** Display name of the frontmost application for a desktop recording. */
  appName?: string;
  /** Page title reported by the foreground application at capture time. */
  pageTitle?: string;
  paper?: ArxivPaper;
  /** Browser address evidence ruled out an arXiv identity written in the title. */
  paperTitleContradicted?: true;
  activityEvidence?: ActivityEvidence;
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
  return Object.keys(item).every(key => ['kind','title','subject','section','readingSource','workSource','position','answeredItems','completedItems'].includes(key)) &&
    (item.kind === 'work' || item.kind === 'reading') && validReadingDocument(item.title) &&
    (item.readingSource === undefined || (item.kind === 'reading' &&
      (item.readingSource === 'ai-reply' || item.readingSource === 'visible-topic'))) &&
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
  capacity?: {used:number; limit:number; archived:number};
}
