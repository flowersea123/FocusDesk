import test from 'node:test';
import assert from 'node:assert/strict';
import {observedDocument} from '../src/foreground-recorder.ts';
import {buildActivityStorylines} from '../src/activity-storylines.ts';
import {dayActivityReading,dayActivityBlocks,dayActivityWindowClues} from '../../contracts/day-activity.ts';

const at=minute=>new Date(Date.UTC(2026,10,18,1,minute)).toISOString();
const observation=(minute,fields)=>({id:'synthetic-'+minute,at:at(minute),source:'automatic',appName:'Synthetic Reader',summary:'正在查看《Synthetic Field Handbook》。',...fields});
const evidence=stories=>stories.goals.flatMap(goal=>goal.segments.flatMap(segment=>segment.evidence));

test('historical raw document sightings gain an explicit identity basis without inventing page or duration',()=>{
  for(const identity of [
    {readingDocument:'Synthetic Field Handbook'},
    {activityEvidence:{kind:'reading',title:'Synthetic Field Handbook'}},
    {paper:{id:'2410.12345',view:'pdf',title:'Synthetic Field Handbook'}},
  ]) {
    const stories=buildActivityStorylines({observations:[observation(0,identity),observation(5,identity)]});
    assert.ok(evidence(stories).length>=2);
    assert.ok(evidence(stories).every(row=>row.basis==='observed-material'));
    const reading=dayActivityReading(stories);
    assert.equal(reading.goals.length,1);
    assert.equal(reading.goals[0].records.length,1);
    assert.equal(reading.goals[0].records[0].copies.length,1);
    assert.deepEqual(reading.goals[0].intervals,[]);
    assert.deepEqual(dayActivityBlocks(stories),[]);
  }
});

test('an informative caption remains only a caption even when repeated beside an identical material name',()=>{
  const title='Synthetic Field Handbook';
  const stories=buildActivityStorylines({observations:[
    observation(0,{detailSource:'window-title',pageTitle:title,summary:'窗口题名为 '+title}),
    observation(4,{detailSource:'window-title',pageTitle:title,summary:'窗口题名为 '+title}),
  ]});
  assert.ok(evidence(stories).every(row=>row.basis!=='observed-material'));
  assert.equal(dayActivityReading(stories).goals.length,0);
  assert.deepEqual(dayActivityBlocks(stories),[]);
  const clues=dayActivityWindowClues(stories);
  assert.equal(clues.length,1);assert.equal(clues[0].items.length,1);
  assert.deepEqual(clues[0].items[0].times,[Date.parse(at(0)),Date.parse(at(4))]);
});

test('source-corroborated article prose survives the producer and default day projection without becoming duration',()=>{
  const title='Riverbank soil survey';
  const passage='Farmers measured soil moisture after the river returned to its banks.';
  const found=observedDocument({title,passages:[passage,'The field team compared samples collected near the river.']},null);
  const rows=[observation(0,{...found,appName:'Google Chrome'}),observation(5,{...found,appName:'Google Chrome'})];
  const stories=buildActivityStorylines({observations:rows});
  assert.equal(evidence(stories)[0].basis,'observed-material');
  assert.equal(evidence(stories)[0].description,'查看《'+title+'》 · 正文提到“'+passage+'”');
  const reading=dayActivityReading(stories);
  assert.equal(reading.goals.length,1);
  assert.equal(reading.goals[0].records.length,1);
  assert.equal(reading.goals[0].records[0].copies.length,1);
  assert.match(reading.goals[0].records[0].evidence.description,/正文提到/);
  assert.deepEqual(reading.goals[0].intervals,[]);
  assert.deepEqual(dayActivityBlocks(stories),[]);
  const legacy=buildActivityStorylines({observations:[observation(0,{summary:'正文提到“'+passage+'”',
    detailSource:'window-title',pageTitle:title,appName:'Google Chrome'})]});
  assert.equal(dayActivityReading(legacy).goals.length,0);
});

test('a long verified article title cannot truncate away its supporting quote delimiter',()=>{
  const title='Riverbank soil monitoring and seasonal field measurements with distributed environmental sensors in coastal floodplains';
  const passage='Farmers measured soil moisture after the river returned to its banks and compared the results against the earlier field measurements collected during the spring survey.';
  const found=observedDocument({title,passages:[passage]},null);
  const stories=buildActivityStorylines({observations:[observation(0,{...found,appName:'Google Chrome'})]});
  assert.ok(evidence(stories)[0].description.length<=240);
  assert.match(evidence(stories)[0].description,/ · 正文提到“.+”$/u);
  assert.equal(dayActivityReading(stories).goals.length,1);
});

test('new material evidence carries nested document identity and quote independently of caption formatting',()=>{
  const title='Review of 《Chapter One》';
  const passage='The shoreline measurements remained stable during the later field survey.';
  const found=observedDocument({title,passages:[passage]},null);
  const stories=buildActivityStorylines({observations:[observation(0,{...found,appName:'Google Chrome'})]});
  const row=evidence(stories)[0];
  assert.deepEqual(row.material,{title,excerpt:passage});
  row.description='Viewed document: '+title;
  const reading=dayActivityReading(stories);
  assert.equal(reading.goals.length,1);
  assert.equal(reading.goals[0].records[0].evidence.description,'查看《'+title+'》 · 正文提到“'+passage+'”');
  assert.deepEqual(reading.goals[0].intervals,[]);
  assert.equal(dayActivityBlocks(stories).length,0);
  // Merely having a title-shaped caption does not set the typed attestation.
  const caption=buildActivityStorylines({observations:[observation(1,{pageTitle:title,detailSource:'window-title'})]});
  assert.ok(evidence(caption).every(item=>item.material===undefined));
});
