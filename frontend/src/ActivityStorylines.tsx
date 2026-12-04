import {useId,useMemo,useState,type ReactNode} from 'react';
import type {ActivityStorylines as Storylines,FocusReview,ReviewSegment} from '../../contracts/focus-review';
import {dayActivityReading,dayActivityWindowClues,type DayWindowClueGroup} from '../../contracts/day-activity';
import {calendarDay} from '../../contracts/calendar';
import ActivityGoalCard from './ActivityGoalCard';
import ActivityDayOverview from './ActivityDayOverview';
import './activity-story-blocks.css';
const emptyTimers:ReviewSegment[]=[];
const pageSize=8;
function duration(seconds:number) {
  const whole=Math.round(seconds);
  return whole>=60 ? Math.floor(whole/60)+" min"+(whole%60 ? ' '+whole%60+" sec" : '') : whole+" sec";
}
function WindowClues({groups,clock}:{groups:DayWindowClueGroup[];clock:Intl.DateTimeFormat}) {
  const [limit,setLimit]=useState(3);
  if(!groups.length)return null;
  return <section className="day-window-clues" aria-label="Other window clues">
    <header><h3>Other window clues</h3><small>仅有题名，不代表阅读或工作成果</small></header>
    <ol>{groups.slice(0,limit).map(group=><li key={group.from}><details>
      <summary><time>{clock.format(group.from)}</time><span>{group.items.slice(0,2).map(item=>item.source+' · '+item.title).join('；')}
        {group.items.length>2 && <small> and others {group.items.length} titles</small>}</span></summary>
      <ul>{group.items.map(item=><li key={item.source+'\0'+item.title}>
        <strong>{item.title}</strong><span>{item.source} · Observed at</span>
        <div>{item.times.map(at=><time key={at} dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>)}</div>
      </li>)}</ul>
    </details></li>)}</ol>
    {groups.length>limit && <button type="button" className="day-reading-more" onClick={()=>setLimit(n=>n+3)}>Show more {groups.length-limit} window groups</button>}
  </section>;
}
export default function ActivityStorylines({storylines,timezone,date,sessions=emptyTimers,captureGaps,now=Date.now(),views}:{
  storylines:Storylines;timezone:string;date?:string;sessions?:ReviewSegment[];captureGaps?:FocusReview['captureGaps'];now?:number;
  views?:ReactNode;
}) {
  const viewId=useId();
  const anchorId=(id:string)=>viewId+'-goal-'+id;
  const [scope,setScope]=useState<'day'|'hour'>('day');
  const [limit,setLimit]=useState(pageSize);
  const today=date===calendarDay(now,timezone);
  const hourly=scope==='hour' && today;
  const reading=useMemo(()=>dayActivityReading(storylines,sessions,captureGaps,hourly ? {from:now-3_600_000,to:now} : undefined),
    [storylines,sessions,captureGaps,hourly,now]);
  const clues=useMemo(()=>dayActivityWindowClues(storylines,hourly ? {from:now-3_600_000,to:now} : undefined),[storylines,hourly,now]);
  const clock=useMemo(()=>new Intl.DateTimeFormat('en-US',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),[timezone]);
  const entries=[...reading.goals.map(row=>({id:'goal:'+row.goal.id,latest:row.latest,goal:row,timer:undefined as ReviewSegment|undefined})),
    ...reading.timers.map(timer=>({id:'timer:'+timer.taskId+timer.from,latest:Date.parse(timer.to),goal:undefined,timer}))]
    .sort((a,b)=>b.latest-a.latest || a.id.localeCompare(b.id));
  function revealGoal(id:string) {
    const index=entries.findIndex(entry=>entry.goal?.goal.id===id);
    const target=document.getElementById(anchorId(id));
    if(target){target.focus();return;}
    if(index>=limit)setLimit(index+1);
    requestAnimationFrame(()=>document.getElementById(anchorId(id))?.focus());
  }
  return <section className="day-activity-blocks" aria-label="Activity by goal">
    <div className="day-reading-toolbar">{views}{today && <div className="day-reading-range" role="group" aria-label="Activity range">
      <button type="button" aria-pressed={!hourly} onClick={()=>{setScope('day');setLimit(pageSize);}}>Full day</button>
      <button type="button" aria-pressed={hourly} onClick={()=>{setScope('hour');setLimit(pageSize);}}>Past hour</button>
    </div>}</div>
    {entries.length>0 && <p className="day-reading-caption">{hourly ? '只看今天最近一小时的记录。' : '按最近记录排列。'}单次内容只标记录时刻，不推算工作时长。</p>}
    <ActivityDayOverview goals={reading.goals} shown={limit} clock={clock} onReveal={revealGoal} onMore={()=>setLimit(n=>n+pageSize)}/>
    <WindowClues key={scope} groups={clues} clock={clock}/>
    <div className="day-activity-grid">{entries.slice(0,limit).map(entry=>entry.goal
      ? <ActivityGoalCard key={scope+entry.id} row={entry.goal} clock={clock} anchorId={anchorId(entry.goal.goal.id)}/>
      : <article key={entry.id} className="day-activity-card day-activity-timer"><h3>{entry.timer!.title}</h3>
        <p>Focus time · {duration(entry.timer!.seconds)}</p><small><time dateTime={entry.timer!.from}>{clock.format(Date.parse(entry.timer!.from))}</time>–<time dateTime={entry.timer!.to}>{clock.format(Date.parse(entry.timer!.to))}</time></small></article>)}</div>
    {entries.length>limit && <button type="button" className="day-reading-more" onClick={()=>setLimit(n=>n+pageSize)}>Show more {Math.min(pageSize,entries.length-limit)} groups of {entries.length} groups</button>}
    {storylines.unknownCount>0 && <p className="activity-story-unknown">{hourly ? '部分记录缺少具体内容，未列成目标。' : storylines.unknownCount+' 条记录缺少具体内容，活动未知。'}</p>}
    {!entries.length && !clues.length && <p className="activity-empty">{hourly ? '最近一小时还没有可核对的具体内容。' : '现有记录还没有可核对的具体内容。'}只有运行时间或重复标题时，不据此推断在做什么。</p>}
  </section>;
}
