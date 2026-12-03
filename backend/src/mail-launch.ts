import { once } from 'node:events';
import type { Server } from 'node:http';

/** Probe only the plugin's public script. Older versions lack the component header. */
export async function availableMailPage(port = Number(process.env.FOCUSDESK_TRIAL_PORT ?? 5184)): Promise<string | null> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const page = `http://127.0.0.1:${port}/`;
  try {
    const asset = await fetch(page + 'outlook-ui.js', { redirect: 'manual', signal: AbortSignal.timeout(1500) });
    if (!asset.body) return null;
    const reader = asset.body.getReader();
    try {
      if (!asset.ok || !/^text\/javascript\b/i.test(asset.headers.get('content-type') || '')) return null;
      if (asset.headers.get('x-focusdesk-component') === 'outlook') return page;
      const prefix = Buffer.alloc(256);
      let used = 0;
      while (used < prefix.length) {
        const { value, done } = await reader.read();
        if (done) break;
        used += Buffer.from(value.buffer, value.byteOffset, value.byteLength).copy(prefix, used);
        if (prefix.toString('utf8', 0, used).includes("const outlookNotice = byId('outlook-notice');")) return page;
      }
    } finally { await reader.cancel(); }
  } catch { /* A missing, incompatible or unresponsive optional service gets the setup page. */ }
  return null;
}

/** Each Hub owns at most one local, account-free reader. Opening it never starts Outlook sync. */
export function builtInMailPreview(lifetime: AbortSignal) {
  let pending: Promise<string> | undefined;
  let server: Server | undefined;
  function closeReader() {
    if (server?.listening) {
      server.close();
      server.closeAllConnections();
    }
  }
  lifetime.addEventListener('abort', closeReader, { once:true });
  return (hubPort: number, localAddress?: string) => {
    if (pending) return pending;
    pending = (async () => {
      const { createMailPreview } = await import('./generated/mail-preview.mjs');
      lifetime.throwIfAborted();
      const hubHost = localAddress === '::1' ? '[::1]' : '127.0.0.1';
      const reader: Server = createMailPreview('http://' + hubHost + ':' + hubPort);
      server = reader;
      reader.once('close', () => {
        if (server === reader) { server = undefined; pending = undefined; }
      });
      try {
        const ready = once(reader, 'listening', {signal:lifetime});
        reader.listen({port:0, host:'127.0.0.1', signal:lifetime});
        await ready;
        lifetime.throwIfAborted();
        const address = reader.address();
        if (!address || typeof address === 'string') throw new Error('邮件试读未能取得本机地址。');
        return 'http://127.0.0.1:' + address.port + '/';
      } catch (error) {
        closeReader();
        throw error;
      }
    })().catch(error => { pending = undefined; throw error; });
    return pending;
  };
}
