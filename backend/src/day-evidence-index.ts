import type {DayAnswerParagraph,DayContext} from '../../contracts/day-assistant.ts';
import {sourceQuoteOptions} from './day-assistant-model.ts';

export type QuestionWitness=DayAnswerParagraph & {questionPart:number};
function features(text:string) {
  const found=new Set<string>();
  for(const word of text.toLowerCase().match(/[a-z0-9]+/g)??[]) found.add(word);
  for(const run of text.match(/[\p{Script=Han}]+/gu)??[]) for(let size=1;size<=4;size++) for(let offset=0;offset+size<=run.length;offset++) found.add(run.slice(offset,offset+size));
  return found;
}
function clockHours(text:string) {
  if(/^\d+$/.test(text)) return Number(text);
  const digit:Record<string,number>={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if(text==='十') return 10;
  if(text.includes('十')) {const [a,b]=text.split('十');return (a?digit[a]:1)*10+(b?digit[b]:0);}
  return digit[text];
}
/** Preserve rare, question-relevant original statements independently of a small
 * model's lossy choices. The complete original day is still read by every batch. */
export function questionWitnesses(day:DayContext,question:string):QuestionWitness[] {
  const rows=day.pages.flatMap(page=>page.evidence),byId=new Map(rows.map(row=>[row.id,row]));
  const options=sourceQuoteOptions(JSON.stringify({pages:day.pages}),question);
  const candidates=[...options].map(([text,sourceIds])=>({text,sourceIds,features:features(text)}));
  const frequency=new Map<string,number>();
  for(const candidate of candidates) for(const feature of candidate.features) frequency.set(feature,(frequency.get(feature)??0)+candidate.sourceIds.length);
  const result:QuestionWitness[]=[];
  const add=(text:string,sourceIds:string[],part:number)=>{
    if(result.some(row=>row.text===text)||!sourceIds.length||result.length>=8) return;
    result.push({text,sourceIds,questionPart:part});
  };
  const literals=[...question.matchAll(/([0-9]{1,2})\s*[:：]\s*([0-9]{2})|([0-9]{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*[点时]/gu)].map(match=>{
    let hour=clockHours(match[1]??match[3]);if(/下午|晚上/.test(question)&&hour<12)hour+=12;
    return `${String(hour).padStart(2,'0')}:${match[2]??'00'}`;
  });
  // A literal clock names actual recording metadata, never a numbered sentence.
  for(const clock of literals) for(const row of rows.filter(row=>row.localTime?.slice(0,5)===clock).slice(0,2)) {
    const quote=[...sourceQuoteOptions(JSON.stringify({pages:[{evidence:[row]}]}),question)][0];
    if(quote) add(`本地记录时间 ${row.localTime}；原文：${quote[0]}`,[row.id],0);
  }
  const parts=question.split(/[？?。；;、，,]|\b(?:and|then|finally)\b|并(?:且)?(?:明确)?(?:回答)?/iu).map(text=>text.trim()).filter(text=>text.length>1);
  for(const [part,text]of parts.entries()) {
    const query=features(text);
    for(const feature of query) if(feature.length===1&&'今天我你他她它了嘛吗什么何几哪多少请据这些所有全部的是在于个条项次'.includes(feature)) query.delete(feature);
    if(literals.length) for(const feature of query) if(/^[0-9零〇一二两三四五六七八九十]+$/u.test(feature)) query.delete(feature);
    const ranked=candidates.map(candidate=>{
      let score=0,rare=0;
      for(const feature of candidate.features) if(query.has(feature)) {
        const df=frequency.get(feature)??1,weight=feature.length*feature.length/df;
        score+=weight;if(df<=Math.max(2,candidates.length*0.08) && (!/^[0-9零〇一二两三四五六七八九十百千万]+$/u.test(feature)||/第[0-9零〇一二两三四五六七八九十]+[条次项页]/u.test(question)))rare+=weight;
      }
      return {...candidate,score:score/Math.sqrt(candidate.sourceIds.length),rare};
    }).filter(candidate=>candidate.rare>0&&candidate.score>0).sort((a,b)=>b.score-a.score);
    const selected=ranked[0];if(!selected)continue;
    const ordered=[...selected.sourceIds].sort((a,b)=>(byId.get(a)?.at??'').localeCompare(byId.get(b)?.at??''));
    add(selected.text,ordered.length>2?[ordered[0],ordered.at(-1)!]:ordered,part);
  }
  return result;
}
