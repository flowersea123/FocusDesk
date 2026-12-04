import {useState} from 'react';
import type {DayReadingGoal,DayReadingRecord} from '../../contracts/day-activity';
import {dayGoalTone} from './data/day-activity-colors';
const pageSize=20;
function rawExcerpt(description:string) {
  if(!/^(?:提问|答复)摘录/u.test(description))return;
  const matches=[...description.matchAll(/(提问|答复)摘录(?:「([\s\S]*?)」|“([\s\S]*?)”|"([\s\S]*?)")/gu)];
  const items=matches.map(match=>({role:match[1],body:match[2]??match[3]??match[4],text:match[0]}));
  const last=matches.at(-1);
  const tail=last ? description.slice(last.index!+last[0].length) : '';
  if(items.length && /^[；;]?\s*结果待确认[。.]?$/u.test(tail))items.at(-1)!.text+=tail;
  return items.length ? items : undefined;
}
const normalize=(value:string)=>value.normalize('NFKC').replace(/\s+/gu,'').replace(/[。.!！?？]+$/u,'');
function basis(record:DayReadingRecord) {
  const row=record.evidence;
  if(row.basis==='ai-question')return "Question · outcome unconfirmed";
  if(row.basis==='ai-reply')return "AI response";
  if(row.basis==='observed-material')return "Material viewed";
  if(row.origin==='ai-session')return "AI conversation";
  return '';
}
function EvidenceRecord({record,clock,title}:{record:DayReadingRecord;clock:Intl.DateTimeFormat;title:string}) {
  const [copyLimit,setCopyLimit]=useState(pageSize);
  const {evidence,copies}=record;
  const description=evidence.description.replace(/^对话摘要\s*·\s*/u,'');
  const sameAsTitle=normalize(description)===normalize(title);
  const sourceBasis=basis(record);
  const excerpt=evidence.description.startsWith("对话摘要") ? undefined : rawExcerpt(description);
  return <li className="day-reading-evidence">
    {excerpt ? excerpt.map((part,index)=><details className="day-reading-original" key={index}><summary>View original {part.role === "提问" ? "question" : "reply"}</summary><p>{part.text}</p></details>) : !sameAsTitle && <p>{description}</p>}
    <div className="day-reading-source"><time dateTime={evidence.at}>{clock.format(Date.parse(evidence.at))}</time> · {evidence.source}{sourceBasis && <> · {sourceBasis}</>}</div>
    {copies.length>0 && <details><summary>Also {copies.length} matching records (latest {clock.format(Date.parse(copies.at(-1)!.at))})</summary>
      <ul>{copies.slice(0,copyLimit).map(row=><li key={row.id}><time dateTime={row.at}>{clock.format(Date.parse(row.at))}</time> · {row.source}</li>)}</ul>
      {copies.length>copyLimit && <button type="button" onClick={()=>setCopyLimit(n=>n+pageSize)}>Show more timestamps</button>}
    </details>}
  </li>;
}
export default function ActivityGoalCard({row,clock,anchorId}:{row:DayReadingGoal;clock:Intl.DateTimeFormat;anchorId?:string}) {
  const [expanded,setExpanded]=useState(false);
  const [limit,setLimit]=useState(pageSize);
  const [intervalLimit,setIntervalLimit]=useState(4);
  const [sampleLimit,setSampleLimit]=useState(pageSize);
  const {goal,records,intervals}=row;
  const materialOnly=records.length>0 && records.every(record=>record.evidence.basis==='observed-material');
  const rawHeading=records.some(record=>{
    const excerpt=rawExcerpt(record.evidence.description);
    return excerpt?.some(part=>normalize(part.body)===normalize(goal.title));
  });
  const missingHeading=!goal.title.trim() || /^(?:提问摘录|答复摘录|对话内容待归纳)/u.test(goal.title) || rawHeading;
  const heading=materialOnly ? goal.title.replace(/^查看/u,"Viewed") : missingHeading ? "with "+(records[0]?.evidence.source||"AI Assistant")+" conversation" : goal.title;
  const samples=materialOnly ? records.flatMap(record=>[record.evidence,...record.copies]).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)) : [];
  const preview=records.length>3 ? [records[0],...records.slice(-2)] : records;
  const shown=expanded ? records.slice(0,limit) : preview;
  return <article className={'day-activity-card day-activity-goal '+dayGoalTone(goal.id)} aria-label={heading} id={anchorId} tabIndex={-1}>
    <header className="day-activity-card-head"><h3>{heading}</h3></header>
    {goal.taskTitle && goal.taskTitle!==goal.title && <div className="day-activity-meta">Linked task · {goal.taskTitle}</div>}
    {materialOnly && <div className="day-material-sightings">
      {records.filter(record=>record.evidence.description!==goal.title).map(record=><p key={record.evidence.id}>{record.evidence.description.replace(/^查看/u,"Viewed")}</p>)}
      <p>Recorded at {samples.length} 次查看；页码、章节和专注时长未知。</p>
      <ul aria-label="Material views">{samples.slice(0,sampleLimit).map(sample=><li key={sample.id}>
        <time dateTime={sample.at}>{clock.format(Date.parse(sample.at))}</time><small>{sample.source}</small>
      </li>)}</ul>
      {samples.length>sampleLimit && <button type="button" className="day-reading-more" onClick={()=>setSampleLimit(n=>n+pageSize)}>Show more {Math.min(pageSize,samples.length-sampleLimit)} view times</button>}
    </div>}
    {!materialOnly && intervals.length>0 && <div className="day-reading-intervals" aria-label="Recorded sessions">
      <ul>{(intervals.length>intervalLimit ? [intervals[0],...intervals.slice(-(intervalLimit-1))] : intervals).map(span=><li key={span.from}><time>{clock.format(span.from)}–{clock.format(span.to)}</time></li>)}</ul>
      <small>首末记录，不代表全程专注</small>
      {intervals.length>intervalLimit && <button type="button" className="day-reading-more" onClick={()=>setIntervalLimit(n=>n+pageSize)}>Show more {Math.min(pageSize,intervals.length-intervalLimit)} sessions</button>}
    </div>}
    {!materialOnly && <ol className="day-reading-records">{shown.map(record=><EvidenceRecord key={record.evidence.id} record={record} clock={clock} title={goal.title}/>)}</ol>}
    {!materialOnly && records.length>3 && <button type="button" className="day-reading-more" onClick={()=>setExpanded(value=>!value)}>
      {expanded ? "Show less evidence" : "View all "+records.length+" distinct sources"}</button>}
    {!materialOnly && expanded && records.length>limit && <button type="button" className="day-reading-more" onClick={()=>setLimit(n=>n+pageSize)}>Show more {Math.min(pageSize,records.length-limit)} sources</button>}
  </article>;
}
