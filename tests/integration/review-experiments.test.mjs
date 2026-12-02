import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDemoServer } from '../../backend/src/service.ts';

test('the review asks separately for open plans, while a day export contains only its own experiment text', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'focusdesk-review-experiments-'));
  const dataPath = join(dir, 'tasks.json');
  const today = '2026-11-21';
  await writeFile(dataPath, JSON.stringify({ date: today, timezone: 'Asia/Shanghai', tasks: [] }));
  const now = () => Date.parse('2026-11-21T00:02:00+08:00');
  const server = createDemoServer({ dataPath, distPath: dir, now });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const url = origin + '/api/v1/focus-review';
  async function read(query) {
    const response = await fetch(url + '?' + query);
    assert.equal(response.status, 200);
    return response.json();
  }
  async function save(entry) {
    const response = await fetch(url + '/experiment', {
      method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(entry),
    });
    assert.equal(response.status, 200);
  }
  const early = { date: '2026-11-18', plan: '试用虚构的配音清单' };
  const late = { date: '2026-11-19', plan: '请编辑复听水声' };
  for (const entry of [early, late]) await save({ ...entry, revision: 'none' });
  const plain = await read('date=' + today);
  assert.equal(plain.previousExperimentDate, late.date);
  assert.equal(plain.pendingExperiments, undefined);
  assert.ok(!JSON.stringify(plain).includes(early.plan) && !JSON.stringify(plain).includes(late.plan));
  const dashboard = await read('date=' + today + '&include=pending-experiments');
  assert.deepEqual(dashboard.pendingExperiments, [late, early]);
  assert.equal(dashboard.earliestNewExperimentDate, '2026-08-23');
  assert.deepEqual((await read('date=' + late.date + '&include=pending-experiments')).pendingExperiments, [early]);
  const original = await read('date=' + early.date);
  await save({ ...original.experiment, outcome: '请同事复听后，她仍然听不清。' });
  assert.deepEqual((await read('include=pending-experiments')).pendingExperiments, [late]);
  const reviewed = await read('date=' + early.date);
  assert.equal(reviewed.experiment.reviewedOn, today);
  assert.equal(reviewed.experiment.outcome, '请同事复听后，她仍然听不清。');
  assert.ok(!JSON.stringify(await read('date=' + today)).includes(reviewed.experiment.outcome));
  const selection = await read('date=' + today + '&include=experiment-feedback');
  assert.deepEqual(selection.experimentFeedbacks, [{planDate:early.date, reviewedOn:today, plan:early.plan, outcome:reviewed.experiment.outcome}]);
  assert.ok(!JSON.stringify(selection).includes(late.plan));
  assert.equal(selection.pendingExperiments,undefined);

  const remove = (revision, requestOrigin = origin) => fetch(url + '/experiment', {
    method: 'DELETE', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: early.date, revision }),
  });
  assert.equal((await remove(original.experiment.revision)).status, 409);
  assert.equal((await remove(reviewed.experiment.revision, 'https://example.com')).status, 403);
  assert.deepEqual((await read('date=' + early.date)).experiment, reviewed.experiment);
  assert.equal((await remove(reviewed.experiment.revision)).status, 200);
  assert.equal((await remove(reviewed.experiment.revision)).status, 200);
  assert.equal((await read('date=' + early.date)).experiment, null);
  assert.equal((await read('date=' + late.date)).experiment.plan, late.plan);
});
