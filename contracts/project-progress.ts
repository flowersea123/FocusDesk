import type { Task } from './daily-overview.ts';
import { screenActivitySummary } from './visible-topic.ts';
import { isReaderObservation, validReadingDocument, validReadingPosition, type CheckpointSource, type ReadingPosition, type ScreenCheckpoint } from './screen-checkpoint.ts';

export interface ProjectPlan {
  taskId: string;
  sections: string[];
  notes?: string[];
  stepEdits?: {section:string; done:boolean}[];
}

export interface ProgressConfig {
  revision: string;
  pinned: string | null;
  plans: ProjectPlan[];
}

export interface ReadingLocation {
  id: string;
  section: string;
  document?: string;
  source: CheckpointSource;
  confirmed: boolean;
  capturedAt: string;
}

/** A user-entered note or an explicit completion recorded for this task. */
export interface Accomplishment {
  text: string;
  source: CheckpointSource;
  removable: boolean;
}

export const MAX_ACCOMPLISHMENTS = 64;
export const MAX_ACCOMPLISHMENT_LENGTH = 160;

export function validAccomplishment(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && [...value].length <= MAX_ACCOMPLISHMENT_LENGTH &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

export function accomplishmentKey(text: string): string {
  const normalized = text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
  return (translations.get(normalized) ?? normalized).toLowerCase();
}

export interface ProjectStatus {
  /** Most recent explicit next step for this task and its original checkpoint. */
  nextStep?: { text:string; capturedAt:string; checkpointId:string; source:CheckpointSource };
  studyActivities?: { at:string; text:string; source:string }[];
  accomplishments?: Accomplishment[];
  /** First unfinished scheduled task to show alongside the pinned project. */
  calendarReminder?: { title: string; count: number };
  taskId: string;
  title: string;
  deviceTitle?: string;
  percent: number | null;
  total: number | null;
  completed: string[];
  remaining: string[];
  evidence: string | null;
  evidenceSource?: CheckpointSource;
  automaticParts?: string[];
  readingBookmark?: { current: ReadingLocation; previous?: ReadingLocation };
  /** The open page in a document, independent of task completion. */
  readingPosition?: ReadingPosition & { document?: string; section?: string };
  latestPaper?: { id: string; title: string; at: string; position?: ReadingPosition };
  /** Today's paper-like window titles. Observations alone provide no completion percentage. */
  paperVisits?: { date: string; count: number; documents: number; minutes: number[]; recent: { title: string; at: string }[] };
  latestObservation?: { summary: string; capturedAt: string; source?: CheckpointSource; document?: string; via?: 'paper-reader' };
}

const translations = new Map(Object.entries({
  '摘要': 'Abstract', '引言': 'Introduction', '绪论': 'Introduction', '相关工作': 'Related Work',
  '方法': 'Method', '实验': 'Experiments', '结果': 'Results', '讨论': 'Discussion', '结论': 'Conclusion',
  methods: 'Method', methodology: 'Method', introductions: 'Introduction', conclusions: 'Conclusion',
}));

const sectionNumber = /^(?:section\s+)?(\d+(?:\.\d+)*)[\s.):、-]+/iu;

export function devicePart(value: string, planSections: readonly string[] = []): string | null {
  const name = value.split('|').at(-1)!.trim();
  if (/^[\x20-\x7e]+$/.test(name)) return name;
  const number = name.match(sectionNumber);
  const english = translations.get(name.replace(sectionNumber, ''));
  if (english) return number ? number[1] + '. ' + english : english;
  const alias = planSections.find(entry => entry.split('|').some(label => sectionKey(label) === sectionKey(name)));
  const shortName = alias?.split('|')[1]?.trim();
  return shortName && /^[\x20-\x7e]+$/.test(shortName) ? shortName : null;
}

function sectionKey(value: string): string {
  const name = value.trim().replace(sectionNumber, '').toLowerCase();
  return (translations.get(name) ?? name).toLowerCase().replace(/\s+/g, ' ').trim();
}

