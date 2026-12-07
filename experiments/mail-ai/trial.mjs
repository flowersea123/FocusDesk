import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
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

/** Start only after an explicit local request. The Hub owns the listener and worker together. */
export async function startOutlookPage({ port, hub, signal }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('试读页端口应为 1 至 65535。');
  signal.throwIfAborted();
  const { openOutlookService } = await import('./outlook-service.mjs');
  const outlook = await openOutlookService({ port, hub, deferSync:true,
    endpoint: process.env.FOCUSDESK_MODEL_URL, model: process.env.FOCUSDESK_MODEL_NAME,
    canvasOrigin: process.env.FOCUSDESK_CANVAS_ORIGIN });
  const server = createTrialServer({ outlook, hub });
  let closing;
  function close() {
    if (!closing) {
      if (server.listening) { server.close(); server.closeAllConnections(); }
      closing = outlook.close();
    }
    return closing;
  }
  const stop = () => { void close().catch(() => {}); };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once:true });
    const ready = once(server, 'listening', { signal });
    server.listen({ port, host:'127.0.0.1', signal });
    await ready;
    signal.throwIfAborted();
    outlook.start();
    return 'http://127.0.0.1:' + port + '/';
  } catch (error) {
    signal.removeEventListener('abort', stop);
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const stop = new AbortController();
  process.once('SIGTERM', () => stop.abort());
  process.once('SIGINT', () => stop.abort());
  const page = await startOutlookPage({ port:Number(process.env.FOCUSDESK_TRIAL_PORT ?? 5184),
    hub:process.env.FOCUSDESK_HUB_URL ?? 'http://127.0.0.1:8787', signal:stop.signal });
  console.log('FocusDesk 邮件服务 ' + page);
}
