import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';

const [origin, evidence, fixture] = process.argv.slice(2);
assert.equal(new URL(origin).hostname, '127.0.0.1');
const task = 'Windows release sample task';
const get = async endpoint => {
  const response = await fetch(origin + endpoint, { signal: AbortSignal.timeout(4000) });
  assert.ok(response.ok, endpoint + ' returned ' + response.status);
  return response.json();
};
async function waitFor(label, check, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(400);
  }
  throw Error('Timed out waiting for ' + label);
}

const browser = await chromium.launch(process.env.FOCUSDESK_SMOKE_BROWSER_EXECUTABLE
  ? { executablePath: process.env.FOCUSDESK_SMOKE_BROWSER_EXECUTABLE }
  : { channel: 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(origin);
  const existing = (await get('/api/v1/daily-overview')).tasks;
  assert.ok(existing.every(item => item.title === 'Legacy release sample task'), 'Expected the disposable test profile');
  await page.locator('[data-task-focus="add"]').click();
  await page.locator('[data-task-focus="input"]').fill(task);
  await page.locator('button.task-save').click();
  await page.locator('.task-title', { hasText: task }).waitFor();
  await waitFor('saved synthetic task', async () => (await get('/api/v1/daily-overview')).tasks.some(item => item.title === task));
  await page.reload();
  await page.locator('.task-title', { hasText: task }).waitFor();
  await page.screenshot({ path: path.join(evidence, 'dashboard.png') });
  console.log('PASS: Dashboard rendered, added a task from the page and retained it after reloading.');
  if (fixture) {
    assert.equal(process.platform, 'win32');
    const recorder = page.locator('button.recorder-toggle');
    assert.equal((await get('/api/v1/recorder')).state, 'idle');
    const viewer = spawn(fixture, [], { stdio: 'ignore' });
    const finished = once(viewer, 'exit');
    const run = promisify(execFile);
    const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    async function activate() {
      const { stdout } = await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
        "$app=New-Object -ComObject WScript.Shell; [Console]::Write($app.AppActivate([int]$env:FD_FIXTURE_PID))"],
        { windowsHide: true, timeout: 8000, env: { ...process.env, FD_FIXTURE_PID: String(viewer.pid) } });
      return stdout.trim() === 'True';
    }
    try {
      await waitFor('synthetic document window', activate);
      await recorder.click();
      await waitFor('native recording window', async () => {
        const state = await get('/api/v1/recorder');
        if (['unavailable','error'].includes(state.state)) throw Error(state.message);
        return state.state === 'recording';
      });
      await waitFor('active synthetic document', activate);
      const record = await waitFor('OCR of the synthetic document body', async () => {
        const { records } = await get('/api/v1/checkpoints');
        return records.find(item => item.appName?.toLowerCase() === 'coastalreader' &&
          item.activityEvidence?.visibleLines?.some(line => /reference marker remains above the highest water line/i.test(line)));
      }, 90000);
      const review = await get('/api/v1/focus-review');
      assert.ok(review.observations.some(item => item.id === record.id), 'Synthetic excerpt missing from daily review');
      await writeFile(path.join(evidence, 'synthetic-capture.json'), JSON.stringify({
        source: record.source, app: record.appName, evidence: record.activityEvidence.visibleLines,
      }, null, 2));
      await recorder.click();
      await waitFor('stopped recorder', async () => (await get('/api/v1/recorder')).state === 'idle');
      console.log('PASS: Dashboard started and stopped native capture; OCR of the synthetic window body reached the daily review.');
    } catch (error) {
      const status = await get('/api/v1/recorder').catch(() => ({}));
      const { records = [] } = await get('/api/v1/checkpoints').catch(() => ({}));
      const matches = records.filter(item => item.appName?.toLowerCase() === 'coastalreader');
      console.error('Synthetic document diagnostics:', JSON.stringify({
        recorder: status.state, capture: status.captureHealth?.kind, reason: status.captureHealth?.reason,
        recognition: status.recognitionSkip?.reason, saved: status.savedCount, documentRecords: matches.length,
        sources: matches.map(item => item.detailSource ?? item.activityEvidence?.readingSource),
      }));
      throw error;
    } finally {
      await fetch(origin + '/api/v1/recorder', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(16000), body: JSON.stringify({ action: 'stop' }) }).catch(() => {});
      if (viewer.exitCode === null && viewer.signalCode === null) viewer.kill();
      await finished;
    }
  }
} finally {
  await browser.close();
}
