import { readFile } from 'node:fs/promises';
import path from 'node:path';

export function safeLocalModel(value) {
  if (!value || typeof value.endpoint !== 'string' || typeof value.model !== 'string' ||
      !value.model.trim() || value.model.length > 120 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.model)) return null;
  try {
    const url = new URL(value.endpoint);
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash)
      return { endpoint: url.origin, model: value.model };
  } catch { /* An invalid opt-in cannot enable inference. */ }
  return null;
}

export async function desktopEnvironment(userRoot, inherited = process.env, log = () => {}) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    const normalized = key.toUpperCase();
    if (normalized.startsWith('FOCUSDESK_') || normalized === 'NODE_OPTIONS' || normalized === 'NODE_PATH') delete env[key];
  }
  let configured;
  try {
    const value = JSON.parse(await readFile(path.join(userRoot, 'config/local-model.json'), 'utf8'));
    configured = safeLocalModel(value);
    if (!configured) log('LOCAL_MODEL_CONFIG_INVALID');
  } catch (error) {
    if (error.code !== 'ENOENT') log('LOCAL_MODEL_CONFIG_INVALID');
  }
  env.FOCUSDESK_MODEL_URL = configured?.endpoint ?? 'disabled';
  env.FOCUSDESK_MODEL_NAME = configured?.model ?? 'focusdesk-mail';
  env.FOCUSDESK_OUTLOOK_DATA_DIR = path.join(userRoot, 'outlook');
  return env;
}
