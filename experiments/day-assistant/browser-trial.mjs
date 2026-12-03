// Runs the built Hub UI and real route in headless Chromium; only the answer generator is replaced.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fiction, openFictionHub } from './fixture.mjs';

const {chromium} = await import(process.env.FOCUSDESK_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.FOCUSDESK_PLAYWRIGHT_MODULE).href : 'playwright');
const now = fiction.date + 'T23:59:54+08:00';
const calls = [];
let fail = false;
let pause = false;
let interrupted;
const answer = '在成本底稿中补进了 380 元返程车费。';
const hub = await openFictionHub({now, distPath:process.env.FOCUSDESK_TEST_DIST, model:async input => {
  calls.push(input);
  if (pause) {
    pause = false;
    return new Promise((_, reject) => input.signal.addEventListener('abort', () => {
      interrupted?.();
      reject(Error('虚构请求已停止'));
    }, {once:true}));
  }
  if (fail) { fail = false; throw Error('合成故障'); }
  const day = JSON.parse(input.context);
  const row = day.pages.flatMap(page => page.evidence).find(row => row.text.includes('380'));
  return {paragraphs:[{text:answer, sourceIds:[row.id]}]};
}});
let browser;
try {
  browser = await chromium.launch({headless:true, executablePath:process.env.FOCUSDESK_CHROME});
  for (const width of [375,1280]) {
    const height = width === 375 ? 812 : 820;
    const context = await browser.newContext({viewport:{width,height},timezoneId:fiction.timezone,locale:'zh-CN'});
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === hub.origin ? route.continue() : route.abort());
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.clock.setFixedTime(new Date(now));
      await page.goto(hub.origin);
      const startCount = calls.length;
      const entry = page.getByRole('button', {name:/问今天|AI 助手/}).first();
      await entry.click();
      const panel = page.getByRole('dialog', {name:/AI 助手/});
      const input = panel.getByRole('textbox', {name:'问题'});
      const send = panel.getByRole('button', {name:'发送给 GPT'});
      assert.equal(await send.isEnabled(), false);
      await panel.getByRole('button', {name:'这一天主要做了什么？'}).click();
      assert.equal(await input.inputValue(), '这一天主要做了什么？');
      assert.equal(calls.length, startCount, 'a suggested question must not send records without submit');
      await input.fill('');
      if (process.env.FOCUSDESK_TEST_SCREENSHOTS) {
        await page.screenshot({path:path.join(process.env.FOCUSDESK_TEST_SCREENSHOTS, 'welcome-' + width + '.png')});
      }
      await panel.getByRole('button', {name:'查看当天资料'}).click();
      const dossier = panel.getByRole('region', {name:'当天资料'});
      const firstPage = dossier.locator('.day-chat-page').first();
      assert.equal(await firstPage.locator('li').count(), 0);
      await firstPage.locator('summary').click();
      await firstPage.getByText(/漏计的返程车费/).first().waitFor();
      const hints = dossier.locator('.day-chat-weak-topics');
      await hints.locator('summary').click();
      await hints.getByRole('button', {name:/婚宴/}).click();
      await dossier.locator('li').filter({hasText:'婚宴结算'}).waitFor();
      assert.equal(await dossier.locator('li').filter({hasText:'380'}).count(), 0);
      assert.equal(calls.length, startCount, 'local preview sent data to the model');
      await panel.getByRole('button', {name:'返回对话'}).click();
      await input.fill(fiction.cases[0].question);
      await send.click();
      await panel.getByText(answer, {exact:true}).waitFor();
      const proof = panel.locator('details').filter({has:page.getByText('1 条依据', {exact:true})});
      await proof.locator(':scope > summary').click();
      await proof.getByText(/四张运输报价/).waitFor();
      const row = JSON.parse(calls[startCount].context).pages.flatMap(page => page.evidence).find(row => row.text.includes('380'));
      assert.ok(JSON.parse(calls[startCount].context).pages.flatMap(page => page.evidence).some(row => row.text.includes('松绿色')));
      await proof.getByText('记录编号', {exact:true}).click();
      await proof.getByText(row.id, {exact:false}).waitFor();
      assert.match(await proof.innerText(), /本人记录|手动|确认/);
      const bounds = await panel.evaluate(el => {
        const r = el.getBoundingClientRect();
        const input = el.querySelector('textarea').getBoundingClientRect();
        return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,innerWidth,innerHeight,
          inputBottom:input.bottom, horizontalOverflow:el.scrollWidth - el.clientWidth};
      });
      assert.ok(bounds.left >= -1 && bounds.top >= -1 && bounds.right <= width + 1 && bounds.bottom <= height + 1);
      assert.ok(bounds.horizontalOverflow <= 1 && bounds.inputBottom <= height + 1);
      if (process.env.FOCUSDESK_TEST_SCREENSHOTS) {
        await page.screenshot({path:path.join(process.env.FOCUSDESK_TEST_SCREENSHOTS, 'chat-' + width + '.png')});
      }
      const follow = '刚提到的运费具体是哪笔？';
      await input.fill(follow);
      fail = true;
      await send.click();
      await panel.getByRole('alert').waitFor();
      assert.equal(await input.inputValue(), follow);
      await send.click();
      await panel.getByText(answer, {exact:true}).nth(1).waitFor();
      assert.equal(calls.length, startCount + 3);
      assert.deepEqual(calls.at(-1).history.map(turn => turn.role), ['user','assistant']);
      assert.ok(calls.at(-1).history[1].text.includes(answer));
      assert.equal(calls.at(-1).context, calls[startCount].context);
      const cancelQuestion = '这次先停一下。';
      await input.fill(cancelQuestion);
      pause = true;
      const canceled = new Promise(resolve => { interrupted = resolve; });
      await send.click();
      await panel.getByRole('status').filter({hasText:'GPT'}).waitFor();
      const deadline = Date.now() + 3000;
      while (calls.length < startCount + 4 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(calls.length, startCount + 4, 'cancel check must begin with a real pending model request');
      await panel.getByRole('button', {name:'停止回答'}).click();
      await Promise.race([canceled, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('request was not aborted')), 2500);
        timer.unref();
      })]);
      await panel.getByRole('alert').filter({hasText:'停止'}).waitFor({timeout:3000}).catch(async error => {
        throw Error('Cancel UI: ' + JSON.stringify({modelCalls:calls.length-startCount, draft:await input.inputValue(),
          text:(await panel.innerText()).slice(-320)}), {cause:error});
      });
      assert.equal(await input.inputValue(), cancelQuestion);
      assert.equal(calls.length, startCount + 4, 'stop must not resubmit the same prompt');
      assert.ok(await input.evaluate(node => node === document.activeElement));
      await panel.getByRole('button', {name:'关闭 AI 助手'}).click();
      assert.equal(await panel.isVisible(), false);
      await page.evaluate(() => { window.location.hash = '#review'; });
      await page.getByLabel('回顾日期').fill('2026-11-28');
      await page.getByRole('button', {name:'问这一天'}).click();
      await panel.locator('time[datetime="2026-11-28"]').waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(await panel.getByText(answer, {exact:true}).count(), 0);
      await panel.getByRole('button', {name:'查看当天资料'}).click();
      await panel.getByText('2026-11-28 · Asia/Shanghai').waitFor();
      await page.evaluate(() => { window.location.hash = '#calendar?date=2026-11-29'; });
      await panel.waitFor({state:'hidden'});
      await page.getByRole('button', {name:'AI 助手',exact:true}).click();
      await panel.locator('time[datetime="2026-11-29"]').waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(calls.length, startCount + 4);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({width,height,application:'built FocusDesk Hub', model:'test double', bounds,
        openPreviewWithoutModel:true, citedRecordExpanded:true, visibleSourceId:row.id,
        errorPreservesDraft:true, retrySendsFollowup:true, cancellationStopsRequest:true, reviewDateIsolated:true, calendarDateIsolated:true}));
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await hub.close();
}
