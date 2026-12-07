import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { desktopEnvironment, safeLocalModel } from '../../scripts/desktop-environment.mjs';

test('installed runtime defaults to disabled inference and isolates account state from inherited developer settings', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'focusdesk-environment-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inherited = { PATH: 'OS_TOOLS', FOCUSDESK_MODEL_URL: 'http://127.0.0.1:18187',
    FOCUSDESK_TRIAL_PORT: '9999', FOCUSDESK_OUTLOOK_DATA_DIR: '/other-account', NODE_OPTIONS: '--inspect', NODE_PATH: '/dev' };
  const env = await desktopEnvironment(root, inherited);
  assert.deepEqual(env, { PATH: 'OS_TOOLS', FOCUSDESK_MODEL_URL: 'disabled', FOCUSDESK_MODEL_NAME: 'focusdesk-mail',
    FOCUSDESK_OUTLOOK_DATA_DIR: path.join(root, 'outlook') });
  assert.equal(inherited.NODE_OPTIONS, '--inspect');
  await mkdir(path.join(root, 'config'));
  const file = path.join(root, 'config/local-model.json');
  const valid = JSON.stringify({ endpoint: 'http://127.0.0.1:12345', model: 'local-vision' });
  await writeFile(file, valid);
  assert.equal((await desktopEnvironment(root)).FOCUSDESK_MODEL_URL, 'http://127.0.0.1:12345');
  assert.equal(await readFile(file, 'utf8'), valid);
  await writeFile(file, JSON.stringify({ endpoint: 'https://example.org', model: 'external' }));
  const diagnostics = [];
  for (const contents of [await readFile(file, 'utf8'), '{']) {
    await writeFile(file, contents);
    const env = await desktopEnvironment(root, inherited, code => diagnostics.push(code));
    assert.equal(env.FOCUSDESK_MODEL_URL, 'disabled');
    assert.equal(await readFile(file, 'utf8'), contents);
  }
  assert.deepEqual(diagnostics, ['LOCAL_MODEL_CONFIG_INVALID', 'LOCAL_MODEL_CONFIG_INVALID']);
});
test('local model settings accept only explicit credential-free loopback origins', () => {
  for (const endpoint of ['http://localhost:1234', 'http://[::1]:1234', 'http://127.0.0.1:1234'])
    assert.ok(safeLocalModel({ endpoint, model: 'vision' }));
  for (const endpoint of ['http://192.168.1.1:1234', 'https://example.org', 'http://user@localhost',
    'http://localhost/path', 'http://localhost/?key=secret', 'file:///tmp/model'])
    assert.equal(safeLocalModel({ endpoint, model: 'vision' }), null);
});
