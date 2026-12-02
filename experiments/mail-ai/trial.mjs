import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createTrialServer as createServerWithAssets } from './trial-server.mjs';

const assets = {
  page: await readFile(new URL('./trial.html', import.meta.url), 'utf8'),
  plan: await readFile(new URL('./mail-plan-ui.js', import.meta.url), 'utf8'),
  outlook: await readFile(new URL('./outlook-ui.js', import.meta.url), 'utf8'),
};

export function createTrialServer(options = {}) {
  return createServerWithAssets({ ...options, assets });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.FOCUSDESK_TRIAL_PORT ?? 5184);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('试读页端口应为 1 至 65535。');
  const { openOutlookService } = await import('./outlook-service.mjs');
  const outlook = await openOutlookService({ port, hub: process.env.FOCUSDESK_HUB_URL ?? 'http://127.0.0.1:8787',
    endpoint: process.env.FOCUSDESK_MODEL_URL, model: process.env.FOCUSDESK_MODEL_NAME,
    canvasOrigin: process.env.FOCUSDESK_CANVAS_ORIGIN });
  const server = createTrialServer({ outlook });
  server.once('error', async error => { console.error(error.message); process.exitCode = 1; await outlook.close(); });
  server.listen(port, '127.0.0.1', () => console.log(`FocusDesk 邮件服务 http://127.0.0.1:${port}/`));
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    server.close();
    server.closeAllConnections();
    await outlook.close();
  }
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}
