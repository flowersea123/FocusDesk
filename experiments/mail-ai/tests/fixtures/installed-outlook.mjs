import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const target = process.argv[2];
const installed = name => pathToFileURL(path.join(target, name)).href;
const vault = await import(installed('keyring.cjs'));
assert.equal(typeof vault.default.AsyncEntry, 'function');
const { startOutlookPage } = await import(installed('component.mjs'));
const occupied = createServer();
occupied.listen(0, '127.0.0.1');
await once(occupied, 'listening');
const port = occupied.address().port;
const stop = new AbortController();
const open = () => startOutlookPage({ port, hub: 'http://127.0.0.1:1', signal: stop.signal });
try {
  try {
    await assert.rejects(open(), { code: 'EADDRINUSE' });
  } finally {
    await new Promise(resolve => occupied.close(resolve));
  }
  const url = await open();
  assert.equal(url, 'http://127.0.0.1:' + port + '/');
  const status = await fetch(url + 'api/outlook/status', { signal: AbortSignal.timeout(5000) });
  assert.equal((await status.json()).connected, false);
  const page = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.match(await page.text(), /<body data-mail-mode="full">/);
} finally {
  stop.abort();
}
