import {useId,useMemo,useState,type ReactNode} from 'react';
import {screenExcerptPreview} from '../../contracts/focus-review';
import type {ActivityStorylines as Storylines,FocusReview,ForegroundCoverage,ExcerptSubject,ActivityStorylineEvidence,ReviewSegment} from '../../contracts/focus-review';
import {dayActivityReading,dayActivityWindowClues,dayScreenExcerptReading,recentExcerptSubjects,excerptSubjectLine,type DayReadingRecord,clipForegroundCoverage,type DayWindowClueGroup} from '../../contracts/day-activity';
import {calendarDay} from '../../contracts/calendar';
import ActivityGoalCard from './ActivityGoalCard';
import ActivityDayOverview from './ActivityDayOverview';
import './activity-story-blocks.css';
const emptyTimers:ReviewSegment[]=[];
const pageSize=8;
function duration(seconds:number) {
  const whole=Math.round(seconds);
  return whole>=60 ? Math.floor(whole/60)+' 分'+(whole%60 ? ' '+whole%60+' 秒' : '') : whole+' 秒';
}
function ScreenExcerpts({rows,clock,initiallyOpen}:{rows:DayReadingRecord[];clock:Intl.DateTimeFormat;initiallyOpen:boolean}) {
  const [limit,setLimit]=useState(pageSize);
  if(!rows.length)return null;
  function excerpt({evidence:row,copies}:DayReadingRecord) {
    return <li key={row.id} data-evidence-id={row.id}>
      <small><time dateTime={row.at}>{clock.format(Date.parse(row.at))}</time>
        {!!copies.length&&<>、<time dateTime={copies.at(-1)!.at}>{clock.format(Date.parse(copies.at(-1)!.at))}</time> · 共 {copies.length+1} 次记录</>} · {row.source}</small>
      <strong>{row.excerptLabel&&row.excerptLabel!=='画面摘录'?row.excerptLabel:screenExcerptPreview(row.excerptLines!)}</strong>
      <details open={initiallyOpen}><summary>查看逐字原文{copies.length?'与各次记录':''}</summary>
        {row.excerptLines?.map((line,index)=><p key={index}>{line}</p>)}
        {copies.map((copy,i)=>{const seen=new Set([row,...copies.slice(0,i)].flatMap(item=>item.excerptLines??[]));
          const novel=copy.excerptLines?.filter(line=>!seen.has(line));return novel?.length?<div key={copy.id} data-evidence-id={copy.id}>
            <small><time dateTime={copy.at}>{clock.format(Date.parse(copy.at))}</time> · 新增原句</small>{novel.map((line,index)=><p key={index}>{line}</p>)}
          </div>:null;})}
        {!!copies.length&&<details><summary>各次原始记录</summary><ul>{[row,...copies].map(copy=><li key={copy.id} data-evidence-id={copy.id}>
          <time dateTime={copy.at}>{clock.format(Date.parse(copy.at))}</time> · {copy.source}
          {copy.excerptLines?.map((line,index)=><p key={index}>{line}</p>)}
        </li>)}</ul></details>}
      </details>
    </li>;
  }
  return <details className="day-screen-excerpts" aria-label="画面原文摘录">
    <summary>画面原文摘录（{rows.length}）</summary>
    <ol>{rows.slice(0,limit).map(excerpt)}</ol>
    {limit<rows.length&&<button type="button" className="day-reading-more" onClick={()=>setLimit(n=>n+pageSize)}>查看更多摘录</button>}
  </details>;
}

