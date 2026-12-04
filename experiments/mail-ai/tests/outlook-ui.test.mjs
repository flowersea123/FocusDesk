import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const script = await readFile(new URL('../outlook-ui.js', import.meta.url), 'utf8');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const state = changes => ({ connected: true, configured: true, accountType: 'personal',
  clientId: '11111111-2222-3333-4444-555555555555', sync: { phase: 'incremental',
    lastSyncAt: '2026-12-01T01:00:00Z', history: [], ...changes } });
const response = (value, status = 200) => ({ ok: status < 400, status, json: async () => value });
const settle = () => new Promise(resolve => setImmediate(resolve));

// Exercise the shipped browser script and its event/polling boundaries without
// an account, server, browser installation, or an additional DOM dependency.
function setup(mode = 'full') {
  const nodes = new Map(), requests = [], intervals = [], documentEvents = new Map();
  const node = id => {
    if (!nodes.has(id)) {
      const events = new Map();
      nodes.set(id, { id, textContent: '', value: '', disabled: false, hidden: false,
        open: false, children: [], addEventListener: (event, handler) => events.set(event, handler),
        trigger: (event = 'click') => events.get(event)?.({ preventDefault() {} }),
        removeAttribute() {}, setAttribute() {}, focus() {}, append(child) { this.children.push(child); },
        replaceChildren() { this.children = []; }, contains: () => false,
        querySelectorAll: () => buttons.filter(button => !button.disabled) });
    }
    return nodes.get(id);
  };
  const buttons = ['outlook-sync', 'outlook-disconnect', 'outlook-login', 'outlook-retry', 'outlook-reconnect', 'outlook-more'].map(node);
  const types = [{ value: 'personal', addEventListener() {} }, { value: 'organization', addEventListener() {} }];
  types.value = 'personal';
  node('connect-form').elements = { accountType: types };
  const document = { body: { dataset: { mailMode: mode } }, hidden: false,
    getElementById: node, createElement: () => ({ children: [], append(child) { this.children.push(child); }, textContent: '' }),
    addEventListener: (event, handler) => documentEvents.set(event, handler) };
  vm.runInNewContext(script, { document, URLSearchParams, Intl, Date,
    location: { hash: '', port: '5184', assign() {} }, history: { replaceState() {} },
    savingMailPlans: new Set(), mailPlanDrafts: new Map(), mailPlanForm() {},
    setInterval: handler => intervals.push(handler),
    fetch: (url, options) => { const result = deferred(); requests.push({ url, options, ...result }); return result.promise; } });
  return { node, requests, poll: () => intervals[0]?.(), visible: () => documentEvents.get('visibilitychange')?.(),
    statuses: () => requests.filter(request => request.url.startsWith('/api/outlook/status')),
    posts: () => requests.filter(request => request.options?.method === 'POST') };
}
async function connected() {
  const ui = setup();
  ui.statuses()[0].resolve(response(state()));
  await settle();
  return ui;
}

test('manual sync immediately shows progress, polls while pending, and never submits twice', async () => {
  const ui = await connected();
  ui.node('outlook-sync').trigger();
  assert.equal(ui.node('outlook-state').textContent, 'Syncing');
  assert.equal(ui.node('outlook-sync').disabled, true);
  ui.node('outlook-sync').trigger(); // Even programmatic duplicate events are guarded.
  assert.equal(ui.posts().length, 1);
  ui.poll();
  assert.equal(ui.statuses().length, 2);
  // A lagging idle snapshot must not erase the active action's progress.
  ui.statuses()[1].resolve(response(state({ syncing: false })));
  await settle();
  assert.match(ui.node('outlook-state').textContent, /^Syncing/);
  ui.posts()[0].resolve(response({}));
  await settle();
  assert.equal(ui.node('outlook-state').textContent, 'Reading sync results…');
  ui.statuses().at(-1).resolve(response(state({ lastSyncAt: '2026-12-01T01:01:00Z' })));
  await settle();
  assert.match(ui.node('outlook-state').textContent, /Watching for new mail.*09:01/);
  assert.equal(ui.node('outlook-sync').disabled, false);
});

