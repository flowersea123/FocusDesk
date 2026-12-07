import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {questionWitnesses} from '../src/day-evidence-index.ts';
import {repairUnsupportedDayNumbers,completeQuestionWitnesses} from '../src/day-answer-grounding.ts';
import {answerDay} from '../src/day-assistant-http.ts';

const fixture=JSON.parse(await readFile(new URL('./fixtures/small-day-question-coverage.json',import.meta.url),'utf8'));
function reconstructedDay() {
  const {generator}=fixture;
  const records=fixture.records.map((record,index)=>({...record,kind:'confirmed-note',source:'手动记录',text:generator.prefix.replace('{number}',String(index+1))+generator.boilerplate.repeat(generator.repeat)+(generator.additions[index]??'')}));
  return {...fixture.header,topics:[],pages:[{number:1,subjects:[],sources:['手动记录'],kinds:['confirmed-note','coverage'],evidence:[...records,fixture.coverage]}]};
}

test('the frozen actual failure gains all compound-question original witnesses, including the source omitted by the model',()=>{
  const day=reconstructedDay();
  assert.ok(!fixture.previousWorkingNotes.some(note=>note.text.includes('18:30')));
  const witnesses=questionWitnesses(day,fixture.question);
  assert.deepEqual(witnesses.map(row=>({text:row.text,id:row.sourceIds[0]})),fixture.expected);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(row=>[row.id,row])));
  const repaired=repairUnsupportedDayNumbers(fixture.wrongModelAnswer.paragraphs,rows,day,fixture.question);
  const completed=completeQuestionWitnesses(repaired,witnesses);
  for(const expected of fixture.expected) assert.ok(completed.some(row=>row.text.includes(expected.text)&&row.sourceIds.includes(expected.id)));
  assert.equal(completed.length,3);
  assert.ok(!completed.some(row=>row.text.includes('浇水')));
});

test('lossy chapter selection and replay of the real wrong final answer cannot erase compound-question witnesses',async()=>{
  const day=reconstructedDay();let finalContext;
  const model=async input=>{
    const context=JSON.parse(input.context);
    if(input.phase==='answer') {finalContext=context;return fixture.wrongModelAnswer;}
    if(context.notes) return {paragraphs:[{text:context.notes[0].text,sourceIds:context.notes[0].sources.map(source=>source.id)}]};
    const row=context.pages.flatMap(page=>page.evidence).find(row=>row.kind!=='coverage');
    return {paragraphs:[{text:fixture.generator.boilerplate,sourceIds:[row.id]}]};
  };
  model.requestBudget=8000;model.groundedFallback=true;
  const answer=await answerDay(day,fixture.question,[],model,new AbortController().signal);
  for(const expected of fixture.expected) {
    assert.ok(finalContext.notes.some(note=>note.text===expected.text&&note.sources.some(source=>source.id===expected.id)));
    assert.ok(answer.paragraphs.some(row=>row.text.includes(expected.text)&&row.sourceIds.includes(expected.id)));
  }
  assert.equal(answer.paragraphs.length,3);
});

test('advice stays open and literal clock witnesses use the middle recording timestamp instead of its row ordinal',()=>{
  const day=reconstructedDay();
  assert.deepEqual(questionWitnesses(day,'给我三条建议'),[]);
  const literal=questionWitnesses(day,'09:15做了什么？');
  assert.ok(literal.some(row=>row.sourceIds.includes(fixture.records[15].id)&&row.text.includes('09:15:00')));
  const witnesses=questionWitnesses(day,fixture.question),advice={text:'建议保存提交凭证，再等待反馈。',sourceIds:[]};
  const result=completeQuestionWitnesses([advice],witnesses);
  assert.ok(result.includes(advice));
  assert.equal(result.length,4);
});