function RecentExcerptSubjects({subjects,evidence,clock}:{subjects:ExcerptSubject[];evidence:ReadonlyMap<string,ActivityStorylineEvidence>;clock:Intl.DateTimeFormat}) {
  if(!subjects.length)return null;
  return <section className="day-recent-subjects" aria-label="最近在看什么">
    <header><h3>最近在看什么</h3><small>最近一小时看到的材料与原文对象</small></header>
    <ol>{subjects.map(subject=>{
      const rows=subject.evidenceIds.flatMap(id=>evidence.get(id)?[evidence.get(id)!]:[]).sort((a,b)=>a.at.localeCompare(b.at));
      const terms=[...new Intl.Segmenter('zh',{granularity:'word'}).segment(subject.title)].filter(t=>t.isWordLike&&t.segment.length>=2).map(t=>t.segment.toLowerCase());
      const quotes=rows.flatMap(row=>(row.excerptLines??[]).filter(excerptSubjectLine).map(line=>({line,
        score:terms.reduce((sum,term)=>sum+(line.toLowerCase().includes(term)?term.length:0),0),complete:/[。！？.!?]$/u.test(line.trim())}))).sort((a,b)=>Number(b.complete&&b.score>0)-Number(a.complete&&a.score>0)||b.score-a.score||Number(b.complete)-Number(a.complete));
      const quote=quotes[0]?.line??'',preview=quote.length>120?quote.slice(0,119).replace(/[\uD800-\uDBFF]$/u,'')+'…':quote;
      return <li key={subject.evidenceIds.join('|')} data-evidence-ids={JSON.stringify(subject.evidenceIds)}>
        <h4>{subject.title}</h4>
        <div className="day-recent-source">{rows.slice(0,3).map(row=><span key={row.id}><time dateTime={row.at}>{clock.format(Date.parse(row.at))}</time> · {row.source}</span>)}</div>
        {!!preview&&<blockquote>{preview}</blockquote>}
        {rows.length>3&&<details><summary>其余 {rows.length-3} 个观察时点</summary><ul>{rows.slice(3).map(row=><li key={row.id}><time dateTime={row.at}>{clock.format(Date.parse(row.at))}</time> · {row.source}</li>)}</ul></details>}
      </li>;
    })}</ol>
  </section>;
}

