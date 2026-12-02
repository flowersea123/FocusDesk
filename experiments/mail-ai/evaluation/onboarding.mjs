// Run with a local Playwright installation and a Chromium browser. No real account is used.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createTrialServer } from '../trial.mjs';

const { chromium } = await import(process.env.FOCUSDESK_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.FOCUSDESK_PLAYWRIGHT_MODULE).href : 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FOCUSDESK_CHROME, headless: true });
const clientId = '11111111-2222-3333-4444-555555555555';
const logins = [], subjects = [];
let origin, connected = false, configured = false, statusAvailable = true, modelAvailable = false;
const server = createTrialServer({
  outlook: {
    async status() {
      if (!statusAvailable) throw Error('测试中的状态服务暂时离线');
      return { connected, configured, clientId: configured ? clientId : '', accountType: 'personal',
        redirectUri: origin + '/auth/callback', sync: connected ? { phase: 'incremental', history: [] } : null };
    },
    async begin(settings) {
      logins.push(settings);
      configured = true;
      return { authorizationUrl: origin + '/auth/callback?code=fixture' };
    },
    async finish(params) { assert.equal(params.get('code'), 'fixture'); connected = true; },
    async disconnect() { connected = false; },
  },
  hub: 'http://127.0.0.1:9', calendar: async () => ({ timezone: 'Asia/Shanghai', entries: [] }),
  async analyze(mail) {
    subjects.push(mail.subject);
    if (!modelAvailable) throw Error('测试中的模型暂时离线');
    return { summary: '核对作品集。', deadlines: [] };
  },
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin);
  const login = page.locator('#outlook-login'), client = page.locator('#client-id');
  await login.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.match(await login.innerText(), /设置/);
  assert.equal(await client.isVisible(), false);
  assert.match(await page.locator('#registration-status').innerText(), /部署者提供 Microsoft 应用 ID/);
  assert.match(await page.locator('#size').innerText(), /不用 Microsoft 应用 ID/);
  modelAvailable = true;
  await page.locator('#mail-trial-link').click();
  await page.evaluate(() => document.getElementById('sample').dispatchEvent(new MouseEvent('click', {bubbles:true})));
  await page.locator('#result').waitFor();
  assert.equal(subjects.length, 1);
  assert.equal(logins.length, 0);
  assert.ok(await page.locator('#subject').evaluate(node => document.activeElement === node && node.getBoundingClientRect().top >= 0));
  let failSample = true;
  await context.route('**/api/sample', route => {
    if (failSample) {failSample = false; return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'合成网络故障，可以重试。'})});}
    return route.continue();
  });
  await page.locator('#mail-trial-link').click();
  await page.getByText('合成网络故障，可以重试。', {exact:true}).waitFor();
  assert.equal(await page.locator('#mail-trial-link').isEnabled(), true);
  await page.locator('#mail-trial-link').click();
  await page.locator('#result').waitFor();
  assert.equal(subjects.length, 2);

  await login.click();
  assert.ok(await client.evaluate(node => document.activeElement === node));
  await client.fill('incorrect');
  await login.click();
  assert.equal(await client.getAttribute('aria-invalid'), 'true');
  assert.equal(logins.length, 0);
  await client.fill(clientId);
  await login.click();
  await page.locator('#outlook-inbox').waitFor();
  await page.locator('#outlook-disconnect').click();
  await login.waitFor();
  assert.equal(await client.isVisible(), false);
  await login.click();
  await page.locator('#outlook-inbox').waitFor();
  assert.deepEqual(logins, Array(2).fill({ accountType: 'personal', clientId }));
  statusAvailable = false;
  await page.reload();
  const retry = page.locator('#outlook-retry');
  await retry.waitFor();
  assert.equal(await login.isVisible(), false);
  statusAvailable = true;
  await retry.click();
  await page.locator('#outlook-inbox').waitFor();

  const file = name => ({ name: name + '.eml', mimeType: 'message/rfc822',
    buffer: Buffer.from('Subject: ' + name + '\r\n\r\nOriginal body of ' + name) });
  modelAvailable = false;
  await page.locator('#file').setInputFiles(file('Synthetic A'));
  await page.locator('#analyze').click();
  const retryModel = page.locator('#retry-analysis');
  await retryModel.waitFor();
  assert.match(await page.locator('#status').innerText(), /已读取原文，AI 分析暂不可用/);
  assert.equal(await page.locator('#body').innerText(), 'Original body of Synthetic A');
  await page.locator('#file').setInputFiles(file('Synthetic B'));
  modelAvailable = true;
  await retryModel.click();
  await page.getByText('核对作品集。', { exact: true }).waitFor();
  assert.deepEqual(subjects.slice(-2), ['Synthetic A', 'Synthetic A']);
  assert.equal(await retryModel.isVisible(), false);
  console.log('通过示例试读、首次设置、格式纠正、模拟授权、一步重连、状态恢复、离线原文和原邮件重试。');
} finally {
  await browser.close();
  if (server.listening) {
    const stopped = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await stopped;
  }
}
