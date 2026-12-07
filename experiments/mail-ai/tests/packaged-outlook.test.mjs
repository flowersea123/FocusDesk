import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
test('the installed Outlook component can be started without a developer checkout, account or network login',
  { skip: !['darwin', 'win32'].includes(process.platform), timeout: 60000 }, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'focusdesk-packaged-mail-'));
    const target = path.join(root, 'Mail component');
    try {
      const build = fileURLToPath(new URL('../package-component.mjs', import.meta.url));
      await run(process.execPath, [build, target], { timeout: 30000 });
      // Windows releases a loaded credential DLL only after its owning process exits.
      const probe = fileURLToPath(new URL('./fixtures/installed-outlook.mjs', import.meta.url));
      await run(process.execPath, [probe, target], { timeout: 20000, windowsHide: true,
        env: { ...process.env, FOCUSDESK_OUTLOOK_DATA_DIR: path.join(root, 'empty-account') } });
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