test('stale success and failure polls cannot overwrite either starting progress or the final result', async () => {
  for (const fail of [false, true]) {
    const ui = await connected();
    ui.poll();
    const old = ui.statuses().at(-1);
    ui.node('outlook-sync').trigger();
    if (fail) old.reject(Error('old status failure'));
    else old.resolve(response(state({ phase: 'error', lastError: 'old error' })));
    await settle();
    assert.equal(ui.node('outlook-state').textContent, 'Syncing');
    ui.poll();
    const pendingPoll = ui.statuses().at(-1);
    ui.posts()[0].resolve(response({}));
    await settle();
    ui.statuses().at(-1).resolve(response(state({ lastSyncAt: '2026-12-01T01:02:00Z' })));
    await settle();
    const final = ui.node('outlook-state').textContent;
    if (fail) pendingPoll.reject(Error('late progress failure'));
    else pendingPoll.resolve(response(state({ syncing: true })));
    await settle();
    assert.equal(ui.node('outlook-state').textContent, final);
    assert.match(final, /09:02/);
    assert.equal(ui.node('outlook-retry').hidden, true);
  }
});

test('temporary progress read failures preserve progress and the connected panel; POST failures can retry', async () => {
  const ui = await connected();
  ui.node('outlook-sync').trigger();
  ui.poll();
  ui.statuses().at(-1).reject(Error('temporary read failure'));
  await settle();
  assert.match(ui.node('outlook-state').textContent, /^Syncing.*暂时无法读取进度/);
  assert.equal(ui.node('outlook-inbox').hidden, false);
  ui.posts()[0].reject(Error('同步请求未能送达，请重试。'));
  await settle();
  ui.statuses().at(-1).resolve(response(state()));
  await settle();
  assert.equal(ui.node('outlook-notice').textContent, '同步请求未能送达，请重试。');
  assert.equal(ui.node('outlook-sync').disabled, false);
  ui.node('outlook-sync').trigger();
  assert.equal(ui.posts().length, 2);
  assert.equal(ui.node('outlook-notice').textContent, '');
  assert.equal(ui.node('outlook-state').textContent, 'Syncing');
});

test('HTTP success uses the worker result, including recoverable Graph or model errors', async () => {
  const ui = await connected();
  ui.node('outlook-sync').trigger();
  ui.posts()[0].resolve(response({}));
  await settle();
  ui.statuses().at(-1).resolve(response(state({ phase: 'error', lastError: '无法读取 Outlook 新邮件，下次继续同步。',
    history: [{ id: 'synthetic', subject: '合成新邮件', summary: null, status: 'retry', reason: '本机模型暂未完成分析，将重试。', actions: [] }] })));
  await settle();
  assert.match(ui.node('outlook-state').textContent, /^Sync needs attention.*无法读取 Outlook 新邮件/);
  assert.equal(ui.node('outlook-reconnect').hidden, false);
  assert.ok(ui.node('outlook-history').children[0].children.some(child => child.textContent === '本机模型暂未完成分析，将重试。'));
  assert.equal(ui.node('outlook-sync').disabled, false);
  assert.doesNotMatch(ui.node('outlook-notice').textContent, /success|imported|成功|已导入/i);
});

test('a failed final status read cannot leave a completed request displaying progress', async () => {
  const ui = await connected();
  ui.node('outlook-sync').trigger();
  ui.posts()[0].resolve(response({}));
  await settle();
  ui.statuses().at(-1).reject(Error('status offline'));
  await settle();
  assert.match(ui.node('outlook-state').textContent, /^Status unavailable/);
  assert.equal(ui.node('outlook-retry').hidden, false);
  ui.node('outlook-retry').trigger();
  ui.statuses().at(-1).resolve(response(state()));
  await settle();
  assert.match(ui.node('outlook-state').textContent, /^Watching for new mail/);
});


test('a rejected sync response retains the server explanation and restores retry', async () => {
  const ui = await connected();
  ui.node('outlook-sync').trigger();
  ui.posts()[0].resolve(response({ error: '请先连接 Outlook。' }, 409));
  await settle();
  ui.statuses().at(-1).resolve(response({ connected: false, configured: true, accountType: 'personal', sync: null }));
  await settle();
  assert.equal(ui.node('outlook-notice').textContent, '请先连接 Outlook。');
  assert.equal(ui.node('outlook-state').textContent, 'Disconnected');
  assert.equal(ui.node('connect-form').hidden, false);
  assert.equal(ui.node('outlook-sync').disabled, false);
});

test('account-free preview still starts no status poll or request', () => {
  const ui = setup('preview');
  ui.poll();
  ui.visible();
  assert.equal(ui.requests.length, 0);
});
