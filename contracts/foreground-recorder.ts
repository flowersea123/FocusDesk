export type RecorderState = 'idle' | 'starting' | 'recording' | 'stopping' | 'error' | 'unavailable';

export type CaptureMode = 'detail' | 'time-only' | 'skip';
export type CaptureGapReason = 'secure-input' | 'screen-locked';
export function isCaptureGapReason(value: unknown): value is CaptureGapReason {
  return value === 'secure-input' || value === 'screen-locked';
}
export interface AppCaptureRule { app: string; mode: CaptureMode }
export const CAPTURE_RULE_LIMIT = 64;
export const DEFAULT_APP_CAPTURE_RULES: readonly AppCaptureRule[] = [{app:'微信', mode:'time-only'}];
const wechatNames = ['微信', 'WeChat', 'Weixin'];

export function validCaptureApp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return [value, value.normalize('NFKC').trim().toLowerCase()].every(
    name => !!name.trim() && [...name].length <= 60 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(name));
}

export function captureAppKey(app: string): string {
  const name = app.normalize('NFKC').trim().toLowerCase();
  return wechatNames.some(alias => alias.toLowerCase() === name) ? '微信' : name;
}

export function captureModeFor(app: string, rules = DEFAULT_APP_CAPTURE_RULES): CaptureMode {
  if (!validCaptureApp(app)) return 'skip';
  const key = captureAppKey(app);
  return rules.find(rule => captureAppKey(rule.app) === key)?.mode ??
    DEFAULT_APP_CAPTURE_RULES.find(rule => rule.app === key)?.mode ?? 'detail';
}

/** Native helpers compare app names before reading window pixels. */
export function rulesForNativeCapture(rules = DEFAULT_APP_CAPTURE_RULES): AppCaptureRule[] {
  const modes = rules.filter(rule => captureAppKey(rule.app) !== '微信');
  const mode = captureModeFor('微信', rules);
  return [...modes, ...wechatNames.map(app => ({app, mode}))];
}

export interface CaptureHealth {
  kind: 'content' | 'app-only' | 'unavailable';
  app?: string;
  reason?: 'obscured' | 'policy' | CaptureGapReason | 'window-timeout';
  since: string;
  lastContentAt: string | null;
}

export interface RecorderStatus {
  mode?: 'screen' | 'ai';
  state: RecorderState;
  supported: boolean;
  platform: 'darwin' | 'win32' | 'linux' | 'other';
  message: string;
  savedCount: number;
  lastSavedAt: string | null;
  sessionStartedAt: string | null;
  targetTaskId?: string | null;
  observedTaskId?: string | null;
  observedAt?: string | null;
  observedVia?: 'paper-reader';
  captureRules?: AppCaptureRule[];
  captureHealth?: CaptureHealth;
}