function WindowClues({groups,clock}:{groups:DayWindowClueGroup[];clock:Intl.DateTimeFormat}) {
  const [limit,setLimit]=useState(3);
  if(!groups.length)return null;
  return <section className="day-window-clues" aria-label="其他窗口线索">
    <header><h3>其他窗口线索</h3><small>仅有题名，不代表阅读或工作成果</small></header>
    <ol>{groups.slice(0,limit).map(group=><li key={group.from}><details>
      <summary><time>{clock.format(group.from)}</time><span>{group.items.slice(0,2).map(item=>item.source+' · '+item.title).join('；')}
        {group.items.length>2 && <small> 等 {group.items.length} 个题名</small>}</span></summary>
      <ul>{group.items.map(item=><li key={item.source+'\0'+item.title}>
        <strong>{item.title}</strong><span>{item.source} · 出现时刻</span>
        <div>{item.times.map(at=><time key={at} dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>)}</div>
      </li>)}</ul>
    </details></li>)}</ol>
    {groups.length>limit && <button type="button" className="day-reading-more" onClick={()=>setLimit(n=>n+3)}>展开其余 {groups.length-limit} 组窗口线索</button>}
  </section>;
}
export default function ActivityStorylines({storylines,timezone,date,sessions=emptyTimers,captureGaps,now=Date.now(),views,foregroundCoverage,excerptSubjects}:{
  storylines:Storylines;timezone:string;date?:string;sessions?:ReviewSegment[];captureGaps?:FocusReview['captureGaps'];now?:number;
  views?:ReactNode;foregroundCoverage?:ForegroundCoverage;excerptSubjects?:ExcerptSubject[];
}) {
  const viewId=useId();
  const anchorId=(id:string)=>viewId+'-goal-'+id;
  const [scope,setScope]=useState<'day'|'hour'>('day');
  const [limit,setLimit]=useState(pageSize);
  const today=date===calendarDay(now,timezone);
  const hourly=scope==='hour' && today;
  const reading=useMemo(()=>dayActivityReading(storylines,sessions,captureGaps,hourly ? {from:now-3_600_000,to:now} : undefined),
    [storylines,sessions,captureGaps,hourly,now]);
  const coverage=useMemo(()=>clipForegroundCoverage(foregroundCoverage,hourly?{from:now-3_600_000,to:now}:undefined),[foregroundCoverage,hourly,now]);
  const clues=useMemo(()=>dayActivityWindowClues(storylines,hourly ? {from:now-3_600_000,to:now} : undefined).flatMap(group=>{
    const items=group.items.flatMap(item=>{
      const times=item.times.filter(at=>reading.goals.length||!coverage?.periods.some(period=>period.kind==='foreground'&&period.seconds>=120&&
        period.appName===item.source&&period.titles.some(title=>Date.parse(title.at)===at&&title.title===item.title)));
      return times.length?[{...item,times}]:[];
    });
    return items.length?[{...group,items}]:[];
  }),[storylines,hourly,now,coverage,reading.goals.length]);
  const excerpts=useMemo(()=>dayScreenExcerptReading(storylines,coverage,hourly?{from:now-3_600_000,to:now}:undefined),[storylines,coverage,hourly,now]);
  const evidence=useMemo(()=>new Map(storylines.goals.filter(goal=>goal.evidenceKind==='screen-text')
    .flatMap(goal=>goal.segments.flatMap(segment=>segment.evidence)).map(row=>[row.id,row])),[storylines]);
  const recent=useMemo(()=>{
    const points=[...evidence.values()].map(row=>Date.parse(row.at)).filter(Number.isFinite);
    const to=today?now:Math.max(...points);
    return Number.isFinite(to)?recentExcerptSubjects(storylines,{from:to-3_600_000,to},excerptSubjects):[];
  },[storylines,evidence,excerptSubjects,today,now]);
  const clock=useMemo(()=>new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),[timezone]);
  const observedClock=useMemo(()=>new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}),[timezone]);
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
  return <section className="day-activity-blocks" aria-label="按目标整理的活动">
    <div className="day-reading-toolbar">{views}{today && <div className="day-reading-range" role="group" aria-label="活动内容范围">
      <button type="button" aria-pressed={!hourly} onClick={()=>{setScope('day');setLimit(pageSize);}}>当天</button>
      <button type="button" aria-pressed={hourly} onClick={()=>{setScope('hour');setLimit(pageSize);}}>最近一小时</button>
    </div>}</div>
    <RecentExcerptSubjects subjects={recent} evidence={evidence} clock={observedClock}/>
    {entries.length>0 && <p className="day-reading-caption">{hourly ? '只看今天最近一小时的记录。' : '按最近记录排列。'}单次内容只标记录时刻，不推算工作时长。</p>}
    <ActivityDayOverview goals={reading.goals} shown={limit} clock={clock} coverage={coverage} excerptSubjects={hourly ? recent : excerptSubjects} excerptEvidence={evidence} visibleSince={today ? now-3_600_000 : undefined} onReveal={revealGoal} onMore={()=>setLimit(n=>n+pageSize)}/>
    <WindowClues key={scope} groups={clues} clock={clock}/>
    <div className="day-activity-grid">{entries.slice(0,limit).map(entry=>entry.goal
      ? <ActivityGoalCard key={scope+entry.id} row={entry.goal} clock={clock} anchorId={anchorId(entry.goal.goal.id)}/>
      : <article key={entry.id} className="day-activity-card day-activity-timer"><h3>{entry.timer!.title}</h3>
        <p>专注计时 · {duration(entry.timer!.seconds)}</p><small><time dateTime={entry.timer!.from}>{clock.format(Date.parse(entry.timer!.from))}</time>–<time dateTime={entry.timer!.to}>{clock.format(Date.parse(entry.timer!.to))}</time></small></article>)}</div>
    {entries.length>limit && <button type="button" className="day-reading-more" onClick={()=>setLimit(n=>n+pageSize)}>再看 {Math.min(pageSize,entries.length-limit)} 组内容（共 {entries.length} 组）</button>}
    {storylines.unknownCount>0 && <p className="activity-story-unknown">{hourly ? '部分记录缺少具体内容，未列成目标。' : storylines.unknownCount+' 条记录缺少具体内容，活动未知。'}</p>}
    <ScreenExcerpts key={'excerpts-'+scope} rows={excerpts} clock={clock} initiallyOpen={false}/>
    {!entries.length && !clues.length && !excerpts.length && !coverage?.periods.length && <p className="activity-empty">{hourly ? '最近一小时还没有可核对的具体内容。' : '现有记录还没有可核对的具体内容。'}只有运行时间或重复标题时，不据此推断在做什么。</p>}
  </section>;
}
