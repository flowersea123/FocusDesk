import type { DayAnswer, DayAnswerParagraph, DayChatMessage, DayContext, DayEvidence, DayEvidencePage, DaySource } from '../../contracts/day-assistant.ts';
import { DayModelError, type DayModel, type DayModelInput } from './day-assistant-model.ts';

import {repairUnsupportedDayNumbers,completeQuestionWitnesses} from './day-answer-grounding.ts';

import {questionWitnesses} from './day-evidence-index.ts';

type Note = {text:string;questionPart?:number; sources:{id:string;kind?:DayEvidence['kind'];localTime?:string}[]};
const oversized = () => new DayModelError(413,'问题、聊天记录或单条资料的附加信息超过这个模型的容量，请缩短问题或重新打开对话。');
function checked(paragraphs: DayAnswerParagraph[], visible: ReadonlySet<string>) {
  if (!Array.isArray(paragraphs) || !paragraphs.length || paragraphs.some(p => !p?.text?.trim() || !Array.isArray(p.sourceIds) || p.sourceIds.some(id => !visible.has(id))))
    throw new DayModelError(502,'模型返回的依据无法在这份资料中核对，请重试。');
  return paragraphs;
}

/** Read every original row, splitting oversized text without changing its citation ID. */
export async function answerDay(day: DayContext, question: string, history: DayChatMessage[], model: DayModel, signal: AbortSignal, budget = 260_000): Promise<DayAnswer> {
  const evidence = new Map(day.pages.flatMap(page => page.evidence.map(row => [row.id,row] as const)));
  const ids = new Set(evidence.keys());
  const coverage = evidence.get(day.coverage.evidenceId);
  const {pages:_,topics:__,...header} = day;
  const note = (p: DayAnswerParagraph):Note => ({text:p.text,sources:p.sourceIds.map(id => {const row=evidence.get(id);return {id,kind:row?.kind,localTime:row?.localTime};})});
  const input = (context: unknown, phase?:DayModelInput['phase']):DayModelInput => ({context:JSON.stringify(context),question,history,signal,phase});
  const size = (value:DayModelInput) => {
    try {return model.requestSize?.(value) ?? Buffer.byteLength(value.context);}
    catch(error) {if (error instanceof DayModelError && error.status===413) return Infinity;throw error;}
  };
  if (size(input(day))>Math.min(budget,model.requestBudget ?? budget)) await model.prepareCapacity?.(signal);
  let capacity = Math.min(budget,model.requestBudget ?? budget);
  const witnesses=model.groundedFallback?questionWitnesses(day,question):[];
  const witnessNotes=witnesses.map(witness=>({...note(witness),questionPart:witness.questionPart}));
  const fits = (context:unknown, phase?:DayModelInput['phase']) => size(input(context,phase)) <= capacity;
  const chapter = (batch:DayEvidencePage[]) => ({...header,readScope:'chronological-section',dayCoverage:coverage,pages:batch});
  const merged = (rows:Note[], final:boolean) => ({...header,readScope:final ? 'all-sections-reviewed' : 'section-notes',dayCoverage:coverage,notesAreSelectedExcerpts:true,notes:compactNotes([...witnessNotes,...rows]),pages:[]});
  const sourcesFor = (rows:Note[]) => new Set([...(coverage ? [coverage.id] : []),...witnesses.flatMap(witness=>witness.sourceIds),...rows.flatMap(n=>n.sources.map(s=>s.id))]);
  async function ask(context:unknown, visible:ReadonlySet<string>, phase?:DayModelInput['phase']) {
    if (signal.aborted) throw new DayModelError(499,'本次回答已取消。');
    const value=input(context,phase);
    if (size(value)>capacity) throw oversized();
    return checked((await model(value)).paragraphs,visible);
  }
  // Text pieces are contiguous, lossless, and independently carry the original ID.
  function splitText<T extends {text:string}>(value:T, fitsValue:(v:T)=>boolean):T[] {
    if (fitsValue(value)) return [value];
    const characters=Array.from(value.text), pieces:T[]=[];
    let offset=0;
    if (!characters.length) throw oversized();
    while (offset<characters.length) {
      let low=1,high=characters.length-offset,best=0;
      while (low<=high) {
        const mid=Math.floor((low+high)/2);
        if (fitsValue({...value,text:characters.slice(offset,offset+mid).join('')})) {best=mid;low=mid+1;} else high=mid-1;
      }
      if (!best) throw oversized();
      const candidate=characters.slice(offset,offset+best).join('');
      const line=candidate.lastIndexOf('\n');
      if (line>=candidate.length/2) best=Array.from(candidate.slice(0,line+1)).length;
      else {
        const boundaries=[...candidate.matchAll(/[。！？；.!?;\s]/gu)];
        const boundary=boundaries.at(-1);
        if (boundary && boundary.index>=candidate.length/2) best=Array.from(candidate.slice(0,boundary.index+boundary[0].length)).length;
      }
      pieces.push({...value,text:characters.slice(offset,offset+best).join('')});
      offset+=best;
    }
    return pieces;
  }
  function chapters(pages:DayEvidencePage[]=day.pages):DayEvidencePage[][] {
    const result:DayEvidencePage[][]=[];
    let batch:DayEvidencePage[]=[];
    for (const page of pages) {
      for (const row of page.evidence) {
        const single=(value:DayEvidence)=>[{...page,evidence:[value]}];
        const pieces=splitText(row,value=>fits(chapter(single(value)),'chapter'));
        for (const piece of pieces) {
          const candidate=batch.map(p=>({...p,evidence:[...p.evidence]}));
          const last=candidate.at(-1);
          if (last?.number===page.number) last.evidence.push(piece); else candidate.push({...page,evidence:[piece]});
          if (fits(chapter(candidate),'chapter')) batch=candidate;
          else {if (batch.length) result.push(batch);batch=single(piece);}
        }
      }
    }
    if (batch.length) result.push(batch);
    return result;
  }
  function noteGroups(rows:Note[]):Note[][] {
    const result:Note[][]=[];let batch:Note[]=[];
    for (const row of rows) for (const piece of splitText(row,value=>fits(merged([value],false),'combine'))) {
      if (batch.length && !fits(merged([...batch,piece],false),'combine')) {result.push(batch);batch=[];}
      batch.push(piece);
    }
    if (batch.length) result.push(batch);
    return result;
  }
  function shrink(error:unknown, failedSize:number):boolean {
    if (!(error instanceof DayModelError) || !error.contextLimit || capacity<=8_000) return false;
    const next=Math.max(8_000,Math.floor(Math.min(capacity/2,failedSize*0.75)));
    if (next>=failedSize) return false;
    capacity=next;return true;
  }
  async function readBatch(batch:DayEvidencePage[]):Promise<Note[]> {
    const context=chapter(batch);
    if (!fits(context,'chapter')) {
      const notes:Note[]=[];
      for (const smaller of chapters(batch)) notes.push(...await readBatch(smaller));
      return notes;
    }
    const visible=new Set(batch.flatMap(page=>page.evidence.map(row=>row.id)));
    if (coverage) visible.add(coverage.id);
    try {return (await ask(context,visible,'chapter')).filter(p=>p.sourceIds.length).map(note);}
    catch(error) {
      if (!shrink(error,size(input(context,'chapter')))) throw error;
      const notes:Note[]=[];
      for (const smaller of chapters(batch)) notes.push(...await readBatch(smaller));
      return notes;
    }
  }
  async function reduce(rows:Note[]):Promise<Note[]> {
    const context=merged(rows,false);
    if (!fits(context,'combine')) {
      const notes:Note[]=[];
      for (const group of noteGroups(rows)) notes.push(...await reduce(group));
      return notes;
    }
    try {return (await ask(context,sourcesFor(rows),'combine')).filter(p=>p.sourceIds.length).map(note);}
    catch(error) {
      if (!shrink(error,size(input(context,'combine')))) throw error;
      const notes:Note[]=[];
      for (const group of noteGroups(rows)) notes.push(...await reduce(group));
      return notes;
    }
  }
  function compactNotes(rows:Note[]):Note[] {
    if(!model.groundedFallback) return rows;
    const groups=new Map<string,Note>();
    for(const row of rows) for(const source of row.sources) {
      const original=evidence.get(source.id);
      const key=JSON.stringify([row.text,original?.kind,original?.source,original?.taskId,original?.turnId,original?.timeBasis]);
      const group=groups.get(key)??{...row,sources:[]};
      if(!group.sources.some(value=>value.id===source.id)) group.sources.push(source);
      groups.set(key,group);
    }
    const keepTimes=/(?:何时|什么时候|几点|时刻|时间|每次|先后|时序|之前|之后|上午|下午|晚上|早上|(?:[0-9]{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*[点时]|[0-9]{1,2}\s*[:：]\s*[0-9]{2}|when|time|timestamp|before|after)/i.test(question);
    return [...groups.values()].map(group=>{
      group.sources.sort((a,b)=>(evidence.get(a.id)?.at??'').localeCompare(evidence.get(b.id)?.at??''));
      return !keepTimes&&group.sources.length>2?{...group,sources:[group.sources[0],group.sources.at(-1)!]}:group;
    });
  }
  let paragraphs:DayAnswerParagraph[]|undefined;
  if (fits(day)) {
    try {paragraphs=await ask(day,ids);}
    catch(error) {if (!shrink(error,size(input(day)))) throw error;}
  }
  if (!paragraphs) {
    let notes:Note[]=[];
    // Prepare each remaining original batch using the current capacity. A
    // capacity failure only rereads that failed batch, never successful batches.
    for (const batch of chapters()) notes.push(...await readBatch(batch));
    notes=compactNotes(notes);
    for (let pass=0; !paragraphs; pass++) {
      if (pass>=8) throw new DayModelError(502,'模型未能压缩整日资料，请重新提问。');
      if (fits(merged(notes,true),'answer')) {
        try {
          const candidate=await ask(merged(notes,true),sourcesFor(notes),'answer');
          paragraphs=model.groundedFallback?completeQuestionWitnesses(repairUnsupportedDayNumbers(candidate,evidence,day,question),witnesses):candidate;break;
        }
        catch(error) {if (!shrink(error,size(input(merged(notes,true),'answer')))) throw error;}
      }
      const smaller:Note[]=[];
      for (const group of noteGroups(notes)) smaller.push(...await reduce(group));
      if (Buffer.byteLength(JSON.stringify(smaller))>=Buffer.byteLength(JSON.stringify(notes))) throw new DayModelError(502,'模型未能压缩整日资料，请重新提问。');
      notes=compactNotes(smaller);
    }
  }
  const sources:DaySource[]=[...new Set(paragraphs.flatMap(p=>p.sourceIds))].map(id=>{
    const {kind,source,text,at,to,localTime,localEnd}=evidence.get(id)!;
    return {id,kind,source,text,at,to,localTime,localEnd};
  });
  return {date:day.date,paragraphs,sources};
}
