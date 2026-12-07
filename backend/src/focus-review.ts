import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { FOCUS_DURATION_MS, isFocusDurationMinutes, MAX_OVERVIEW_BYTES, type DailyOverview, type FocusSession } from '../../contracts/daily-overview.ts';
import { createAiActivityJournal } from './ai-activity.ts';
import { summarizeReview } from '../../contracts/focus-review.ts';
import {isCaptureGapReason, type CaptureGapReason} from '../../contracts/foreground-recorder.ts';
import type { ReviewObservation, FocusReview, ReviewExperiment, ReviewSegment } from '../../contracts/focus-review.ts';

const DAY = 86_400_000;
const RETENTION = 90 * DAY;
const MAX_SESSIONS = 4096;
const MAX_BYTES = 4 * 1024 * 1024;
// 4,096 AI spans can each include two bounded Unicode excerpts.
const AI_MAX_BYTES = 16 * 1024 * 1024;
const CHECKPOINT_MS = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

export class ReviewInputError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

interface Segment {
  taskId: string;
  title: string;
  start: number; // Original Hub timer, kept for idempotent reconciliation.
  plannedEnd?: number; // Absent in the original fixed-duration journal.
  from: number;  // Time covered by the recorder.
  seen: number;  // Last durable observation or actual end.
  end: Exclude<ReviewSegment['end'], 'continued'>;
}

interface Interval { from: number; to: number }
interface AppSpan extends Interval { appName: string }
interface CaptureGap extends Interval { reason: 'secure-input' }

interface Journal {
  appSpans?: AppSpan[];
  captureGaps?: CaptureGap[];
  // Older Hubs validate the reasons inside captureGaps. Keep their field readable on rollback.
  screenLocks?: Interval[];
  version: 1;
  since: number;
  sessions: Segment[];
  experiments: ReviewExperiment[];
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const midnight = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(midnight) && iso(midnight).slice(0, 10) === value;
}

function offset(zone: string) {
  // These are the two civil time zones supported by the Hub task source.
  if (zone === 'Asia/Shanghai') return 8 * 3_600_000;
  if (zone === 'UTC') return 0;
  throw new ReviewInputError('回顾时区无效。');
}

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) < 8.64e15 - RETENTION;
}

function segmentEnd(segment: Segment): number {
  return segment.plannedEnd ?? segment.start + FOCUS_DURATION_MS;
}

function validIntervals<T extends Interval>(spans: T[] | undefined, valid: (span: T) => boolean) {
  return spans === undefined || (Array.isArray(spans) && spans.length <= MAX_SESSIONS &&
    spans.every((s, i) => s && validTime(s.from) && validTime(s.to) && s.to > s.from &&
      (i === 0 || s.from >= spans[i - 1].to) && valid(s)));
}

/** Retries may overlap an already durable interval. Never bridge an unsampled gap. */
function appendInterval<T extends Interval>(spans: T[], row: T, same: (previous: T) => boolean): T[] {
  const last = spans.at(-1);
  const from = Math.max(row.from, last?.to ?? row.from);
  if (row.to <= from) return spans;
  if (last && row.from === last.to && same(last)) return [...spans.slice(0, -1), { ...last, to: row.to }];
  return [...spans, { ...row, from }];
}

function withinDay(s: Interval, begin: number, end: number, now: number) {
  const from = Math.max(s.from, begin);
  const to = Math.min(s.to, end, now);
  return to > from ? { from: iso(from), to: iso(to), seconds: (to - from) / 1000 } : undefined;
}

function validSegment(s: Segment): boolean {
  return s && typeof s.taskId === 'string' && typeof s.title === 'string' &&
    validTime(s.start) && validTime(s.from) && validTime(s.seen) &&
    (s.plannedEnd === undefined || (validTime(s.plannedEnd) && isFocusDurationMinutes((s.plannedEnd - s.start) / 60_000))) &&
    s.start <= s.from && s.from <= s.seen && s.seen <= segmentEnd(s) &&
    ['running', 'stopped', 'expired', 'unobserved'].includes(s.end);
}

