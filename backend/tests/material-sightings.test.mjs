import test from 'node:test';
import assert from 'node:assert/strict';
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