export function validSections(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > 24) return false;
  const seen = new Set<string>();
  return value.every(line => {
    if (typeof line !== 'string' || !line.trim() || line.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(line)) return false;
    const labels = line.split('|').map(chunk => chunk.trim());
    if (labels.length > 2 || labels.some(part => !part || part.length > 64)) return false;
    if (labels.length === 2 && !devicePart(line)) return false;
    const keys = new Set(labels.map(sectionKey));
    if ([...keys].some(k => !k || seen.has(k))) return false;
    keys.forEach(k => seen.add(k));
    return true;
  });
}

function readingState(rows: ScreenCheckpoint[], sections: string[]): Pick<ProjectStatus, 'readingBookmark' | 'readingPosition'> {
  const sectionIndex = (key: string) => sections.findIndex(section => section.split('|').some(alias => sectionKey(alias) === key));
  const documentKey = (name?: string) => name?.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
  const locationKey = (row: ScreenCheckpoint) => JSON.stringify([documentKey(row.readingDocument) || row.id, sectionKey(row.readingSection!)]);
  const visited = new Set<string>();
  const confirmed = new Set<string>();
  let current: ScreenCheckpoint | undefined;
  let previous: ScreenCheckpoint | undefined;
  let position: ProjectStatus['readingPosition'];

  for (const row of rows) {
    if (row.detailSource === 'window-title' || row.activityEvidence?.readingSource === 'visible-topic') continue;
    const doc = documentKey(row.readingDocument);
    const section = row.readingSection;
    const key = section ? sectionKey(section) : '';
    const page = validReadingDocument(row.readingDocument) && validReadingPosition(row.readingPosition) ? row.readingPosition : undefined;

    if (page) {
      const samePage = position && doc === documentKey(position.document) && position.page === page.page && position.total === page.total;
      const knownSection = section ?? (samePage ? position?.section : undefined);
      position = { page: page.page, total: page.total, document: row.readingDocument, ...(knownSection ? {section:knownSection} : {}) };
      if (!section && !samePage) { current = undefined; previous = undefined; }
    } else if (section && position) {
      // A newer heading can retain an earlier page only when both document and section agree.
      position = doc && doc === documentKey(position.document) && position.section && key === sectionKey(position.section)
        ? { ...position, section } : undefined;
    }
    if (!section) continue;

    const visit = JSON.stringify([doc, key]);
    const lastKey = current?.readingSection ? sectionKey(current.readingSection) : '';
    if (!doc || doc !== documentKey(current?.readingDocument)) previous = undefined;
    else if (key !== lastKey) {
      const from = sectionIndex(lastKey), to = sectionIndex(key);
      const forward = from >= 0 && to >= 0 ? to > from : !visited.has(visit);
      previous = forward ? current : undefined;
    }
    visited.add(visit);
    current = row;
    if (row.readingConfirmed) confirmed.add(locationKey(row));
  }

  function location(row: ScreenCheckpoint): ReadingLocation {
    return { id: row.id, section: row.readingSection!, ...(row.readingDocument ? {document:row.readingDocument} : {}),
      source: row.source ?? 'manual', capturedAt: row.capturedAt, confirmed: confirmed.has(locationKey(row)) };
  }
  return {
    ...(position ? {readingPosition:position} : {}),
    ...(current ? {readingBookmark:{current:location(current), ...(previous ? {previous:location(previous)} : {})}} : {}),
  };
}

