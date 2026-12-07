import {sourceQuoteOptions} from './day-assistant-model.ts';
import type {DayAnswerParagraph,DayContext,DayEvidence} from '../../contracts/day-assistant.ts';

const chinese='零〇一二两三四五六七八九十百千万';
const numeral=new RegExp(`[+-]?[0-9]+(?:\\.[0-9]+)?|[${chinese}]+`,'gu');
const ordinal=new RegExp(`第([0-9]+|[${chinese}]+)(?:次|条|个|项|页)`,'gu');
const clocks=/\b\d{1,2}:\d{2}(?::\d{2})?\b/gu;
const dates=/\b\d{4}-\d{2}-\d{2}\b/gu;
function numeric(value:string):string {
  if (/^[+\-0-9]/.test(value)) return String(Number(value));
  const digits:Record<string,number>={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  let total=0,section=0,current=0;
  for(const char of value) {
    if(char in digits) current=digits[char];
    else if(char==='万') {total+=(section+current)*10000;section=0;current=0;}
    else {const unit=char==='十'?10:char==='百'?100:1000;section+=(current||1)*unit;current=0;}
  }
  return String(total+section+current);
}
function withoutClocksAndDates(text:string) {return text.replace(/E[0-9a-f]{16}/gu,'').replace(dates,'').replace(clocks,'');}
function scalarValues(text:string) {
  const value=withoutClocksAndDates(text).replace(ordinal,'').replace(/^\s*(?:[0-9]+|[零〇一二两三四五六七八九十]+)[、.)）](?![0-9])\s*/u,'');
  return [...value.matchAll(numeral)].filter(match=>{
    if(/^[+\-0-9]/.test(match[0])) return true;
    const before=value[match.index-1]??'',after=value.slice(match.index+match[0].length);
    if(match[0]==='一' && (/[同唯统每]/u.test(before) || (before==='进' && after.startsWith('步')))) return false;
    return /^(?:[个条项次张盒人天时点分秒页份组米元种处段步月年日件行轮台批只枚级倍%％]|[+\-×÷=<>，。；、\s]|$)/u.test(after);
  }).map(m=>numeric(m[0]));
}
const quantity=new RegExp(`([+\\-]?[0-9]+(?:\\.[0-9]+)?|[${chinese}]+)\\s*(分钟|小时|秒钟|秒|盒|条|项|次|张|份|个|人|天|页|组|米|元|种|处|步|月|年|日|件|行|轮|台|批|只|枚|级|倍|%|％)`,'gu');
const normalizedUnit=(value:string)=>value==='秒钟'?'秒':value==='％'?'%':value;
function quantities(text:string) {return [...withoutClocksAndDates(text).replace(ordinal,'').replace(/进一步/gu,'').matchAll(quantity)].map(match=>({value:numeric(match[1]),unit:normalizedUnit(match[2])}));}
function normalizedClock(value:string) {const [hour,minute,second='00']=value.split(':');return `${hour.padStart(2,'0')}:${minute}:${second}`;}

/** A narrow guard for the known small local model, never a universal fact checker.
 * Ordinary advice without day citations is unrestricted. Unsupported factual
 * numbers trigger a source-excerpt answer rather than silently deleting claims.
 */
