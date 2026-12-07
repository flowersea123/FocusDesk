import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { discoverLegacyModel, ensureLocalModel } from '../model-runner.mjs';

test(
  'migrates only the configured offline runner and detects a changed listener or local weight',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'focusdesk-model-binding-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.cache/local-model');
    await mkdir(folder, { recursive: true });
    const executable = path.join(root, 'llama-server'),
      weights = path.join(folder, 'text.gguf'),
      projector = path.join(folder, 'image.gguf');
    for (const file of [executable, weights, projector]) await writeFile(file, 'fixture');
    await writeFile(
      path.join(folder, 'config.json'),
      JSON.stringify({ executable, model: 'text.gguf', projector: 'image.gguf' }),
    );
    await chmod(path.join(folder, 'config.json'), 0o600);
    const argv = [
      executable,
      '--offline',
      '--host',
      '127.0.0.1',
      '--port',
      '18187',
      '--alias',
      'focusdesk-mail',
      '-c',
      '8192',
      '-np',
      '1',
      '--cache-ram',
      '0',
      '--sleep-idle-seconds',
      '60',
      '--reasoning-budget',
      '0',
      '--no-webui',
      '--log-disable',
      '-m',
      weights,
      '--mmproj',
      projector,
    ];
    const args = {
      projectRoot: root,
      listen: async () => 123,
      inspectProcess: async () => ({ pid: 123, uid: process.getuid(), exe: executable, argv }),
    };
    const saved = await discoverLegacyModel(args);
    assert.equal(saved.kind, 'focusdesk-llama');
    assert.deepEqual(await ensureLocalModel(saved, args), {
      endpoint: 'http://127.0.0.1:18187',
      model: 'focusdesk-mail',
    });
    assert.equal(await discoverLegacyModel({ ...args, listen: async () => null }), null);
    argv[2] = '--other';
    assert.equal(await discoverLegacyModel(args), null);
    assert.equal(await ensureLocalModel(saved, args), null);
    argv[2] = '--host';
    await writeFile(weights, 'different weight');
    assert.equal(await ensureLocalModel(saved, args), null);
  },
);

test('a new installation has no default model endpoint and accepts an explicitly configured local model', async () => {
  const unused = {
    listen: async () => {
      throw Error('explicit endpoints need no migration');
    },
  };
  assert.equal(await ensureLocalModel(null, unused), null);
  assert.equal(await ensureLocalModel({ endpoint: 'https://example.org', model: 'example' }, unused), null);
  assert.deepEqual(await ensureLocalModel({ endpoint: 'http://127.0.0.1:8081/', model: 'example' }, unused), {
    endpoint: 'http://127.0.0.1:8081',
    model: 'example',
  });
});
