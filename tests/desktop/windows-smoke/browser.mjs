import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { observeDesktop } from './desktop-observer.mjs';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';

const [origin, evidence, fixture] = process.argv.slice(2);
assert.equal(new URL(origin).hostname, '127.0.0.1');
const task = 'Windows release sample task';
const sampleSentence = /reference marker remains above the highest water line/i;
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
  const mail = await browser.newPage();
  try {
    const deadline = Date.now() + 8000;
    const remaining = () => Math.max(1, deadline - Date.now());
    const localPage = url => url.protocol === 'http:' && url.hostname === '127.0.0.1';
    await mail.route('**/*', route => localPage(new URL(route.request().url())) ? route.continue() : route.abort());
    await mail.goto(origin + '/mail/connect', { waitUntil: 'domcontentloaded', timeout: remaining() });
    await mail.getByRole('button', { name: '打开邮箱组件' }).click({ timeout: remaining() });
    await mail.waitForURL(url => localPage(url) && url.origin !== origin, { waitUntil: 'domcontentloaded', timeout: remaining() });
    await mail.locator('body[data-mail-mode="full"]').waitFor({ timeout: remaining() });
    const status = await mail.request.get(new URL('/api/outlook/status', mail.url()).href, { timeout: remaining(), maxRedirects: 0 });
    assert.equal(status.status(), 200);
    assert.equal((await status.json()).connected, false);
    console.log('PASS: The installed Outlook component opened its full local page and reported a disconnected account.');
  } finally {
    await mail.close();
  }
  if (fixture) {
    assert.equal(process.platform, 'win32');
    const recorder = page.locator('button.recorder-toggle');
    const baseline = await get('/api/v1/recorder');
    assert.equal(baseline.state, 'idle');
    assert.equal(baseline.savedCount, 0);
    assert.equal((await get('/api/v1/checkpoints')).records.length, 0);
    const savedTasks = (await get('/api/v1/daily-overview')).tasks;
    const knownHostedArm = process.env.GITHUB_ACTIONS === 'true' && process.env.FOCUSDESK_SMOKE_OS === 'windows-11-arm';
    const viewer = spawn(fixture, [], { stdio: 'ignore' });
    const finished = once(viewer, 'exit');
    const run = promisify(execFile);
    const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const watcher = observeDesktop(ps, viewer.pid, process.execPath);
    let requested = false;
    let recorded = false;
    class ObstructedBeforeStart extends Error {}
    class StartupRefused extends Error {}
    async function activate() {
      await waitFor('the synthetic document to create a window', () => watcher.latest?.fixturePresent, 20000);
      if (!['system-onboarding', 'protected-system'].includes(watcher.latest?.foreground)) {
        await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
          "$app=New-Object -ComObject WScript.Shell; [void]$app.AppActivate([int]$env:FD_FIXTURE_PID)"],
          { windowsHide: true, timeout: 8000, env: { ...process.env, FD_FIXTURE_PID: String(viewer.pid) } });
      }
      await waitFor('a foreground synthetic document physically visible at its center', () => {
        if (watcher.obstructed) throw new ObstructedBeforeStart('The signed Windows onboarding surface covers the synthetic document.');
        return watcher.visible;
      }, 18000);
    }
    try {
      await activate();
      watcher.setPhase('requested');
      requested = true;
      await recorder.click();
      await waitFor('native recording window', async () => {
        const state = await get('/api/v1/recorder');
        if (['unavailable', 'error'].includes(state.state)) throw new StartupRefused(state.message);
        return state.state === 'recording';
      });
      recorded = true;
      watcher.setPhase('recording');
      await activate();
      await waitFor('a physically clickable native Stop button alongside the synthetic document',
        () => watcher.visible && watcher.latest?.ownStopHit, 15000);
      const record = await waitFor('OCR of the synthetic document body', async () => {
        if (watcher.obstructed) throw Error('The Windows onboarding surface appeared during active recording.');
        const { records } = await get('/api/v1/checkpoints');
        return records.find(item => item.appName?.toLowerCase() === 'coastalreader' &&
          item.activityEvidence?.visibleLines?.some(line => sampleSentence.test(line)));
      }, 90000);
      const review = await get('/api/v1/focus-review');
      assert.ok(review.observations.some(item => item.id === record.id), 'Synthetic excerpt missing from daily review');
      await writeFile(path.join(evidence, 'synthetic-capture.json'), JSON.stringify({
        source: record.source, app: record.appName, evidence: record.activityEvidence.visibleLines,
      }, null, 2));
      await recorder.click();
      await waitFor('stopped recorder', async () => (await get('/api/v1/recorder')).state === 'idle');
      await page.getByRole('link', { name: 'Daily Review', exact: true }).click();
      const day = page.getByRole('region', { name: 'Daily Review', exact: true });
      const observationList = day.locator('details.review-evidence').filter({
        has: page.locator('summary').filter({ hasText: /^查看(?:屏幕观察|页面记录)$/u }),
      });
      await observationList.locator('summary').click();
      let visibleText = observationList.locator('li').filter({ hasText: sampleSentence }).first();
      if (!await visibleText.count()) {
        await day.getByRole('button', { name: '按应用查看', exact: true }).click();
        await day.getByRole('button', { name: '查找活动', exact: true }).click();
        await day.getByRole('searchbox', { name: '搜索活动' }).fill('reference marker');
        visibleText = day.getByRole('region', { name: '匹配的活动内容' })
          .locator('.overview-content-excerpt').filter({ hasText: sampleSentence }).first();
      }
      await visibleText.waitFor({ state: 'visible' });
      await visibleText.scrollIntoViewIfNeeded();
      await visibleText.screenshot({ path: path.join(evidence, 'daily-review-sample.png') });
      console.log('PASS: Native capture stopped; the saved document sentence was visible after opening Daily Review in the browser.');
    } catch (error) {
      // Authenticode classification of a new foreground owner can finish after the native refusal.
      if (error instanceof StartupRefused && knownHostedArm && !recorded) {
        await waitFor('physical evidence of overlapping Windows onboarding', () => watcher.confirmedDuringStart, 4000).catch(() => {});
      }
      watcher.report();
      const status = await get('/api/v1/recorder').catch(() => ({}));
      const { records = [] } = await get('/api/v1/checkpoints').catch(() => ({}));
      const matches = records.filter(item => item.appName?.toLowerCase() === 'coastalreader');
      console.error('Synthetic document diagnostics:', JSON.stringify({
        recorder: status.state, capture: status.captureHealth?.kind, reason: status.captureHealth?.reason,
        recognition: status.recognitionSkip?.reason, saved: status.savedCount, documentRecords: matches.length,
        sources: matches.map(item => item.detailSource ?? item.activityEvidence?.readingSource),
      }));
      const neverStarted = !requested && error instanceof ObstructedBeforeStart && watcher.obstructed;
      const nativeRefusal = requested && !recorded && error instanceof StartupRefused && watcher.confirmedDuringStart &&
        status.state === 'error' && /停止录制按钮|停止按钮|录制状态窗口|Windows 正在显示首次设置、隐私或安全提示/u.test(status.message);
      if (!knownHostedArm || (!neverStarted && !nativeRefusal)) throw error;
      assert.equal(status.savedCount, 0);
      assert.equal(status.sessionStartedAt, null);
      assert.equal(status.mode, undefined);
      assert.equal(status.pendingWrites ?? 0, 0);
      assert.equal(status.targetTaskId, baseline.targetTaskId);
      assert.equal(status.observedTaskId, baseline.observedTaskId);
      assert.deepEqual(status.captureRules, baseline.captureRules);
      assert.equal((await get('/api/v1/checkpoints')).records.length, 0);
      assert.deepEqual((await get('/api/v1/daily-overview')).tasks, savedTasks);
      await writeFile(path.join(evidence, 'system-onboarding.json'), JSON.stringify({ recording: neverStarted ? 'not-started' : 'refused' }));
    } finally {
      await fetch(origin + '/api/v1/recorder', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(16000), body: JSON.stringify({ action: 'stop' }) }).catch(() => {});
      await watcher.close();
      if (viewer.exitCode === null && viewer.signalCode === null) viewer.kill();
      await finished;
    }
  }
} finally {
  await browser.close();
}
