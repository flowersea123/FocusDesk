import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import {
  CAPTURE_RULE_LIMIT, DEFAULT_APP_CAPTURE_RULES, captureAppKey, validCaptureApp, type AppCaptureRule, type CaptureMode,
} from '../../contracts/foreground-recorder.ts';
import { WriteRequestError } from './write-policy.ts';

function validMode(mode: unknown): mode is CaptureMode {
  return mode === 'detail' || mode === 'time-only' || mode === 'skip';
}

/** Each update replaces one application's rule under the Hub's existing data lock. */
export function createCapturePreferences(dataPath?: string) {
  const filename = dataPath && dataPath + '.capture-preferences.json';
  let rules: AppCaptureRule[] = [...DEFAULT_APP_CAPTURE_RULES];
  let loaded: Promise<void> | undefined;
  let writes = Promise.resolve();

  async function load() {
    if (!filename) return;
    let source: string;
    try { source = await readFile(filename, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const stored: unknown = JSON.parse(source);
    if (!Array.isArray(stored) || stored.length > CAPTURE_RULE_LIMIT) throw new Error('应用记录设置损坏。');
    const entries = new Map(DEFAULT_APP_CAPTURE_RULES.map(rule => [captureAppKey(rule.app), rule]));
    const seen = new Set<string>();
    for (const row of stored) {
      if (!row || !validCaptureApp(row.app) || !validMode(row.mode)) throw new Error('应用记录设置损坏。');
      const key = captureAppKey(row.app);
      if (seen.has(key)) throw new Error('应用记录设置重复。');
      seen.add(key);
      entries.set(key, {app:entries.get(key)?.app ?? row.app.trim(), mode:row.mode});
    }
    if (entries.size > CAPTURE_RULE_LIMIT) throw new Error('应用记录设置过多。');
    rules = [...entries.values()];
  }
  function ready() {
    return loaded ??= load().catch(error => { loaded = undefined; throw error; });
  }
  function set(app: unknown, mode: unknown) {
    if (!validCaptureApp(app) || !validMode(mode)) {
      throw new WriteRequestError(400, 'INVALID_CAPTURE_RULE', '请填写有效的应用名称和记录方式。');
    }
    const key = captureAppKey(app);
    const update = writes.then(async () => {
      await ready();
      const index = rules.findIndex(rule => captureAppKey(rule.app) === key);
      if (index >= 0 && rules[index].mode === mode) return;
      if (index === -1 && mode === 'detail') return;
      const next = [...rules];
      // Choosing detail restores the implicit default for ordinary apps. A built-in
      // privacy default (e.g. WeChat) needs an explicit persisted override.
      if (mode === 'detail' && !DEFAULT_APP_CAPTURE_RULES.some(rule => captureAppKey(rule.app) === key)) next.splice(index, 1);
      else if (index >= 0) next[index] = {...rules[index], mode};
      else next.push({app:app.trim(), mode});
      if (next.length > CAPTURE_RULE_LIMIT) throw new WriteRequestError(409, 'CAPTURE_RULE_LIMIT', '应用规则已满，请先将其他应用恢复为默认方式。');
      if (filename) {
        const temp = filename + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(temp, JSON.stringify(next), {mode:0o600, flag:'wx'});
          await rename(temp, filename);
        } finally { await rm(temp, {force:true}).catch(() => {}); }
      }
      rules = next;
    });
    writes = update.catch(() => {});
    return update;
  }
  return {get current() { return rules; }, ready, set};
}
