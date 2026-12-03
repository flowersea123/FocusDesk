import assert from 'node:assert/strict';
import test from 'node:test';
import {answerDay} from '../src/day-assistant-http.ts';
import {buildDayContext} from '../src/day-context.ts';

const date = '2026-09-09';
const observations = Array.from({length:124}, (_,i)=>({
  id:'note-'+i, appName:'演练簿', source:'manual', at:new Date(Date.parse(date+'T00:00:00Z')+i*60_000).toISOString(),
  summary:i===3 ? '配料签的颜色登记为朱红。' : i===121 ? '校订留档时确认最终配料签为群青。' : '核对编号 '+i+' 的页边标记。',
}));
const day = buildDayContext({date,today:date,timezone:'UTC',trackingSince:observations[0].at,partial:false,
  totalSeconds:0,sessions:[],observations,summary:'',suggestion:null,experiment:null,previousExperimentDate:null},[]);

test('an oversized day is read in full before reconciling details far apart in time', async()=>{
  const read = [];
  const response = await answerDay(day,'配料签的颜色后来有变化吗？',[],async ({context})=>{
    const batch = JSON.parse(context);
    if (batch.notes) {
      assert.deepEqual(batch.notes.map(note=>note.text),['配料签的颜色登记为朱红。','校订留档时确认最终配料签为群青。']);
      return {paragraphs:[{text:'早先是朱红，最终留档为群青。',sourceIds:batch.notes.flatMap(n=>n.sources.map(s=>s.id))}]};
    }
    const rows = batch.pages.flatMap(p=>p.evidence);
    read.push(...rows.map(row=>row.id));
    const colors = rows.filter(row=>row.text.includes('配料签'));
    return {paragraphs:colors.length ? colors.map(row=>({text:row.text,sourceIds:[row.id]})) : [{text:'该批没有相关记录。',sourceIds:[]}]};
  },new AbortController().signal,18_000);
  assert.deepEqual(read,day.pages.flatMap(p=>p.evidence.map(row=>row.id)));
  assert.equal(response.sources.length,2);
  assert.ok(response.sources.every(s=>s.kind==='confirmed-note'));
});

test('an intermediate answer cannot cite evidence seen only in another batch', async()=>{
  const last = day.pages.at(-1).evidence.at(-2);
  assert.notEqual(last.id,day.coverage.evidenceId);
  await assert.rejects(answerDay(day,'任意问题',[],async ()=>({paragraphs:[{text:'另一页的记录。',sourceIds:[last.id]}]}),
    new AbortController().signal,18_000),/无法在这份资料中核对/);
});
