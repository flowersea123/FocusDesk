import { calendarDay } from '../../contracts/calendar.ts';
import { parseCodexReport, type CodexReport } from '../../contracts/codex-report.ts';
import { MAX_CODEX_HANDOFF_RECORDS } from '../../contracts/codex-handoff-limits.ts';
import { readAiParts, type ReviewMaterialRow } from '../../contracts/review-material.ts';
import { unpackReviewRow } from '../../contracts/review-transfer.ts';
export type { CodexReport, ReviewClaim } from '../../contracts/codex-report.ts';

/** Validates only the records the user explicitly approved for a Codex handoff. */
export class CodexReviewError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type ReviewRow = ReviewMaterialRow;

type ReviewDay = {
  id: string;
  date: string;
  timezone: string;
  coverage?: {partial: boolean; aiUnavailable?: boolean};
  records: ReviewRow[];
};

export type ReviewPacket = {
  version: 1;
  scope: {available: number; selected: number};
  days: [ReviewDay];
};
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown, max = 20_000): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function invalidPacket() {
  return new CodexReviewError(400, 'INVALID_PACKET', '请重新选择要交给 GPT 的记录。');
}

export function approvedReviewPacket(input: unknown): ReviewPacket {
  if (!isObject(input) || input.consent !== true) {
    throw new CodexReviewError(400, 'CONSENT_REQUIRED', '请先预览并明确同意发送所选内容。');
  }
  const packet = input.packet;
  if (!isObject(packet) || packet.version !== 1 || !isObject(packet.scope) ||
      !isCount(packet.scope.available) || !isCount(packet.scope.selected) ||
      packet.scope.selected < 1 || packet.scope.available < packet.scope.selected ||
      !Array.isArray(packet.days) || packet.days.length !== 1) {
    throw invalidPacket();
  }

  const day = packet.days[0];
  if (!isObject(day) || !isText(day.id, 200) || !isText(day.date, 10) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !isText(day.timezone, 100) ||
      !Array.isArray(day.records) || day.records.length < 1 || day.records.length > MAX_CODEX_HANDOFF_RECORDS ||
      day.records.length !== packet.scope.selected) {
    throw invalidPacket();
  }
  const parsedDate = new Date(day.date + 'T00:00:00Z');
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== day.date) {
    throw invalidPacket();
  }
  try {
    new Intl.DateTimeFormat('en', {timeZone: day.timezone});
  } catch {
    throw invalidPacket();
  }

  let coverage: ReviewDay['coverage'];
  if (day.coverage !== undefined) {
    const value = day.coverage;
    if (!isObject(value) || typeof value.partial !== 'boolean' ||
        (value.aiUnavailable !== undefined && typeof value.aiUnavailable !== 'boolean') ||
        Object.keys(value).some(key => !['partial', 'aiUnavailable'].includes(key))) {
      throw invalidPacket();
    }
    coverage = {partial: value.partial};
    if (typeof value.aiUnavailable === 'boolean') coverage.aiUnavailable = value.aiUnavailable;
  }

  const ids = new Set<string>();
  const dayDate = day.date;
  const dayZone = day.timezone;
  const dictionary = day.aiText;
  if (dictionary !== undefined && (!Array.isArray(dictionary) || !dictionary.length ||
      dictionary.length > 5 * day.records.length || !dictionary.every(text => typeof text === 'string' && text.length <= 20_000))) {
    throw invalidPacket();
  }
  const used = new Set<number>();
  const records = day.records.map((source: unknown): ReviewRow => {
    if (!isObject(source)) throw invalidPacket();
    let row = source;
    if (source.aiParts !== undefined) {
      if (!Array.isArray(dictionary) || source.kind !== 'ai-turn' || source.text !== undefined || source.aiLayout !== undefined) throw invalidPacket();
      const original = unpackReviewRow(source.aiParts, dictionary, used);
      if (!original) throw invalidPacket();
      row = {...source, ...original};
    }
    if (!isText(row.id, 300) || ids.has(row.id) ||
        !isText(row.at, 100) || !Number.isFinite(Date.parse(row.at)) ||
        (row.at.length === 10 && (row.kind === 'experiment-plan' || row.kind === 'experiment-outcome')
          ? row.at !== dayDate : calendarDay(Date.parse(row.at), dayZone) !== dayDate) ||
        !isText(row.kind, 100) || !isText(row.source, 200) || !isText(row.text) ||
        (row.ref !== undefined && !isText(row.ref, 2000))) {
      throw invalidPacket();
    }
    ids.add(row.id);
    const approved: ReviewRow = {id: row.id, at: row.at, kind: row.kind, source: row.source, text: row.text};
    if (typeof row.ref === 'string') approved.ref = row.ref;
    if (row.aiLayout !== undefined) {
      const layout = row.aiLayout;
      if (row.kind !== 'ai-turn' || !isObject(layout) || Object.keys(layout).some(k => !['turn', 'lines'].includes(k)) ||
          !isText(layout.turn, 14) || !Array.isArray(layout.lines) || !readAiParts(row.text, layout)) throw invalidPacket();
      approved.aiLayout = {turn: layout.turn, lines: [...layout.lines]};
    }
    return approved;
  });
  if (Array.isArray(dictionary) && used.size !== dictionary.length) throw invalidPacket();

  // Free-form reviewRequest and unknown properties are never trusted instructions or shared fields.
  return {
    version: 1,
    scope: {available: packet.scope.available, selected: packet.scope.selected},
    days: [{id: day.id, date: day.date, timezone: day.timezone, ...(coverage ? {coverage} : {}), records}],
  };
}

export function validateCodexReport(value: unknown, packet: ReviewPacket): CodexReport {
  const report = parseCodexReport(value, new Set(packet.days[0].records.map(row => row.id)));
  if (!report) throw new CodexReviewError(502, 'INVALID_REPORT', 'GPT 返回的报告无法核对来源，请重试。');
  return report;
}
