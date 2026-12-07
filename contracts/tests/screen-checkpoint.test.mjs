import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validScreenVisitId } from '../screen-checkpoint.ts';

test('screen visit hints accept only opaque random UUIDv4 values, with absence compatible',()=>{
  const id=randomUUID();
  assert.ok(validScreenVisitId(id));assert.ok(validScreenVisitId(id.toUpperCase()));
  for(const value of [undefined,null,'','same lesson','https://example.test/chat/one',id.slice(0,14)+'1'+id.slice(15),{},42])
    assert.equal(validScreenVisitId(value),false);
});

test('accumulated excerpts carry two or three ordered source frames with exact coverage and new evidence per frame',async()=>{
  const {validActivityEvidence}=await import('../screen-checkpoint.ts');
  const lines=['The harbor pressure changes before the next coastal storm.',
    'The harbor pressure rises as a storm moves toward the shore.',
    'The harbor pressure falls when the storm leaves the coast.'];
  const frames=lines.map((line,index)=>({capturedAt:new Date(Date.parse('2026-12-06T01:00:00.000Z')+index*20_000).toISOString(),lines:[line]}));
  const evidence={kind:'reading',readingSource:'visible-content',title:'harbor pressure',visibleLines:lines,visibleFrames:frames};
  assert.equal(validActivityEvidence(evidence),true);
  assert.equal(validActivityEvidence({...evidence,visibleFrames:[frames[0],{...frames[2],lines:lines.slice(1)}]}),true);
  for(const visibleFrames of [
    [frames[0]], [...frames,frames[2]], [frames[0],frames[0]], [frames[1],frames[0]],
    [frames[0],{...frames[1],capturedAt:frames[0].capturedAt},frames[2]],
    [frames[0],{...frames[1],capturedAt:'2026-12-06T01:00:46.000Z'},{...frames[2],capturedAt:'2026-12-06T01:01:10.000Z'}],
    [frames[0],{...frames[1],capturedAt:'2026-12-06T01:00:20Z'},frames[2]],
    [{...frames[0],lines:lines.slice(0,2)},{...frames[1],lines:[lines[0]]},frames[2]],
    [frames[0],{...frames[1],lines:['An unseen sentence is not source evidence.']},frames[2]],
    [frames[0],frames[2]], [frames[0],{...frames[1],image:'unwanted pixels'},frames[2]],
    [frames[0],{...frames[1],lines:[lines[1],lines[1]]},frames[2]], null,{}
  ]) assert.equal(validActivityEvidence({...evidence,visibleFrames}),false,JSON.stringify(visibleFrames));
  assert.equal(validActivityEvidence({...evidence,readingSource:'ai-reply'}),false);
  assert.equal(validActivityEvidence({...evidence,kind:'work'}),false);
  const {visibleFrames:_,...legacy}=evidence;
  assert.equal(validActivityEvidence(legacy),true);
});

test('title provenance distinguishes visible headings, recurring excerpt topics and neutral fragment labels without upgrading legacy evidence',async()=>{
  const {validActivityEvidence}=await import('../screen-checkpoint.ts');
  const base={kind:'reading',readingSource:'visible-content',title:'harbor pressure',visibleLines:[
    'The harbor pressure changes before a coastal storm.','The harbor pressure rises during the storm.']};
  for(const titleSource of ['visible-heading','excerpt-topic','fragment-label'])
    assert.equal(validActivityEvidence({...base,titleSource}),true);
  assert.equal(validActivityEvidence(base),true);
  for(const titleSource of ['model-guess','',null,42]) assert.equal(validActivityEvidence({...base,titleSource}),false);
  assert.equal(validActivityEvidence({kind:'reading',readingSource:'ai-reply',title:'harbor pressure',titleSource:'visible-heading'}),false);
  assert.equal(validActivityEvidence({kind:'work',title:'harbor pressure',titleSource:'excerpt-topic'}),false);
  const frames=base.visibleLines.map((line,index)=>({capturedAt:new Date(Date.parse('2026-12-06T01:00:00.000Z')+index*10_000).toISOString(),lines:[line]}));
  assert.equal(validActivityEvidence({...base,titleSource:'excerpt-topic',visibleFrames:frames}),true);
  for(const titleSource of ['visible-heading','fragment-label']) assert.equal(validActivityEvidence({...base,titleSource,visibleFrames:frames}),false);
});


test('a single weak excerpt is allowed only as an explicit generic label with a complete safe sentence',async()=>{
  const {validActivityEvidence}=await import('../screen-checkpoint.ts');
  const base={kind:'reading',readingSource:'visible-content',title:'可见画面摘录',titleSource:'fragment-label',
    visibleLines:['A fully visible sentence describes the changing harbor pressure.']};
  assert.equal(validActivityEvidence(base),true);
  for(const change of [{titleSource:undefined},{titleSource:'excerpt-topic'},{titleSource:'visible-heading'},
    {visibleLines:['A clipped sentence without an ending']},{visibleLines:['Short.']},{visibleLines:['A sentence that still ends with hidden content…']},
    {visibleLines:['Password: fixture-secret-123.']},{visibleFrames:[]}])
    assert.equal(validActivityEvidence({...base,...change}),false,JSON.stringify(change));
});
