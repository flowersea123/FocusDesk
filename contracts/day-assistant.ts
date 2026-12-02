/** The question and chat transcript never form part of the canonical day data. */
export type DayEvidenceKind = 'confirmed-note' | 'confirmed-reading' | 'screen-observation' | 'visible-draft' |
  'visible-text' | 'window-title' | 'foreground-only' | 'ai-question' | 'ai-reply' | 'ai-run' |
  'focus-timer' | 'capture-gap' | 'task-status' | 'project-progress' | 'calendar-item' | 'coverage' |
  'experiment-plan' | 'experiment-feedback';

export interface DaySource {
  id: string;
  kind?: DayEvidenceKind;
  source: string;
  text: string;
  /** UTC source instant or clipped interval start. Absent for facts known only to the day. */
  at?: string;
  to?: string;
  localTime?: string;
  localEnd?: string;
}

export interface DayEvidence extends DaySource {
  kind: DayEvidenceKind;
  topicId?: string;
  taskId?: string;
  turnId?: string;
  /** AI excerpt clocks name the recording endpoint that supports the text. */
  timeBasis?: 'source-run-start' | 'source-finished-reply';
  /** A long stored excerpt continues in contiguous, individually citable pieces. */
  part?: number;
  parts?: number;
  seconds?: number;
  status?: string;
}

export interface DayEvidencePage {
  number: number;
  from?: string;
  to?: string;
  subjects: string[];
  sources: string[];
  kinds: DayEvidenceKind[];
  evidence: DayEvidence[];
}

export interface DayTopic {
  id: string;
  title: string;
  pages: number[];
  sources: string[];
  /** Includes continued pieces of long excerpts and weak records kept for navigation. */
  count: number;
  /** Content describes a source. It does not confirm the user's attention or completion. */
  support: 'content' | 'metadata-only';
  contentCount: number;
  /** One citation per content record, in chronological order, starting with its first piece. */
  orderedContentIds: string[];
  firstObservedAt?: string;
  lastObservedAt?: string;
}

export interface DayContext {
  schemaVersion: 1;
  date: string;
  today: string;
  timezone: string;
  coverage: {
    partial: boolean;
    trackingSince: string;
    aiUnavailable: boolean;
    captureGapCount: number;
    unclassifiedPoints: number;
    evidenceId: string;
  };
  totals: {
    evidenceCount: number;
    focusTimerSeconds: number;
    foreground: { app: string; seconds: number }[];
  };
  taskSnapshot: { asOfDate: string; appliesToReview: boolean; taskEvidenceIds: string[] };
  topics: DayTopic[];
  pages: DayEvidencePage[];
}

export interface DayChatMessage { role: 'user' | 'assistant'; text: string }
export interface DayAnswerParagraph { text: string; sourceIds: string[] }
export interface DayAnswer { date: string; paragraphs: DayAnswerParagraph[]; sources: DaySource[] }
