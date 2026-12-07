import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

test(
  'the installed Outlook component can be started without a developer checkout, account or network login',
  { skip: !['darwin', 'win32'].includes(process.platform) && 'Windows/macOS distribution' },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'focusdesk-packaged-mail-'));
    const target = path.join(root, 'Mail component');
    t.after(() => rm(root, { recursive: true, force: true }));
    const build = fileURLToPath(new URL('../package-component.mjs', import.meta.url));
    await promisify(execFile)(process.execPath, [build, target]);
    const native = await import(pathToFileURL(path.join(target, 'keyring.cjs')).href);
    assert.equal(typeof native.default.AsyncEntry, 'function', 'packaged vault addon must load before any account is used');
    const state = process.env.FOCUSDESK_OUTLOOK_DATA_DIR;
    process.env.FOCUSDESK_OUTLOOK_DATA_DIR = path.join(root, 'empty-account');
    t.after(() => {
      if (state === undefined) delete process.env.FOCUSDESK_OUTLOOK_DATA_DIR;
      else process.env.FOCUSDESK_OUTLOOK_DATA_DIR = state;
    });
    const other = createServer();
    other.listen(0, '127.0.0.1');
    await once(other, 'listening');
    const port = other.address().port;
    const component = await import(pathToFileURL(path.join(target, 'component.mjs')).href);
    const stop = new AbortController();
    t.after(() => stop.abort());
    const open = () => component.startOutlookPage({ port, hub: 'http://127.0.0.1:1', signal: stop.signal });
    try {
      await assert.rejects(open(), { code: 'EADDRINUSE' });
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
    const url = await open();
    assert.equal(url, 'http://127.0.0.1:' + port + '/');
    assert.equal((await fetch(url + 'api/outlook/status').then((r) => r.json())).connected, false);
    assert.match(await fetch(url).then((r) => r.text()), /<body data-mail-mode="full">/);
  },
);
