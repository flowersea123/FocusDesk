import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDemoServer } from '../src/service.ts';

test('daily review carries only the active task’s saved next action across local midnight', async t => {
  const dir = await mkdtemp(join(tmpdir(),'focusdesk-review-next-'));
  const file = join(dir,'tasks.json');
  const today = '2026-11-21';
  const tasks = ['lab','letters','finished'].map(id => ({id, title:id, status:id === 'finished' ? 'done' : 'todo', due_at:null}));
  await writeFile(file,JSON.stringify({date:today,timezone:'Asia/Shanghai',tasks}));
  const row = (taskId,at,nextStep,fields = {}) => ({id:randomUUID(),taskId,capturedAt:new Date(at).toISOString(),
    source:'manual',summary:'Recorded evidence for ' + taskId,nextStep,progress:null,...fields});
  const step = row('lab','2026-11-20T15:50Z','Compare the two lens diagrams',{readingDocument:'Optics A.pdf',readingSection:'Methods'});
  const open = row('lab','2026-11-20T16:02Z','',{source:'automatic',appName:'Preview',detailSource:'window-title',pageTitle:'Optics A.pdf'});
  const rows = [
    step, row('letters','2026-11-20T15:55Z','Unrelated mailing step'),
    row('finished','2026-11-20T15:56Z','Retired finished task'), open,
    row('finished','2026-11-20T16:01Z','Retired finished task'),
    row('lab','2026-11-21T02:00Z','Not captured yet'), row('lab','2026-11-22T02:00Z','Future day step'),
  ];
  const save = () => writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:rows}));
  await save();
  const server = createDemoServer({dataPath:file,distPath:dir,now:()=>Date.parse('2026-11-21T01:00Z')});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true});});
  const review = async day => {
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/focus-review?date='+day);
    const result = await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    return result;
  };
  const current = await review(today);
  assert.equal(current.suggestion.action,step.nextStep);
  assert.equal(current.suggestion.checkpointId,step.id);
  assert.match(current.suggestion.evidence,/2026-11-20.*lab.*手动确认/);
  assert.deepEqual(current.observations.map(r=>r.id),[rows[4].id,open.id]);
  assert.doesNotMatch(JSON.stringify(current),/Unrelated mailing|Retired finished task|Not captured yet|Future day step/);
  assert.equal((await review('2026-11-19')).suggestion,null);

  const updater = row(null,'2026-11-21T00:04Z','Click Advanced…',{source:'automatic',appName:'Updater'});
  rows.push(updater);
  await save();
  const history = await (await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/checkpoints?limit=50')).json();
  assert.equal(history.records.find(r=>r.id===updater.id).nextStep,'');
  assert.doesNotMatch(JSON.stringify(await review(today)),/Click Advanced/);

  const newDocument = row('lab','2026-11-21T00:10Z','',{readingDocument:'Optics B',readingSection:'Results'});
  rows.push(newDocument);
  await save();
  const changed = await review(today);
  assert.equal(changed.suggestion?.checkpointId,undefined);
  assert.doesNotMatch(JSON.stringify(changed),/Compare the two lens diagrams/);

  const thisMorning = row('lab','2026-11-20T16:08Z','Already superseded today',{readingDocument:'Optics A.pdf',readingSection:'Methods'});
  rows.push(thisMorning);
  await save();
  const final = await review(today);
  assert.equal(final.observations.find(r=>r.id===thisMorning.id).nextStep,undefined);
  const historical = await review('2026-11-20');
  assert.doesNotMatch(JSON.stringify(historical),/Already superseded today|Optics B|Not captured yet|Future day step/);
});