export function unsupportedDayNumbers(paragraphs:DayAnswerParagraph[], evidence:ReadonlyMap<string,DayEvidence>, day:DayContext):boolean {
  return paragraphs.some(paragraph=>{
    if(!paragraph.sourceIds.length) return false;
    const rows=paragraph.sourceIds.map(id=>evidence.get(id)).filter((row):row is DayEvidence=>!!row);
    const text=paragraph.text;
    const numbers=new Set(rows.flatMap(row=>scalarValues(row.text)));
    const sourceQuantities=rows.flatMap(row=>quantities(row.text));
    const supportedQuantities=new Set(sourceQuantities.map(({value,unit})=>`${value}:${unit}`));
    for(const row of rows) {
      if(typeof row.seconds==='number') {
        numbers.add(String(row.seconds));numbers.add(String(row.seconds/60));numbers.add(String(row.seconds/3600));
        for(const [value,unit]of [[row.seconds,'秒'],[row.seconds/60,'分钟'],[row.seconds/3600,'小时']]) supportedQuantities.add(`${value}:${unit}`);
      }
      for(const match of row.text.matchAll(/([0-9]+)\s*秒/gu)) {numbers.add(String(Number(match[1])/60));numbers.add(String(Number(match[1])/3600));}
    }
    const eventTimes=[...new Set(rows.flatMap(row=>[...row.text.matchAll(clocks)].map(match=>normalizedClock(match[0]))))];
    if(eventTimes.length===2 && /差|推迟|延后|间隔|时长|提前|持续/u.test(text)) {
      const minutes=(clock:string)=>{const [h,m,s]=clock.split(':').map(Number);return h*60+m+s/60;};
      const difference=Math.abs(minutes(eventTimes[1])-minutes(eventTimes[0]));
      for(const [value,unit]of [[difference,'分钟'],[difference/60,'小时'],[difference*60,'秒']]) {numbers.add(String(value));supportedQuantities.add(`${value}:${unit}`);}
    }
    let numericalText=text;
    numericalText=numericalText.replace(/([+\-]?[0-9]+(?:\.[0-9]+)?)\s*([+\-−×*÷/])\s*([+\-]?[0-9]+(?:\.[0-9]+)?)\s*=\s*([+\-]?[0-9]+(?:\.[0-9]+)?)/gu,(formula,a,operator,b,result)=>{
      if(!numbers.has(numeric(a))||!numbers.has(numeric(b))) return formula;
      const x=Number(a),y=Number(b),actual=operator==='+'?x+y:operator==='-'||operator==='−'?x-y:operator==='×'||operator==='*'?x*y:x/y;
      if(!Number.isFinite(actual)||Math.abs(actual-Number(result))>1e-9*Math.max(1,Math.abs(actual))) return formula;
      numbers.add(numeric(result));
      const firstUnits=sourceQuantities.filter(q=>q.value===numeric(a)).map(q=>q.unit);
      const secondUnits=new Set(sourceQuantities.filter(q=>q.value===numeric(b)).map(q=>q.unit));
      for(const unit of firstUnits) if(secondUnits.has(unit)) supportedQuantities.add(`${numeric(result)}:${unit}`);
      return '';
    });
    if(scalarValues(numericalText).some(value=>!numbers.has(value))) return true;
    if(quantities(text).some(({value,unit})=>!supportedQuantities.has(`${value}:${unit}`))) return true;
    const wholeDay=new RegExp(`(?:当天|当日|全天|全日|全部|所有|总计|总共|合计)[^。；]{0,30}?([0-9]+|[${chinese}]+)\\s*条[^。；]{0,12}?(?:记录|数据|证据)`,'gu');
    const timed=[...evidence.values()].filter(row=>row.at&&(!row.part||row.part===1)).length;
    for(const match of text.matchAll(wholeDay)) {
      const expected=/证据/.test(match[0])&&!/带时间|来源/.test(match[0])?day.totals.evidenceCount:timed;
      if(Number(numeric(match[1]))!==expected) return true;
    }
    const ordinals=new Set(rows.flatMap(row=>[...row.text.matchAll(ordinal)].map(m=>numeric(m[1]))));
    if([...text.matchAll(ordinal)].some(m=>!ordinals.has(numeric(m[1])))) return true;
    const allowedDates=new Set([day.date,day.today,...rows.flatMap(row=>[...(row.at?[row.at.slice(0,10)]:[]),...row.text.matchAll(dates)].map(value=>typeof value==='string'?value:value[0]))]);
    if([...text.matchAll(dates)].some(m=>!allowedDates.has(m[0]))) return true;
    const allowedClocks=new Set(rows.flatMap(row=>[row.localTime,row.localEnd,...[...row.text.matchAll(clocks)].map(m=>m[0])]).filter((value):value is string=>!!value).map(normalizedClock));
    // An explicitly quoted UTC instant is legitimate; it must not be relabelled local.
    let clockText=text;
    for(const row of rows) for(const instant of [row.at,row.to]) if(instant&&clockText.includes(instant)) {
      const mislabeled=new RegExp(instant.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'[）)\\s]*(?:的)?(?:本地|当地)');
      if(mislabeled.test(clockText)&&row.localTime&&normalizedClock(instant.slice(11,19))!==normalizedClock(row.localTime)) return true;
      clockText=clockText.replaceAll(instant,'');
    }
    const observedClocks=new Set(rows.flatMap(row=>[row.localTime,row.localEnd]).filter((value):value is string=>!!value).map(normalizedClock));
    const textualClocks=new Set(rows.flatMap(row=>[...row.text.matchAll(clocks)].map(m=>normalizedClock(m[0]))));
    return [...clockText.matchAll(clocks)].some(match=>{
      const clause=clockText.slice(0,match.index).split(/[，。；,;\n]/u).at(-1)??'';
      const following=clockText.slice(match.index+match[0].length,match.index+match[0].length+45);
      const anchored=/(?:记录|采集|观测|观察|截图|生成)(?:的)?(?:本地)?(?:时间|时刻|于)|(?:本地)?记录时间/u.test(clause) || /^\s*(?:的)?(?:记录|笔记|采样|采集|观测|截图)(?:中|显示|表明|记载|写道|提到|指出|[，,：:]|$)/u.test(following);
      const action=/截止|到期|计划|安排|提交|开始|结束|会议|预约|修改|调整|变更|完成|执行|发生/u.test(clause) || /^[^。；]{0,30}(?:提交|开始|结束|会议|预约|修改|调整|变更|完成|执行|发生)/u.test(following);
      const allowed=anchored?observedClocks:action?textualClocks:allowedClocks;
      return !allowed.has(normalizedClock(match[0]));
    });
  });
}