function validExperiment(e: ReviewExperiment): boolean {
  return e && validDate(e.date) && typeof e.plan === 'string' && e.plan.trim().length > 0 && e.plan.length <= 240 &&
    typeof e.outcome === 'string' && e.outcome.length <= 480 && typeof e.revision === 'string' && e.revision.length > 0 &&
    (e.reviewedOn === undefined || (validDate(e.reviewedOn) && e.reviewedOn >= e.date));
}

function keepExperiment(entry: ReviewExperiment, earliest: string) {
  return !entry.outcome || (entry.reviewedOn ?? entry.date) >= earliest;
}

function earliestExperimentDate(at: number, zone: string) {
  return iso(at + offset(zone) - RETENTION).slice(0, 10);
}

async function readSmallFile(file: string, max: number) {
  const fd = await open(file, 'r');
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > max) throw new Error('Local record is not a supported size.');
    const buf = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buf.length) {
      const { bytesRead } = await fd.read(buf, length, buf.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size) throw new Error('Local record changed while reading.');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, length)));
  } finally { await fd.close(); }
}

async function load(file: string, activated: number): Promise<Journal> {
  let data;
  try { data = await readSmallFile(file, MAX_BYTES); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, since: activated, sessions: [], experiments: [] };
    throw new ReviewInputError('每日回顾记录无法读取，原文件已保留。', 503);
  }
  if (data?.version !== 1 || !validTime(data.since) || !Array.isArray(data.sessions) || data.sessions.length > MAX_SESSIONS ||
      !validIntervals(data.appSpans, (s: AppSpan) => typeof s.appName === 'string' && s.appName.length > 0 && s.appName.length <= 120) ||
      !validIntervals(data.captureGaps, (s: CaptureGap) => s.reason === 'secure-input') ||
      !validIntervals(data.screenLocks, () => true) ||
      !data.sessions.every((s: Segment, i: number) => validSegment(s) && (s.end !== 'running' || i === data.sessions.length - 1)) ||
      !Array.isArray(data.experiments) || !data.experiments.every(validExperiment)) {
    throw new ReviewInputError('每日回顾记录格式无效，原文件已保留。', 503);
  }
  return data;
}

