import { isFocusDurationMinutes, MAX_FOCUS_MINUTES, MAX_OVERVIEW_BYTES, OverviewValidationError } from './daily-overview.ts';

export type FocusUpdateRequest =
  | { revision: string; action: 'start'; task_id: string; duration_minutes?: number }
  | { revision: string; action: 'stop' };

export function parseFocusUpdateRequest(input: unknown): FocusUpdateRequest {
  const fail = (): never => { throw new OverviewValidationError('Send revision and action (start with task_id and optional duration_minutes, or stop).'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail();
  const source = input as Record<string, unknown>;
  const id = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{1,64}$/.test(value);
  if (!id(source.revision)) return fail();
  if (source.action === 'stop' && Object.keys(source).every(key => ['revision', 'action'].includes(key))) {
    return { revision: source.revision, action: 'stop' };
  }
  if (source.action === 'start' && id(source.task_id) &&
      Object.keys(source).every(key => ['revision', 'action', 'task_id', 'duration_minutes'].includes(key))) {
    const update = { revision: source.revision, action: 'start' as const, task_id: source.task_id };
    if (source.duration_minutes === undefined) return update;
    if (!isFocusDurationMinutes(source.duration_minutes)) {
      throw new OverviewValidationError(`Focus duration must be a whole number from 1 to ${MAX_FOCUS_MINUTES} minutes.`);
    }
    return { ...update, duration_minutes: source.duration_minutes };
  }
  return fail();
}

export function parseFocusUpdateText(body: string): FocusUpdateRequest {
  if (new TextEncoder().encode(body).byteLength > MAX_OVERVIEW_BYTES) {
    throw new OverviewValidationError('Focus update exceeds 4096 bytes');
  }
  let input: unknown;
  try { input = JSON.parse(body); }
  catch { throw new OverviewValidationError('Focus update must be valid JSON'); }
  return parseFocusUpdateRequest(input);
}