export function sourceStatementCovered(quote:string,sourceIds:string[],other:DayAnswerParagraph):boolean {
    if(!sourceIds.every(id=>other.sourceIds.includes(id))) return false;
    const values=new Set(scalarValues(other.text));
    if(scalarValues(quote).some(value=>!values.has(value))) return false;
    const otherClocks=new Set([...other.text.matchAll(clocks)].map(match=>normalizedClock(match[0])));
    if([...quote.matchAll(clocks)].some(match=>!otherClocks.has(normalizedClock(match[0])))) return false;
    const words=new Set(other.text.toLowerCase().match(/[a-z]+/g)??[]);
    if((quote.toLowerCase().match(/[a-z]+/g)??[]).some(word=>!words.has(word))) return false;
    const plain=(text:string)=>text.replace(/[\p{P}\p{Z}\s]/gu,'');
    const content=plain(quote.split('：').at(-1)??quote),target=plain(other.text);
    if(target.includes(content)) return true;
    if(content.length<4) return false;
    const grams=new Set(Array.from({length:content.length-1},(_,index)=>content.slice(index,index+2)));
    return [...grams].filter(gram=>target.includes(gram)).length/grams.size>=0.65;
}

/** Keep verified natural paragraphs; replace only unsupported claims with their
 * actual source statements or authoritative local counts/timestamps. */
