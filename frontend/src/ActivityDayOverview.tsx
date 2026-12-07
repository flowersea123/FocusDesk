import {useEffect,useState} from 'react';
import type {ActivityStorylineEvidence,ExcerptSubject,ForegroundCoverage,ForegroundCoveragePeriod} from '../../contracts/focus-review';
import {formatActivityDuration} from './timeline-scale';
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
export default function ActivityDayOverview({goals,shown,clock,onReveal,onMore,coverage,excerptSubjects,excerptEvidence,visibleSince}:{
  goals:DayReadingGoal[];shown:number;clock:Intl.DateTimeFormat;onReveal:(id:string)=>void;onMore:()=>void;coverage?:ForegroundCoverage;
  excerptSubjects?:ExcerptSubject[];excerptEvidence?:ReadonlyMap<string,ActivityStorylineEvidence>;visibleSince?:number;
}) {
  const [expanded,setExpanded] = useState(()=>window.matchMedia?.(wideLayout).matches ?? true);
  useEffect(()=>{
    const media = window.matchMedia?.(wideLayout);
    const resize = (event:MediaQueryListEvent)=>setExpanded(event.matches);
    media?.addEventListener('change',resize);
    return ()=>media?.removeEventListener('change',resize);
  },[]);
  const [coverageLimit,setCoverageLimit]=useState(8);
  const periods=coverage?.periods??[];
  const sustained=periods.filter(row=>row.seconds>=120),brief=periods.filter(row=>row.seconds<120);
  const subjectsAt=new Map<string,string>();
  const cutoff=visibleSince??([...(excerptEvidence?.values()??[])].reduce((end,row)=>Math.max(end,Date.parse(row.at)),0)-3_600_000);
  const pastByMaterial=new Map<string,{title:string;source:string;times:Set<string>}>();
  for(const subject of excerptSubjects??[]) {
    const points=subject.evidenceIds.map(id=>excerptEvidence?.get(id));
    if (!points.length||!points.every(point=>point!==undefined))continue;
    for(const point of points) {
      subjectsAt.set(point.id+'|'+point.at,subject.title);
      if(Date.parse(point.at)>=cutoff)continue;
      const key=JSON.stringify([subject.title,point.source]);
      let item=pastByMaterial.get(key);
      if(!item){item={title:subject.title,source:point.source,times:new Set()};pastByMaterial.set(key,item);}
      item.times.add(point.at);
    }
  }
  const earlier=[...pastByMaterial.values()].map(item=>({...item,times:[...item.times].sort()}))
    .sort((a,b)=>a.times[0].localeCompare(b.times[0]));
  if(goals.length<2&&!periods.length&&!earlier.length)return null;
  function earlierSubject({title,source,times}:typeof earlier[number]){
    const timestamp=(at:string)=><time key={at} dateTime={at}>{clock.format(Date.parse(at))}</time>;
    return <li key={JSON.stringify([title,source])}><div><strong>{title}</strong><small>{source}</small>{times.slice(0,3).map(timestamp)}</div>
      {times.length>3&&<details><summary>其余 {times.length-3} 个观察时刻</summary><div>{times.slice(3).map(timestamp)}</div></details>}</li>;
  }
  function coverageRow(row:ForegroundCoveragePeriod) {
    const label=row.kind==='foreground'?row.appName+' 位于前台':row.kind==='capture-gap'?
      row.reason==='screen-locked'?'屏幕锁定':'安全输入，暂停采样':row.reason==='conflicting-apps'?'前台来源冲突':'没有连续的前台记录';
    const titles=[...new Map(row.titles.map(title=>[title.title,title])).values()];
    const named=new Map<string,string>();
    for(const point of row.bodyEvidence) {
      const base='o:'+point.id,at=point.at;
      const title=subjectsAt.get(base+'|'+at)??subjectsAt.get(base+'@'+at+'|'+at);
      if(title&&!named.has(title))named.set(title,at);
    }
    return <li key={row.kind+row.from+row.appName}>
      <div><time dateTime={row.from}>{clock.format(Date.parse(row.from))}–{clock.format(Date.parse(row.to))}</time>
        <strong>{label}</strong><small>{formatActivityDuration(row.seconds)}</small></div>
      <p>{row.kind==='foreground'?(row.bodyEvidence.length?row.bodyEvidence.map(point=>clock.format(Date.parse(point.at))).filter((time,i,times)=>times.indexOf(time)===i).slice(0,3).join('、')+' 留有正文摘录。':titles.length?'仅有窗口题名，暂无正文摘录。':'仅有应用前台记录，暂无正文摘录。'):'期间的屏幕活动未知。'}</p>
      {[...named].map(([title,at])=><p key={title}><time dateTime={at}>{clock.format(Date.parse(at))}</time> · {title}</p>)}
      {!!titles.length&&<p>窗口题名：{titles[0].title} <time dateTime={titles[0].at}>（{clock.format(Date.parse(titles[0].at))}）</time></p>}
      {titles.length>1&&<details><summary>其余窗口题名（{titles.length-1}）</summary><ul>{titles.slice(1).map(title=><li key={title.id}>
        <time dateTime={title.at}>{clock.format(Date.parse(title.at))}</time> · {title.title}
      </li>)}</ul></details>}
    </li>;
  }
  const visible=goals.slice(0,shown).sort((a,b)=>Date.parse(a.records[0].evidence.at)-Date.parse(b.records[0].evidence.at));
  return <>{!!earlier.length&&<section className="day-foreground-coverage" aria-label="早些时候的材料">
    <header><h3>早些时候</h3></header><ol>{earlier.slice(0,6).map(earlierSubject)}</ol>
    {earlier.length>6&&<details><summary>其余 {earlier.length-6} 项材料</summary><ol>{earlier.slice(6).map(earlierSubject)}</ol></details>}
  </section>}{goals.length>=2&&<nav className="day-reading-overview" aria-label="目标与时段概览">
    <details open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
      <summary><span>目标与时段</span><small>{visible.length} / {goals.length}</small><DeskIcon name="chevron-right" size={14}/></summary>
      <ul>{visible.map(row=>{
        const text=row.records[0].evidence.description.replace(/^对话摘要\s*·\s*/u,'');
        const label=row.records.length===1 && row.goal.title===text
          ? row.goal.taskTitle || row.goal.title.split(/[，,；;。]/u)[0] : row.goal.title;
        return <li key={row.goal.id}><button type="button" className={'day-activity-goal '+dayGoalTone(row.goal.id)}
          aria-label={'跳到'+row.goal.title} onClick={()=>onReveal(row.goal.id)}>
          <strong title={row.goal.title}>{label}</strong><span>{timeSummary(row,clock)}</span>
        </button></li>;
      })}</ul>
      {goals.length>shown && <button type="button" className="day-reading-more" onClick={onMore}>展开其余 {Math.min(8,goals.length-shown)} 项目标</button>}
    </details>
  </nav>}
    {!!periods.length&&<section className="day-foreground-coverage" aria-label="前台与记录空缺">
      <details open={!goals.length}><summary>前台与记录空缺 · 已记前台 {formatActivityDuration(coverage?.foregroundSeconds??0)}{periods.some(row=>row.kind==='foreground'&&!row.bodyEvidence.length&&!row.titles.length)&&' · '+periods.filter(row=>row.kind==='foreground'&&!row.bodyEvidence.length&&!row.titles.length).length+' 段仅有应用名'}{periods.some(row=>row.titles.length&&!row.bodyEvidence.length)&&' · '+periods.filter(row=>row.titles.length&&!row.bodyEvidence.length).length+' 段仅有题名'}</summary><header><small>前台时段与原文时刻分别保留。</small></header>
      {!!sustained.length&&<ol>{sustained.slice(0,coverageLimit).map(coverageRow)}</ol>}
      {sustained.length>coverageLimit&&<button className="day-reading-more" type="button" onClick={()=>setCoverageLimit(n=>n+8)}>查看更多时段</button>}
      {!!brief.length&&<details><summary>{brief.length} 段短时前台或记录空缺</summary><ol>{brief.slice(0,coverageLimit).map(coverageRow)}</ol>
        {brief.length>coverageLimit&&<button className="day-reading-more" type="button" onClick={()=>setCoverageLimit(n=>n+8)}>查看更多短时记录</button>}
      </details>}
    </details></section>}
  </>;
}
