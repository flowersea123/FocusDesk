import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const worker = await readFile(new URL('../../extensions/chatgpt-activity/arxiv-tabs.js', import.meta.url), 'utf8');
const article = 'https://arxiv.org/pdf/1706.03762v7#page=3';

function browser({ url = article, enabled = true, privateTab = false, active = true, focused = true, session = true, switched = false } = {}) {
  const listeners = { addListener() {} };
  const updates = [], settings = {}, calls = [];
  let reads = 0;
  const tab = { id: 12, windowId: 1, active, incognito: privateTab, url };
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal,
    fetch: async (address, request) => {
      calls.push([address.href, JSON.parse(request.body)]);
      return { ok: true, json: async () => ({ session: session && 'active' }) };
    },
    chrome: {
      tabs: {
        onUpdated: listeners, onActivated: listeners, onRemoved: listeners,
        get: async () => switched && reads++ > 0 ? { ...tab, url: 'about:blank' } : tab,
        update: async (id, change) => { updates.push(change.url); },
      },
      windows: { onFocusChanged: listeners, get: async () => ({ focused, state: 'normal' }) },
      storage: {
        local: { get: async () => ({ paperReader: enabled, port: 9001 }) },
        session: { get: async () => settings, set: async v => Object.assign(settings, v), remove: async key => { delete settings[key]; } },
      },
    },
  });
  vm.runInContext(worker, context);
  return { go: () => vm.runInContext('routeVisiblePaper(12)', context), updates, calls };
}

test('ordinary public PDF links keep the exact article version and requested page, and Back remains on arXiv', async () => {
  const b = browser();
  await b.go();
  await b.go();
  assert.deepEqual(b.updates, ['http://127.0.0.1:9001/?paper=1706.03762v7#page=3']);
  assert.deepEqual(b.calls, [['http://127.0.0.1:9001/api/v1/ai-browser', { action: 'view-status' }]]);
});

test('registration is opt-in and an unavailable recorder, private window, or focus switch leaves the original page open', async () => {
  for (const options of [
    { enabled: false }, { privateTab: true }, { active: false }, { focused: false }, { session: false }, { switched: true },
    { url: 'https://arxiv.org/abs/1706.03762' }, { url: 'https://example.org/pdf/1706.03762' },
    { url: article + '&focusdesk=off' },
  ]) {
    const b = browser(options);
    await b.go();
    assert.deepEqual(b.updates, [], JSON.stringify(options));
  }
});