export function repairUnsupportedDayNumbers(paragraphs:DayAnswerParagraph[], evidence:ReadonlyMap<string,DayEvidence>, day:DayContext, question:string):DayAnswerParagraph[] {
  const result:DayAnswerParagraph[]=[];
  const verifiedOriginal=paragraphs.filter(paragraph=>!unsupportedDayNumbers([paragraph],evidence,day));
  const replace=(paragraph:DayAnswerParagraph)=>{
    const rows=paragraph.sourceIds.map(id=>evidence.get(id)).filter((row):row is DayEvidence=>!!row);
    const globalCount=/(?:记录|数据|证据)/u.test(paragraph.text) && /(?:共|总|全天|全日|当日|当天|全部|所有)/u.test(paragraph.text) && /(?:条|次)/u.test(paragraph.text);
    if(globalCount) {
      const timed=[...evidence.values()].filter(row=>row.at&&(!row.part||row.part===1)).length;
      const allEvidence=/证据/u.test(paragraph.text)&&!/带时间|来源/u.test(paragraph.text);
      result.push({text:allEvidence?`当天资料共包含 ${day.totals.evidenceCount} 条证据条目。`:`当天共有 ${timed} 条带时间的来源记录。`,sourceIds:[day.coverage.evidenceId]});return;
    }
    const query=(question+'\n'+paragraph.text).slice(0,8000);
    const options=sourceQuoteOptions(JSON.stringify({pages:[{evidence:[...evidence.values()]}]}),query);
    const selected=[...options][0];
    if(!selected) {result.push({text:'这部分数值仍需核对原始记录。',sourceIds:[]});return;}
    const [quote,sourceIds]=selected;
    if([...verifiedOriginal,...result].some(previous=>sourceStatementCovered(quote,sourceIds,previous))) return;
    const observationClock=/(?:记录|采集|观测|观察|截图|生成)(?:的)?(?:本地)?(?:时间|时刻|于)|(?:本地)?记录时间/u.test(paragraph.text);
    const times=[...new Set(sourceIds.map(id=>evidence.get(id)?.localTime).filter((value):value is string=>!!value))];
    result.push({text:observationClock&&times.length?`来源记录的本地时间为 ${times.join('、')}；原文：${quote}`:quote,sourceIds});
  };
  for(const paragraph of paragraphs) {
    if(!unsupportedDayNumbers([paragraph],evidence,day)) {result.push(paragraph);continue;}
    const clauses=paragraph.text.match(/[^，。；,;]+[，。；,;]?/gu) ?? [paragraph.text];
    if(clauses.length<2 || clauses.length>24) {replace(paragraph);continue;}
    let verified='';
    const flush=()=>{if(verified.trim()) result.push({text:verified.trim(),sourceIds:paragraph.sourceIds});verified='';};
    for(let index=0;index<clauses.length;index++) {
      const text=clauses[index];
      const clause={text:text.trim(),sourceIds:paragraph.sourceIds};
      if(/\d{1,2}:\d{2}(?::\d{2})?[，,]\s*$/u.test(text) && index+1<clauses.length && unsupportedDayNumbers([{...clause,text:text+clauses[index+1]}],evidence,day)) {
        const candidates=paragraph.sourceIds.map(id=>evidence.get(id)).filter((row):row is DayEvidence=>!!row);
        const options=sourceQuoteOptions(JSON.stringify({pages:[{evidence:candidates}]}),clauses[index+1]+'\n'+question);
        const best=[...options][0];
        const times=best?[...new Set(best[1].map(id=>evidence.get(id)?.localTime).filter((value):value is string=>!!value))]:[];
        if(times.length) verified+=`${times.join('、')}的记录显示，`;
        continue;
      }
      if(unsupportedDayNumbers([clause],evidence,day)) {flush();replace(clause);} else verified+=text;
    }
    flush();
  }
  return result.filter((paragraph,index)=>result.findIndex(other=>other.text===paragraph.text)===index);
}

/** Fill a genuinely uncovered subquestion with its original, verifiable statement,
 * inserting it before the next covered question rather than duplicating answers. */
export function completeQuestionWitnesses(paragraphs:DayAnswerParagraph[], witnesses:readonly DayAnswerParagraph[]):DayAnswerParagraph[] {
  const result=[...paragraphs];
  for(let index=0;index<witnesses.length;index++) {
    const witness=witnesses[index];
    if(result.some(paragraph=>sourceStatementCovered(witness.text,witness.sourceIds,paragraph))) continue;
    const fuller={text:witness.text,sourceIds:witness.sourceIds};
    const shorter=result.findIndex(paragraph=>sourceStatementCovered(paragraph.text,paragraph.sourceIds,fuller));
    if(shorter>=0) {result[shorter]=fuller;continue;}
    let position=result.length;
    for(const next of witnesses.slice(index+1)) {const found=result.findIndex(paragraph=>sourceStatementCovered(next.text,next.sourceIds,paragraph));if(found>=0){position=found;break;}}
    result.splice(position,0,fuller);
  }
  return result;
}