export function projectStatus(task: Task, plan: ProjectPlan | undefined, records: ScreenCheckpoint[]): ProjectStatus {
  const rows = records.filter(row => row.taskId === task.id)
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
  const observed = new Map<string, string>();
  const reviewed = new Set<string>();
  const sections = plan?.sections ?? [];
  const entries = new Map<string, Accomplishment>();
  function add(text:string, source:CheckpointSource, removable = false, key = accomplishmentKey(text)) {
    const existing = entries.get(key);
    if (!existing || (source === 'manual' && existing.source === 'automatic')) {
      entries.set(key, {text, source, removable});
    }
  }
  for (const text of plan?.notes ?? []) add(text, 'manual', true);
  const planned = new Set(sections.flatMap(section => section.split('|').map(sectionKey)));
  for (const row of rows) {
    if (row.detailSource === 'window-title') continue;
    if (row.readingConfirmed && row.readingSection) {
      const key = sectionKey(row.readingSection);
      observed.set(key, row.readingSection);
      reviewed.add(key);
      if (!planned.has(key)) {
        const document = row.readingDocument ? '《' + row.readingDocument + '》' : '';
        add('读完' + document + ' ' + row.readingSection, 'manual');
      }
    }
    for (const part of row.completedParts ?? []) {
      const key = sectionKey(part);
      observed.set(key, part);
      if (row.source !== 'automatic') reviewed.add(key);
      if (!planned.has(key)) add(part, row.source ?? 'manual', false, key);
    }
  }

  const observation = rows.filter(row => row.detailSource !== 'window-title' && row.summary?.trim()).at(-1);
  // A window title or an empty observation must not erase yesterday's unfinished action.
  // Switching to another known document invalidates a next step attached to the old one.
  let nextStep: ProjectStatus['nextStep'];
  let nextDocument: string | undefined;
  for (const row of rows) {
    if (row.detailSource === 'window-title' || row.activityEvidence?.readingSource === 'visible-topic') continue;
    const document = (row.paper?.id || row.readingDocument || row.activityEvidence?.title)?.normalize('NFKC').toLowerCase();
    if (document && nextDocument && document !== nextDocument) nextStep = undefined;
    if (row.nextStep?.trim()) {
      nextStep = {text:row.nextStep.trim(),capturedAt:row.capturedAt,checkpointId:row.id,source:row.source ?? 'manual'};
      nextDocument = document;
    }
  }
  const identity = { taskId:task.id, title:task.title, ...(task.device_title ? {deviceTitle:task.device_title} : {}), ...readingState(rows, sections),
    ...(nextStep && task.status !== 'done' ? {nextStep} : {}),
    ...(observation ? {latestObservation:{summary:screenActivitySummary(observation), capturedAt:observation.capturedAt, source:observation.source ?? 'manual',
      ...(isReaderObservation(observation) ? {via:'paper-reader' as const} : {}),
      ...(observation.activityEvidence?.kind === 'reading' && observation.activityEvidence.readingSource !== 'visible-topic'
        ? {document:observation.activityEvidence.title} : {})}} : {}) };
  if (sections.length) {
    const completed: string[] = [];
    const remaining: string[] = [];
    for (const section of sections) {
      const found = plan?.stepEdits?.find(edit => edit.section === section)?.done ?? section.split('|').some(name => observed.has(sectionKey(name)));
      (found ? completed : remaining).push(section);
    }
    const automaticParts = completed.filter(s => !plan?.stepEdits?.some(edit => edit.section === s) && !s.split('|').some(name => reviewed.has(sectionKey(name))));
    for (const section of completed) add(section.split('|')[0].trim(), automaticParts.includes(section) ? 'automatic' : 'manual');
    return {
      ...identity, accomplishments:[...entries.values()], percent: Math.round(100 * completed.length / sections.length),
      total: sections.length, completed, remaining, evidence: null,
      automaticParts,
    };
  }

  const latest = rows.filter(row => row.progress !== null).at(-1);
  const progress = latest?.progress;
  return {
    ...identity, accomplishments:[...entries.values()], percent: progress?.percent ?? null, total: null,
    completed: [...observed.values()], remaining: [], evidence: progress?.evidence ?? null,
    ...(progress ? { evidenceSource: latest?.source ?? 'manual' } : {}),
    automaticParts: [...observed].filter(([key]) => !reviewed.has(key)).map(([, name]) => name),
  };
}
