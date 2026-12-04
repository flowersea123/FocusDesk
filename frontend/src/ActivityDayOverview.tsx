import {useEffect,useState} from 'react';
import type {DayReadingGoal} from '../../contracts/day-activity';
import {DeskIcon} from './DeskIcon';
import {dayGoalTone} from './data/day-activity-colors';

const wideLayout = '(min-width: 821px)';

function timeSummary(row:DayReadingGoal,clock:Intl.DateTimeFormat) {
  const times=[...row.intervals,...row.records.flatMap(record=>{
    const at=Date.parse(record.evidence.at);
    return row.intervals.some(span=>at>=span.from && at<=span.to) ? [] : [{from:at,to:at}];
  })].sort((a,b)=>a.from-b.from);
  const shown=times.length>2 ? [times[0],times.at(-1)!] : times;
  return shown.map(span=>clock.format(span.from)+(span.to>span.from?'–'+clock.format(span.to):'')).join(' · ');
}
export default function ActivityDayOverview({goals,shown,clock,onReveal,onMore}:{
  goals:DayReadingGoal[];shown:number;clock:Intl.DateTimeFormat;onReveal:(id:string)=>void;onMore:()=>void;
}) {
  const [expanded,setExpanded] = useState(()=>window.matchMedia?.(wideLayout).matches ?? true);
  useEffect(()=>{
    const media = window.matchMedia?.(wideLayout);
    const resize = (event:MediaQueryListEvent)=>setExpanded(event.matches);
    media?.addEventListener('change',resize);
    return ()=>media?.removeEventListener('change',resize);
  },[]);
  if(goals.length<2)return null;
  const visible=goals.slice(0,shown).sort((a,b)=>Date.parse(a.records[0].evidence.at)-Date.parse(b.records[0].evidence.at));
  return <nav className="day-reading-overview" aria-label="Goals and sessions overview">
    <details open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
      <summary><span>Goals and sessions</span><small>{visible.length} / {goals.length}</small><DeskIcon name="chevron-right" size={14}/></summary>
      <ul>{visible.map(row=>{
        const text=row.records[0].evidence.description.replace(/^对话摘要\s*·\s*/u,'');
        const label=row.records.length===1 && row.goal.title===text
          ? row.goal.taskTitle || row.goal.title.split(/[，,；;。]/u)[0] : row.goal.title;
        return <li key={row.goal.id}><button type="button" className={'day-activity-goal '+dayGoalTone(row.goal.id)}
          aria-label={"Jump to"+row.goal.title} onClick={()=>onReveal(row.goal.id)}>
          <strong title={row.goal.title}>{label}</strong><span>{timeSummary(row,clock)}</span>
        </button></li>;
      })}</ul>
      {goals.length>shown && <button type="button" className="day-reading-more" onClick={onMore}>Show more {Math.min(8,goals.length-shown)} goals</button>}
    </details>
  </nav>;
}
