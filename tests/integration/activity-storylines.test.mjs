import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDemoServer } from '../../backend/src/service.ts';

test('the normal daily review shows a resumed paper across apps, preserves gaps and leaves unrelated tasks alone offline', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'focusdesk-story-review-'));
  const file = join(dir, 'tasks.json');
  const day = '2026-11-21';
  const iso = time => day + 'T' + time + ':00.000Z';
  const title = 'Spectroscopy of Lunar Ice';
  const tasks = [{id:'piano', title:'练习钢琴音阶', status:'todo', due_at:null}];
  const record = (time, fields) => ({
    id:randomUUID(), source:'automatic', capturedAt:iso(time), taskId:null, progress:null, nextStep:'', ...fields,
  });
  const paper = (time, page, appName) => record(time, {
    appName, summary:`查看《${title}》第 ${page} 页。`, paper:{id:'2102.00010', title, view:'pdf', position:{page,total:12}},
  });
  const rows = [
    paper('14:00', 2, 'Google Chrome'),
    record('14:05', {appName:'Notes', summary:'整理论文可见光波段证据。', activityEvidence:{kind:'work',title}}),
    record('14:12', {appName:'校园服务', summary:'核对自行车登记所缺的凭证。', activityEvidence:{kind:'work',title:'校园自行车登记凭证'}}),
    paper('14:20', 6, 'Preview'),
    record('14:21', {appName:'Google Chrome',summary:'前台窗口部分可见，尚未核实具体活动。'}),
    {...paper('14:35', 7, 'Preview'), capturedAt:'2026-11-22T00:01:00.000Z'},
  ];
  await writeFile(file, JSON.stringify({date:day,timezone:'UTC',tasks}));
  const journal = JSON.stringify({version:1,records:rows});
  await writeFile(file + '.checkpoints.json', journal);
  const now = Date.parse(iso('16:00'));
  const previousModel = process.env.FOCUSDESK_MODEL_URL;
  process.env.FOCUSDESK_MODEL_URL = 'http://127.0.0.1:1';
  const server = createDemoServer({dataPath:file, distPath:dir, now:()=>now});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    if (previousModel === undefined) delete process.env.FOCUSDESK_MODEL_URL;
    else process.env.FOCUSDESK_MODEL_URL = previousModel;
    await server.stopRecording();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/';
  const get = async path => {
    const response = await fetch(base + path);
    assert.equal(response.status,200);
    return response.json();
  };
  const review = await get('focus-review?date=' + day);
  assert.deepEqual(review.observations.map(row=>row.id),rows.slice(0,5).map(row=>row.id));
  assert.match(review.summary,/Spectroscopy of Lunar Ice/);
  assert.doesNotMatch(review.summary,/校园自行车|最近一次自动记录|时长最多|前台窗口/);
  assert.equal(review.storylines.unknownCount,1);
  assert.equal(review.storylines.goals.length,2);
  const reading = review.storylines.goals.find(goal=>goal.title.includes(title));
  assert.ok(reading);
  assert.deepEqual(reading.segments.map(segment=>segment.evidence.map(row=>row.at)), [
    [iso('14:00'),iso('14:05')], [iso('14:20')],
  ]);
  assert.match(reading.progress,/6/);
  assert.doesNotMatch(reading.progress,/读完|已完成/);
  assert.ok(review.storylines.goals.every(goal=>!goal.taskId));
  assert.deepEqual((await get('focus-review')).storylines,review.storylines);
  assert.equal((await get('daily-overview')).tasks[0].status,'todo');
  assert.equal(await readFile(file + '.checkpoints.json','utf8'),journal);
});

test('closing the Hub cancels an unfinished background grouping request', async t => {
  const dir = await mkdtemp(join(tmpdir(),'focusdesk-story-shutdown-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = join(dir,'tasks.json');
  const date = '2026-11-21';
  await writeFile(file,JSON.stringify({date,timezone:'UTC',tasks:[]}));
  await writeFile(file+'.checkpoints.json',JSON.stringify({version:1,records:['Receipt verification','Library renewal'].map((title,i)=>({
    id:randomUUID(),source:'automatic',capturedAt:date+'T11:0'+i+':00.000Z',taskId:null,appName:'Firefox',
    summary:title,activityEvidence:{title,kind:'work'},nextStep:'',progress:null,
  }))}));
  const realFetch = fetch;
  const pending = Promise.withResolvers();
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    if (new URL(url).pathname !== '/v1/chat/completions') return realFetch(url,init);
    const {signal} = init;
    pending.resolve(signal);
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  });
  const hub = createDemoServer({dataPath:file,distPath:dir,now:()=>Date.parse(date+'T12:00:00Z')});
  hub.listen(0,'127.0.0.1');
  await once(hub,'listening');
  t.after(async()=>{if (hub.listening) {hub.closeAllConnections(); await new Promise(resolve=>hub.close(resolve));}});
  const response = await realFetch('http://127.0.0.1:'+hub.address().port+'/api/v1/focus-review');
  assert.equal((await response.json()).storylines.goals.length,2);
  const signal = await pending.promise;
  assert.equal(signal.aborted,false);
  hub.closeAllConnections(); await new Promise(resolve=>hub.close(resolve));
  assert.equal(signal.aborted,true);
});
