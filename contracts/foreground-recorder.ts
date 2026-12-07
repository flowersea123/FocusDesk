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

export function isNativeConversationApp(name?:string):boolean {
  return /^(?:Codex|ChatGPT|Claude|Gemini)$/iu.test(name?.trim() ?? '');
}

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
  /** Describes the input from the sampler. A frame may still be rejected by recognition. */
  kind: 'content' | 'app-only' | 'unavailable';
  frameArea?: 'window' | 'crop' | 'edge';
  app?: string;
  reason?: 'obscured' | 'policy' | CaptureGapReason | 'window-timeout';
  since: string;
  lastContentAt: string | null;
}

export interface CropGeometry {x:number; y:number; width:number; height:number; windowWidth:number; windowHeight:number}

export function isMaterialEdgeCrop(crop?:CropGeometry):boolean {
  return !!crop && (crop.x+crop.width<crop.windowWidth*.32 || crop.y+crop.height<crop.windowHeight*.20 ||
    crop.x>=crop.windowWidth*.78 || crop.y>=crop.windowHeight*.78);
}

export type RecognitionSkipReason = 'unreadable-text' | 'chat-layout' | 'unverified-content' | 'model-unavailable';

export interface RecorderStatus {
  mode?: 'screen' | 'ai';
  state: RecorderState;
  supported: boolean;
  platform: 'darwin' | 'win32' | 'linux' | 'other';
  message: string;
  savedCount: number;
  /** At most one original observation is retained in memory during a transient storage failure. */
  pendingWrites?:number;
  recognitionSkip?: {at:string; partial:boolean; reason:RecognitionSkipReason};
  lastSavedAt: string | null;
  sessionStartedAt: string | null;
  targetTaskId?: string | null;
  observedTaskId?: string | null;
  observedAt?: string | null;
  observedVia?: 'paper-reader';
  captureRules?: AppCaptureRule[];
  captureHealth?: CaptureHealth;
}
