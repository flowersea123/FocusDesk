import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createDemoServer} from '../src/service.ts';
async function until(check){const end=Date.now()+30000;while(!await check()){assert.ok(Date.now()<end,'isolated recorder timeout');await delay(3);}}

test('normal recorder→coverage journal→review HTTP→day assistant keeps an hour with zero Gemini body visible without a topic',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-df-cover-')),dataPath=join(dir,'tasks.json');
  const start=Date.parse('2026-12-06T01:00:00.000Z');let clock=start,captures=0,modelCalls=0;
  await writeFile(dataPath,JSON.stringify({date:'2026-12-06',timezone:'UTC',tasks:[]}));
  const hub=createDemoServer({dataPath,distPath:dir,now:()=>clock,aiSourceFactory:()=>({poll:async()=>[],close(){}}),
    dayAssistantModel:async()=>{modelCalls++;throw Error('this read-only test must never invoke a model');},
    recorderDriver:{pollMs:1,support:async()=>({supported:true,message:''}),open:async()=>({close(){},capture:async()=>{
      clock=start+Math.min(captures++,900)*4000;return {kind:'app-only',app:'Gemini',reason:'obscured'};
    }})}});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+hub.address().port;
  const get=async path=>(await fetch(base+'/api/v1/'+path)).json();
  const post=async(path,value)=>fetch(base+'/api/v1/'+path,{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify(value)});
  assert.equal((await post('recorder',{action:'start'})).status,200);
  await until(()=>captures>=902);await post('recorder',{action:'stop'});await until(async()=>(await get('recorder')).state==='idle');
  const review=await get('focus-review?date=2026-12-06');
  assert.equal(review.foregroundCoverage.foregroundSeconds,3600);
  assert.equal(review.foregroundCoverage.periods.length,1);
  assert.deepEqual(review.foregroundCoverage.periods[0].bodyEvidence,[]);
  assert.equal(review.storylines.goals.length,0);assert.deepEqual(review.observations,[]);
  assert.equal((await get('checkpoints')).records.length,0);
  const context=await get('day-assistant?date=2026-12-06'),rows=context.pages.flatMap(page=>page.evidence);
  const foreground=rows.filter(row=>row.kind==='foreground-only');
  assert.equal(foreground.length,1);assert.equal(foreground[0].seconds,3600);
  assert.match(foreground[0].text,/Gemini 位于前台.*没有取得可核对的正文/);
  assert.deepEqual(context.totals.foreground,[{app:'Gemini',seconds:3600}]);
  assert.ok(context.topics.every(row=>row.support==='metadata-only'));
  // A separately attested title adds a weak sighting, never a work topic or reading claim.
  const caption={id:randomUUID(),source:'automatic',appName:'Gemini',capturedAt:new Date(start+20*60000).toISOString(),
    taskId:null,summary:'Gemini 的前台窗口标题为「Estuary sampling protocol」。',pageTitle:'Estuary sampling protocol',detailSource:'window-title',nextStep:'',progress:null,completedParts:[]};
  assert.equal((await post('checkpoints',caption)).status,200);
  const titled=await get('focus-review?date=2026-12-06');
  assert.equal(titled.foregroundCoverage.periods.length,1);
  assert.deepEqual(titled.foregroundCoverage.periods[0].titles,[{id:caption.id,at:caption.capturedAt,title:caption.pageTitle}]);
  assert.deepEqual(titled.foregroundCoverage.periods[0].bodyEvidence,[]);
  assert.ok(titled.storylines.goals.every(row=>row.evidenceKind==='screen-text'));
  const withTitle=await get('day-assistant?date=2026-12-06');
  assert.ok(withTitle.pages.flatMap(page=>page.evidence).some(row=>row.kind==='foreground-only'&&row.text.includes(caption.pageTitle)&&row.text.includes('仅题名，不代表阅读')));
  assert.equal(modelCalls,0);
  assert.ok(!(await readFile(dataPath+'.checkpoints.json','utf8')).includes('foregroundCoverage'));
  t.diagnostic(JSON.stringify({recordingSamples:captures,foregroundSeconds:3600,bodyRecords:0,workTopics:0,modelCalls:0,oldDataRewritten:false}));
});
