import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createDemoServer } from '../src/service.ts';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function close(server) {
  const stopped = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await stopped;
}

test('the Hub opens current and legacy mail components and recovers from unavailable or unrelated services', async t => {
  let plugin = 'unrelated';
  const calls = [];
  const mail = createServer((request, response) => {
    calls.push(request.url);
    response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    if (plugin === 'current') response.setHeader('X-FocusDesk-Component', 'outlook');
    if (plugin === 'legacy') {
      response.write('const byId = id => document.getElementById(id);\nconst outlook');
      setImmediate(() => response.end("Notice = byId('outlook-notice');"));
    } else response.end('/* unrelated script */');
  });
  const port = await listen(mail);
  t.after(() => mail.listening ? close(mail) : undefined);
  const old = process.env.FOCUSDESK_TRIAL_PORT;
  process.env.FOCUSDESK_TRIAL_PORT = String(port);
  t.after(() => {
    if (old === undefined) delete process.env.FOCUSDESK_TRIAL_PORT;
    else process.env.FOCUSDESK_TRIAL_PORT = old;
  });
  const hub = createDemoServer({ dataPath:'/does-not-exist/tasks.json', distPath:'/does-not-exist' });
  const base = 'http://127.0.0.1:' + await listen(hub);
  t.after(() => close(hub));
  const open = () => fetch(base + '/mail', { redirect:'manual' });
  const first = await open();
  assert.equal(first.status, 302);
  const fallback = first.headers.get('location');
  assert.equal(new URL(fallback).hostname, '127.0.0.1');
  assert.notEqual(new URL(fallback).port, String(port));
  const preview = await (await fetch(fallback)).text();
  assert.match(preview, /data-mail-mode="preview"/);
  assert.doesNotMatch(preview, /<script[^>]*src="\/outlook-ui\.js"/);
  assert.equal((await fetch(fallback + 'api/outlook/status')).status, 404);
  for (plugin of ['current', 'legacy']) {
    const ready = await open();
    assert.equal(ready.status, 302);
    assert.equal(ready.headers.get('location'), 'http://127.0.0.1:' + port + '/');
  }
  assert.deepEqual(calls, Array(3).fill('/outlook-ui.js'));
  await close(mail);
  const offline = await open();
  assert.equal(offline.status, 302);
  assert.equal(offline.headers.get('location'), fallback);
  const direct = await Promise.all([1, 2].map(() => fetch(base + '/mail/preview', {redirect:'manual'})));
  assert.ok(direct.every(row => row.headers.get('location') === fallback));
  const setup = await fetch(base + '/mail/connect', {redirect:'manual'});
  assert.equal(setup.status, 503);
  const page = await setup.text();
  assert.match(page, /href="\/mail\/preview">先试读一封邮件/);
  assert.match(page, /href="\/mail\/connect">重新检查 Outlook 连接/);
  assert.match(page, /href="\/">返回工作台/);
  const submit = (origin, body='') => fetch(base+'/mail/connect', {method:'POST',body,
    headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},redirect:'manual'});
  assert.equal((await submit('https://example.org')).status,403);
  assert.equal((await submit(base,'unexpected=input')).status,400);
  assert.equal((await submit(base)).status,503);
  assert.equal((await fetch(base + '/mail', { method:'POST' })).status, 405);
});