async function store(file: string, data: unknown, maxBytes = MAX_BYTES) {
  // One Hub owns this journal. A crash may leave one uncommitted staging file,
  // which is never used as a published record and is replaced on the next write.
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.tmp');
  const text = JSON.stringify(data);
  try {
    if (Buffer.byteLength(text) > maxBytes) throw new Error('Journal full');
    try { await unlink(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const fd = await open(temp, 'wx', 0o600);
    try { await fd.writeFile(text); await fd.sync(); } finally { await fd.close(); }
    await rename(temp, file);
  } catch {
    throw new ReviewInputError('每日回顾保存失败，请检查数据目录并重试。', 503);
  } finally { await unlink(temp).catch(() => undefined); }
}

function trim(data: Journal, now: number, zone: string) {
  const floor = now - RETENTION;
  // Keep the midnight at the edge of retention intact.
  const limit = Math.floor(floor / DAY) * DAY - 8 * 3_600_000;
  data.since = Math.max(data.since, limit);
  data.sessions = data.sessions.filter(s => s.seen >= limit);
  if (data.sessions.length > MAX_SESSIONS) {
    data.since = Math.max(data.since, data.sessions[data.sessions.length - MAX_SESSIONS - 1].seen);
    data.sessions = data.sessions.slice(-MAX_SESSIONS);
  }
  if (data.appSpans) data.appSpans = data.appSpans.filter(s => s.to >= limit).slice(-MAX_SESSIONS);
  if (data.captureGaps) data.captureGaps = data.captureGaps.filter(s => s.to >= limit).slice(-MAX_SESSIONS);
  if (data.screenLocks) data.screenLocks = data.screenLocks.filter(s => s.to >= limit).slice(-MAX_SESSIONS);
  const earliest = earliestExperimentDate(now, zone);
  data.experiments = data.experiments.filter(e => keepExperiment(e, earliest));
}

/** The Hub's existing data lock gives this sidecar one writer. Call observe only with a successful, authoritative Hub snapshot. */
export function createFocusReview(dataPath: string, { now = Date.now }: { now?: () => number } = {}) {
  const file = path.resolve(dataPath) + '.focus-review.json';
  const aiFile = path.resolve(dataPath) + '.ai-activity.json';
  const aiActivity = createAiActivityJournal({
    read: () => readSmallFile(aiFile, AI_MAX_BYTES), write: value => store(aiFile, value, AI_MAX_BYTES),
  });
  const activated = now();
  let journal: Journal | undefined;
  let reconciled = false;
  let latestZone = 'Asia/Shanghai';
  let lastObservation = -Infinity;
  let coverageDirty = false;
  let coverageSavedAt = -Infinity;
  let queue = Promise.resolve();

  function run<T>(job: (data: Journal) => Promise<T>): Promise<T> {
    const result = queue.then(async () => {
      journal ??= await load(file, activated);
      return job(journal);
    });
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function persist(data: Journal, at: number) {
    trim(data, at, latestZone);
    await store(file, data);
    journal = data;
    coverageDirty = false;
    coverageSavedAt = at;
  }

  async function saveCoverage(updated: Journal, at: number, newInterval: boolean) {
    if (newInterval || at - coverageSavedAt >= CHECKPOINT_MS) await persist(updated, at);
    else { journal = updated; coverageDirty = true; }
  }

  async function remainsInSource(active: Segment) {
    // The loader projects an expired timer as null but its source still contains
    // the timer until a subsequent write. At restart this distinguishes natural
    // expiry from an unobserved removal while FocusDesk was closed.
    try {
      const raw: FocusSession | undefined = (await readSmallFile(dataPath, MAX_OVERVIEW_BYTES)).focus;
      return raw?.task_id === active.taskId && Date.parse(raw.started_at) === active.start &&
        Date.parse(raw.ends_at) === segmentEnd(active);
    } catch { return false; }
  }

  return {
    aiActivity,
    recordAppSpan(appName: string, from: number, to: number) {
      return run(async data => {
        const spans = data.appSpans ?? [];
        const next = appendInterval(spans, { appName, from, to }, last => last.appName === appName);
        if (next !== spans) await saveCoverage({ ...data, appSpans: next }, to, next.length !== spans.length);
      });
    },
    recordCaptureGap(reason: CaptureGapReason, from: number, to: number) {
      return run(async data => {
        if (!isCaptureGapReason(reason) || !validTime(from) || !validTime(to)) return;
        const begin = Math.max(from, data.captureGaps?.at(-1)?.to ?? from, data.screenLocks?.at(-1)?.to ?? from);
        if (begin >= to) return;
        if (reason === 'screen-locked') {
          const spans = data.screenLocks ?? [];
          const next = appendInterval(spans, {from:begin,to}, () => true);
          if (next !== spans) await saveCoverage({...data, screenLocks:next}, to, next.length !== spans.length);
          return;
        }
        const spans = data.captureGaps ?? [];
        const next = appendInterval(spans, { reason, from:begin, to }, last => last.reason === reason);
        if (next !== spans) await saveCoverage({ ...data, captureGaps: next }, to, next.length !== spans.length);
      });
    },
    flushAppSpans() {
      return run(async data => { if (coverageDirty) await persist(data, now()); });
    },
    observe(overview: Pick<DailyOverview, 'focus' | 'tasks' | 'timezone'>, cause: 'snapshot' | 'start' | 'stop' = 'snapshot') {
      const at = now();
      return run(async data => {
        if (at < lastObservation) return;
        latestZone = overview.timezone;
        const focus = overview.focus;
        const start = focus ? Date.parse(focus.started_at) : NaN;
        const plannedEnd = focus ? Date.parse(focus.ends_at) : NaN;
        const last = data.sessions.at(-1);
        const same = Boolean(last && focus && last.taskId === focus.task_id && last.start === start);
        let changed = false;
        const sessions = data.sessions.slice();
        if (last?.end === 'running') {
          const expires = segmentEnd(last);
          if (same && at < expires) {
            if (at - last.seen >= CHECKPOINT_MS) {
              sessions[sessions.length - 1] = { ...last, seen: at };
              changed = true;
            }
          } else {
            // During normal operation a stopped timer ends when the Hub confirms
            // the stop. If the process restarted, only count time we can recover.
            const verified = reconciled || (at >= expires && await remainsInSource(last));
            const end = verified ? Math.max(last.seen, Math.min(at, expires, focus ? start : Infinity)) : last.seen;
            sessions[sessions.length - 1] = { ...last, seen: end, end: !verified ? 'unobserved' : end === expires ? 'expired' : 'stopped' };
            changed = true;
          }
        }
        if (focus && !same && start <= at && at < plannedEnd && !sessions.some(s => s.start === start && s.taskId === focus.task_id)) {
          const from = start < data.since && cause !== 'start' ? at : Math.max(start, data.since);
          sessions.push({
            taskId: focus.task_id, title: overview.tasks.find(t => t.id === focus.task_id)?.title ?? focus.task_id,
            start, plannedEnd, from, seen: Math.max(from, at), end: 'running',
          });
          changed = true;
        }
        if (changed) await persist({ ...data, sessions }, at);
        lastObservation = at;
        reconciled = true;
      });
    },

    read(date?: string, timezone?: string, observations: readonly ReviewObservation[] = [],
      include: 'pending-experiments' | 'experiment-feedback' | boolean = false): Promise<FocusReview> {
      return run(async data => {
        const at = now();
        const zone = timezone ?? latestZone;
        const adjustment = offset(zone);
        const today = iso(at + adjustment).slice(0, 10);
        const selected = date ?? today;
        if (!validDate(selected) || selected > today) throw new ReviewInputError('请选择今天或之前的有效日期。');
        const begin = Date.parse(selected + 'T00:00:00Z') - adjustment;
        const end = begin + DAY;
        const floor = Math.max(data.since, Math.floor((at - RETENTION) / DAY) * DAY - 8 * 3_600_000);
        const sessions: ReviewSegment[] = [];
        let elapsed = 0;
        for (const s of data.sessions) {
          const from = Math.max(s.from, begin, floor);
          const expires = segmentEnd(s);
          const until = s.end === 'running' && reconciled ? Math.max(s.seen, Math.min(at, expires)) : s.seen;
          const to = Math.min(until, end);
          if (to < from || (to === from && (s.from !== from || s.from < begin || s.from >= end))) continue;
          elapsed += to - from;
          sessions.push({ taskId: s.taskId, title: s.title, from: iso(from), to: iso(to), seconds: Math.floor((to - from) / 1000),
            end: until > end ? 'continued' : s.end === 'running' && !reconciled ? 'unobserved' :
              s.end === 'running' && at >= expires ? 'expired' : s.end });
        }
        const dailyObservations = observations.filter(o => typeof o.summary === 'string' && o.summary.trim() &&
          Date.parse(o.at) >= begin && Date.parse(o.at) < end && Date.parse(o.at) <= at)
          .map(({ id, at, summary, nextStep, attribution, detailSource, source = 'manual', appName, pageTitle, taskId, activityEvidence, screenVisitId,
            paper, readingDocument, readingSection, readingPosition, readingConfirmed, completedParts, progress }) => ({
            id, at, summary, source, ...(detailSource ? {detailSource} : {}), ...(attribution ? {attribution} : {}), ...(nextStep ? { nextStep } : {}), ...(appName ? { appName } : {}),
            ...(pageTitle ? { pageTitle } : {}), ...(taskId !== undefined ? { taskId } : {}),
            ...(activityEvidence ? {activityEvidence} : {}), ...(screenVisitId ? {screenVisitId} : {}), ...(paper ? {paper} : {}),
            ...(readingDocument ? {readingDocument} : {}), ...(readingSection ? {readingSection} : {}),
            ...(readingPosition ? {readingPosition} : {}),
            ...(readingConfirmed ? {readingConfirmed} : {}),
            ...(completedParts?.length ? {completedParts} : {}), ...(progress ? {progress} : {}),
          }))
          .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        const appSessions = (data.appSpans ?? []).flatMap(s => {
          const span = withinDay(s, begin, end, at);
          return span ? [{ appName: s.appName, ...span }] : [];
        });
        const allGaps = [...(data.captureGaps ?? []), ...(data.screenLocks ?? []).map(s => ({...s, reason:'screen-locked' as const}))];
        const captureGaps = allGaps.sort((a,b) => a.from-b.from).flatMap(s => {
          const span = withinDay(s, begin, end, at);
          return span ? [{ reason: s.reason, ...span }] : [];
        });
        let ai: Pick<FocusReview, 'aiSessions' | 'aiUnavailable'>;
        try { ai = { aiSessions: await aiActivity.read(begin, end, at) }; }
        catch { ai = { aiUnavailable: true }; }
        const totalSeconds = Math.floor(elapsed / 1000);
        const earliest = earliestExperimentDate(at, zone);
        const keptExperiments = data.experiments.filter(e => keepExperiment(e, earliest));
        const pending = keptExperiments.filter(e => e.date < selected && !e.outcome)
          .sort((a, b) => b.date.localeCompare(a.date));
        return {
          date: selected, today, timezone: zone, trackingSince: iso(floor), partial: begin < floor,
          totalSeconds, sessions, appSessions, ...(captureGaps.length ? { captureGaps } : {}), ...ai, observations: dailyObservations,
          ...summarizeReview(sessions, totalSeconds, dailyObservations, appSessions),
          experiment: keptExperiments.find(e => e.date === selected) ?? null,
          ...(include === 'experiment-feedback' && {experimentFeedbacks: keptExperiments.filter(e => e.reviewedOn === selected && e.outcome.trim())
            .sort((a,b) => b.date.localeCompare(a.date))
            .map(e => ({planDate:e.date, reviewedOn:selected, plan:e.plan, outcome:e.outcome}))}),
          previousExperimentDate: pending[0]?.date ?? null,
          ...((include === true || include === 'pending-experiments') && {
            earliestNewExperimentDate: earliest,
            pendingExperiments: pending.map(({ date, plan }) => ({ date, plan })),
          }),
        };
      });
    },

    setExperiment(input: unknown) {
      return run(async data => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ReviewInputError('请输入实验内容。');
        const { date, plan, outcome = '', revision } = input as Record<string, unknown>;
        const at = now();
        const today = iso(at + offset(latestZone)).slice(0, 10);
        if (!validDate(date) || date > today) throw new ReviewInputError('请选择今天或之前的有效日期。');
        const earliest = earliestExperimentDate(at, latestZone);
        const existing = data.experiments.find(e => e.date === date && keepExperiment(e, earliest));
        if (!existing && date < earliest) throw new ReviewInputError('新计划只能建在最近 90 天内。已有的待复查计划可以继续填写。');
        if (typeof plan !== 'string' || !plan.trim() || plan.length > 240 ||
            typeof outcome !== 'string' || outcome.length > 480 || typeof revision !== 'string') {
          throw new ReviewInputError('请填写 1–240 字的尝试计划，复查结果限 480 字。');
        }
        if (revision !== (existing?.revision ?? 'none')) {
          throw new ReviewInputError('这项实验已在其他窗口更新。请核对最新记录。', 409);
        }
        const result = outcome.trim();
        const entry: ReviewExperiment = { date, plan: plan.trim(), outcome: result, revision: randomUUID() };
        if (result) {
          // An unchanged legacy outcome still has an unknown feedback date. A save
          // must not invent that date from the plan's day or renew its retention.
          if (result !== existing?.outcome) entry.reviewedOn = today;
          else if (existing?.reviewedOn) entry.reviewedOn = existing.reviewedOn;
        }
        await persist({ ...data, experiments: [...data.experiments.filter(e => e.date !== date), entry] }, at);
        return entry;
      });
    },

    removeExperiment(date: unknown, revision: unknown) {
      return run(async data => {
        if (!validDate(date) || typeof revision !== 'string' || !revision.trim() || revision === 'none') {
          throw new ReviewInputError('请选择要删除的已存计划。');
        }
        const existing = data.experiments.find(entry => entry.date === date);
        if (!existing) return;
        if (existing.revision !== revision) throw new ReviewInputError('这项实验已在其他窗口更新。请核对最新记录。', 409);
        await persist({ ...data, experiments: data.experiments.filter(entry => entry.date !== date) }, now());
      });
    },
  };
}
