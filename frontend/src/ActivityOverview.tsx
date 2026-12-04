import { useMemo, useState, type CSSProperties, type RefObject } from 'react';
import { intervalPixels, minimumBarWidth } from './timeline-scale';
import { activityContents, latestTopics, matchActivityText, sourceOf, usefulPageTitle, type ActivityContent } from './activity-content';
import type { TimelineEntry as Entry, TimelineTrack as Track } from './ActivityTimeline';

type Block = {
  row: Track;
  entries: Entry[];
  start: number;
  end: number;
  label: string;
  kind: 'app' | 'site' | 'ai' | 'focus' | 'sample';
};
interface Lane { key:string; title:string; blocks:Block[]; color:string }
const palette = ['#4b78c4','#8572bc','#627ca3','#9278ba','#7189c9','#8c7ba7','#6b6a95'];
const browserName = /^(?:(?:Google )?Chrome(?: Canary)?|Chromium|(?:Microsoft )?Edge|Firefox|Safari(?: Technology Preview)?|Arc|Brave(?: Browser)?|Vivaldi|夸克|浏览器)$/i;

function elapsed(blocks:Block[]) {
  let seconds = 0, end = -Infinity;
  for (const b of blocks) {
    seconds += Math.max(0, b.end - Math.max(end,b.start)) / 1000;
    end = Math.max(end,b.end);
  }
  return seconds;
}

function buildLanes(rows:Track[], captions:Map<string,string>) {
  const lanes = new Map<string,Lane>();
  function add(key:string, title:string, block:Block) {
    let lane = lanes.get(key);
    if (!lane) {
      const slot = Array.from(key).reduce((sum,c) => sum + c.codePointAt(0)!,0) % palette.length;
      const color = block.kind === 'focus' ? '#6a68bd' : block.kind === 'site' ? '#9679ba' : block.kind === 'ai' ? '#526ec6' : palette[slot];
      lane = {key,title,color,blocks:[]};
      lanes.set(key,lane);
    }
    lane.blocks.push(block);
  }
  for (const row of rows) {
    const chat = row.conversation;
    if (chat) {
      const entries = row.entries;
      let turnIndex = 0;
      for (const window of chat.windows) {
        const matching = entries.filter(e => e.start <= window.to && e.end >= window.from);
        if (!matching.length) continue;
        const start = Math.max(window.from,matching[0].start), end = Math.min(window.to,matching.at(-1)!.end);
        while (turnIndex < chat.turns.length && chat.turns[turnIndex].to < start) turnIndex++;
        const turn = chat.turns[turnIndex];
        const next = chat.turns[turnIndex+1];
        const multipleTurns = next && next.from <= end;
        const label = (!multipleTurns && turn?.turnSummary?.title) || chat.sourceTitle ||
          (multipleTurns ? "Multi-turn AI conversation" : turn?.userExcerpt || turn?.assistantExcerpt ? "Summary pending" : "AI runtime only");
        add('app:'+chat.appName, chat.appName, {row,entries:matching,start,end,kind:'ai',label});
      }
      continue;
    }
    const points = row.entries.filter(e => e.kind === 'observation');
    const spans = row.entries.filter(e => e.kind !== 'observation');
    const siteById = new Map<string,string>();
    if (browserName.test(row.name)) {
      for (const p of points) {
        const site = sourceOf(p,row.name).site;
        if (site) siteById.set(p.id,site);
      }
    }
    function caption(point:Entry | undefined) {
      if (!point) return '';
      return captions.get(point.id) || usefulPageTitle(sourceOf(point,row.name).title,row.name) || '';
    }
    const handled = new Set<string>();
    let pointIndex = 0;
    for (const e of spans) {
      if (row.kind === 'focus') {
        add(row.id,row.name,{row,entries:[e],start:e.start,end:e.end,kind:'focus',label:row.name});
        continue;
      }
      while (pointIndex < points.length && points[pointIndex].start < e.start) pointIndex++;
      const samples: Entry[] = [];
      for (let j=pointIndex; j<points.length && points[j].start <= e.end; j++) {
        if (!handled.has(points[j].id)) { samples.push(points[j]); handled.add(points[j].id); }
      }
      // A site can account only for the span between adjacent automatic samples inside this foreground interval.
      const visits:{site:string; points:Entry[]}[] = [];
      for (let i=0;i<samples.length;i++) {
        const sample=samples[i], site=siteById.get(sample.id);
        if (!site) continue;
        const prev=visits.at(-1), last=prev?.points.at(-1);
        if (prev?.site === site && last && last === samples[i-1] && sample.observationGroup === last.observationGroup) prev.points.push(sample);
        else visits.push({site,points:[sample]});
      }
      let cursor=e.start;
      function appBlock(end:number) {
        if (end<=cursor) return;
        const observed=samples.filter(p => !siteById.has(p.id) && p.start>=cursor && p.start<=end);
        add(row.id,row.name,{row,kind:'app',start:cursor,end,entries:[e,...observed],label:caption(observed.find(p=>captions.has(p.id)) ?? observed[0]) || row.name});
      }
      for (const v of visits) {
        const first=v.points[0], last=v.points.at(-1)!;
        add('site:'+v.site,v.site,{row,kind:'site',start:first.start,end:last.start,entries:v.points,label:caption(first) || v.site});
        if (last.start>first.start) { appBlock(first.start); cursor=last.start; }
      }
      appBlock(e.end);
      if(e.start===e.end) add(row.id,row.name,{row,kind:'sample',start:e.start,end:e.end,entries:[e],label:row.name});
    }
    for (const p of points) {
      if (handled.has(p.id)) continue;
      const site=siteById.get(p.id);
      add(site?'site:'+site:row.id,site || row.name,{row,kind:'sample',start:p.start,end:p.end,entries:[p],label:caption(p) || site || row.name});
    }
  }
  for (const lane of lanes.values()) lane.blocks.sort((a,b)=>a.start-b.start || a.end-b.end);
  const rank=(lane:Lane)=>lane.key.startsWith('task:') ? 0 : lane.blocks.every(b=>b.kind==='ai') ? 2 : 1;
  return [...lanes.values()].sort((a,b)=>rank(a)-rank(b) || elapsed(b.blocks)-elapsed(a.blocks) || b.blocks.at(-1)!.end-a.blocks.at(-1)!.end);
}

const kindName = {app:"Foreground",site:"Site visit",ai:"AI runtime",focus:"Task timer",sample:"Observation"};
const keyOf = (b:Block) => [b.row.id,b.entries[0].id,b.start,b.end].join(':');
function groupsFor(blocks:Block[], start:number, end:number, width:number) {
  type Mark = { b:Block; left:number; right:number };
  const groups:{left:number;right:number;marks:Mark[]}[]=[];
  for (const b of blocks) {
    const pixels = intervalPixels(b.start,b.end,start,end,width);
    if (pixels < minimumBarWidth) continue;
    const left = Math.max(0,width*(b.start-start)/(end-start));
    const right = left + pixels;
    const g=groups.at(-1), mark={b,left,right};
    if (g && left<g.right) { g.right=Math.max(right,g.right); g.marks.push(mark); }
    else groups.push({left,right,marks:[mark]});
  }
  return groups;
}

interface Props {
  rows:Track[]; tasks?:readonly {id:string;title:string}[]; start:number; end:number; latest:number; plotWidth:number;
  time:(at:number,seconds?:boolean)=>string; ruler:RefObject<HTMLDivElement | null>; duration:(seconds:number)=>string;
  select:(button:HTMLButtonElement,id:string,entries?:Entry[],excerpts?:boolean,range?:{start:number;end:number},heading?:string,turnId?:string)=>void;
  detailsId:string; showRecent:boolean;
}

export default function ActivityOverview({rows,tasks,start,end,latest,plotWidth,time,ruler,duration,select,detailsId,showRecent}:Props) {
  const contents = useMemo(() => activityContents(rows,new Map(tasks?.map(t=>[t.id,t.title]))),[rows,tasks]);
  const lanes = useMemo(() => {
    const captions = new Map<string,string>();
    for (const item of contents) if (item.entry?.observation) {
      const page = sourceOf(item.entry,item.row.name);
      const source = item.entry.observation;
      const namedPage = usefulPageTitle(page.title,item.row.name);
      captions.set(item.entry.id, page.site && namedPage && !source?.activityEvidence && !source?.readingDocument && !source?.paper ?
        namedPage : item.title);
    }
    return buildLanes(rows,captions);
  },[rows,contents]);
  const [contentLimit,setContentLimit] = useState(3);
  const [expanded,setExpanded]=useState(false);
  const [choices,setChoices]=useState<Block[]>([]);
  const [cursor,setCursor]=useState<number | null>(null);
  const events=useMemo(()=>lanes.flatMap(l=>l.blocks.map(b=>({b,name:l.title})))
    .sort((a,b)=>a.b.start-b.b.start || a.b.end-b.b.end),[lanes]);
  const position=Math.min(end,Math.max(start,cursor ?? latest));
  const hiddenShortSpans = events.some(({b}) => b.end > start && b.start < end && b.end > b.start &&
    intervalPixels(b.start,b.end,start,end,plotWidth) < minimumBarWidth);
  const priority={site:0,sample:1,app:2,focus:3,ai:4};
  const active=events.filter(({b})=>b.start<=position && b.end>=position)
    .sort((a,b)=>priority[a.b.kind]-priority[b.b.kind] || b.b.start-a.b.start);
  const current=active[0];
  const times=useMemo(()=>[...new Set(events.map(({b})=>b.start).filter(t=>t>=start && t<=end))],[events,start,end]);
  const nextIndex=times.findIndex(t=>t>=position);
  const previous=nextIndex<0 ? times.at(-1) : times[nextIndex-1];
  const next=times.find(t=>t>position);
  const [query,setQuery]=useState('');
  const [searching,setSearching]=useState(false);
  const terms=query.trim().toLocaleLowerCase();
  const results=useMemo(()=>terms ? lanes.flatMap(l=>l.blocks.filter(b=>[l.title,b.label,...b.entries.flatMap(e=>[e.detail,e.pageTitle ?? ''])].some(v=>v.toLocaleLowerCase().includes(terms)))).sort((a,b)=>b.end-a.end) : [],[lanes,terms]);
  const matchingContent = useMemo(() => {
    if (!terms) return latestTopics(contents.filter(c => c.at <= end && c.until >= start));
    return contents.filter(c => matchActivityText(c.keywords,terms) !== undefined);
  },[contents,terms,start,end]);
  // Keep one foreground observation and one attributed activity in the compact view.
  // Several long-running AI conversations can otherwise push both out of sight.
  const pinned = !terms && contentLimit === 3
    ? [matchingContent.find(c=>c.entry?.observation) ?? matchingContent.find(c=>c.entry), matchingContent.find(c=>c.task)].filter((c): c is ActivityContent => !!c) : [];
  const preview = [...new Set([...pinned, ...matchingContent])].slice(0,contentLimit).sort((a,b)=>b.at-a.at || b.until-a.until);
  const visible=expanded ? lanes : lanes.slice(0,5);
  // Keep a confirmed website visible even when several applications accumulated more time.
  const site=lanes.find(l=>l.key.startsWith('site:'));
  if (!expanded && site && !visible.includes(site)) visible[visible.length-1]=site;
  const span=end-start;
  const steps=[1000,5000,10000,15000,30000,60000,5*60000,15*60000,30*60000,3600000,2*3600000,3*3600000,6*3600000,12*3600000];
  const step=steps.find(s=>s>=span/Math.max(2,Math.min(6,Math.floor(plotWidth/85)))) ?? steps.at(-1)!;
  const ticks=[start];
  for (let t=start+step;t<end-step*.4;t+=step) ticks.push(t);
  ticks.push(end);
  function open(button:HTMLButtonElement,b:Block) {
    setCursor(b.start);
    const range=b.kind==='app' ? {start:b.start,end:b.end} : undefined;
    const heading=b.kind==='site' ? sourceOf(b.entries[0],b.row.name).site : undefined;
    select(button,b.row.id,b.entries,Boolean(b.row.conversation?.linked),range,heading);
  }
  function openLane(button:HTMLButtonElement,lane:Lane) {
    const first = lane.blocks[0];
    setQuery('');
    setChoices([]);
    if (lane.blocks.length === 1) { open(button,first); return; }
    // A site may own only part of a browser span. Keep its exact intervals selectable.
    if (lane.key === first.row.id && lane.blocks.every(b=>b.row === first.row) &&
        !lanes.some(l=>l.key.startsWith('site:') && l.blocks.some(b=>b.row === first.row))) {
      select(button,first.row.id);
    } else setChoices([...lane.blocks].reverse());
  }
  function openContent(button:HTMLButtonElement,item:ActivityContent) {
    setCursor(item.at);
    const chat = item.row.conversation;
    const turn = chat?.turns.find(t => t.id === item.turnId);
    const heading = chat ? chat.appName + ' · ' + (turn?.turnSummary?.title || chat.sourceTitle || "AI conversation") : item.title;
    select(button,item.row.id,item.entry ? [item.entry] : undefined,true,undefined,heading,item.turnId);
  }
  const all=terms?results:choices;
  return <>
    <div className="overview-tools">
      <span>Latest record <time>{time(latest,false)}</time></span>
      <button type="button" className="overview-search-button" aria-expanded={searching} onClick={()=>{setSearching(!searching);setQuery('');setChoices([]);setContentLimit(3);}}>Find activity</button>
    </div>
    {searching && <input autoFocus className="overview-search" type="search" placeholder="Search tasks, documents, questions or replies" aria-label="Search activity" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {(terms || showRecent) && (matchingContent.length > 0 ? <section className="overview-content" aria-label={terms ? "Matching activity" : "Recent activity"}>
      <h3>{terms ? "Matching activity" : "Recent activity"}</h3>
      {preview.map(item => {
        const translation = terms && matchActivityText(item.keywords,terms);
        return <button type="button" className="overview-content-item" key={item.row.id + ':' + (item.entry?.id || item.turnId)}
          aria-controls={detailsId} onClick={e=>openContent(e.currentTarget,item)}>
          <time dateTime={new Date(item.at).toISOString()}>{time(item.at,false)}</time>
          <span><strong>{item.title}</strong>
            {item.detail && <span className="overview-content-excerpt">{item.detail}</span>}
            {translation && <span className="overview-content-excerpt">Matched term · {translation}</span>}
            <small>{[item.task && "Task · " + item.task, item.source, item.row.kind === 'ai' && "AI conversation"].filter(Boolean).join('　·　')}</small>
          </span>
        </button>;
      })}
      {matchingContent.length > contentLimit && <button className="activity-more" onClick={()=>setContentLimit(n=>n+10)}>More activity</button>}
    </section> : !terms && <p className="activity-range-note overview-content-empty">这段时间仅记录了活动时段，暂无页面或对话内容可回看。</p>)}
    <div className="activity-grid overview-grid">
      <span className="activity-axis-heading">Activity</span>
      <div className="activity-axis overview-axis" ref={ruler} aria-label="Time scale">{ticks.map(t=><span key={t} style={{left:100*(t-start)/span+'%'}}>{time(t)}</span>)}
        <input type="range" aria-label="Browse timeline" aria-valuetext={time(position,true)} min={start} max={end} step={Math.min(1000,span/1000)} value={position}
          onChange={e=>setCursor(Number(e.target.value))} title="Drag to explore"/>
      </div>
      {visible.map(lane=>{
        const foreground=lane.blocks.filter(b=>b.kind==='app'), ai=lane.blocks.filter(b=>b.kind==='ai');
        const mixed=foreground.length>0 && ai.length>0;
        const total=elapsed(lane.blocks);
        const metric=mixed ? "Foreground "+duration(elapsed(foreground))+" · AI runtime "+duration(elapsed(ai)) : total ? (lane.key.startsWith('site:') ? "Observation span " : ai.length ? "AI runtime " : foreground.length ? "Foreground " : '')+duration(total) : '仅有采样时刻';
        const sourceMetric=lane.key==='site:alphaxiv.org' ? "Paper site · "+metric : metric;
        const bands=mixed ? [lane.blocks.filter(b=>b.kind!=='ai'),ai] : [lane.blocks];
        const visibleBlocks=lane.blocks.filter(b=>b.end>=start && b.start<=end);
        const longestWidth=visibleBlocks.reduce((n,b)=>Math.max(n,intervalPixels(b.start,b.end,start,end,plotWidth)),0);
        const drawBars=longestWidth>=minimumBarWidth;
        const example=longestWidth<62 ? [...visibleBlocks].reverse().find(b=>b.label!==lane.title && !b.label.startsWith("Recorded only")) : undefined;
        const last=visibleBlocks.at(-1);
        return <div className="activity-row overview-row" key={lane.key} style={{'--activity-color':lane.color} as CSSProperties}>
          <button type="button" className="activity-name" title={lane.title+' · '+sourceMetric} aria-label={"Browse "+lane.title+" Activity"} onClick={e=>openLane(e.currentTarget,lane)}>
            <strong>{lane.title}</strong><small>{sourceMetric}</small>
          </button>
          <div className={'overview-track'+(mixed?' overview-mixed':'')} role="group" aria-label={lane.title+" Activity"}>
            {drawBars && <i aria-hidden="true" className="activity-latest-line" style={{left:100*(position-start)/span+'%'}}/>}
            {drawBars && bands.map((band,i)=><div className="overview-band" key={i}>{groupsFor(band,start,end,plotWidth).map(g=>{
              const items=g.marks.map(m=>m.b), first=items[0], longest=g.marks.reduce((a,b)=>b.right-b.left>a.right-a.left?b:a);
              const title=longest.b.label;
              const last=Math.max(...items.map(b=>b.end));
              const range=time(first.start,true)+(first.start===last?'':'–'+time(last,true));
              const label=range+' · '+lane.title+' · '+title+(items.length>1?' · '+items.length+" sessions":'');
              return <button type="button" key={keyOf(first)} className="overview-block" title={label} aria-label={label} aria-controls={detailsId}
                style={{left:100*g.left/plotWidth+'%',width:100*(g.right-g.left)/plotWidth+'%'}}
                onClick={e=>{if(items.length===1) open(e.currentTarget,first); else {setChoices(items);setQuery('');}}}>
                {g.marks.map(m=><i aria-hidden="true" key={keyOf(m.b)} style={{left:100*(m.left-g.left)/(g.right-g.left)+'%',width:100*(m.right-m.left)/(g.right-g.left)+'%'}}/>)}
                {longest.right-longest.left>=62 && <span aria-hidden="true" style={{left:100*(longest.left-g.left)/(g.right-g.left)+'%',width:100*(longest.right-longest.left)/(g.right-g.left)+'%'}}>{title}</span>}
              </button>;
            })}</div>)}
            {example && <button type="button" className="overview-caption" onClick={e=>open(e.currentTarget,example)} title={example.label}>
              <time>{time(example.start,false)}</time> {example.label}
            </button>}
            {!drawBars && !example && last && <small className="activity-short-label">{last.start===last.end ? "samples" : "Recent sessions"} <time>{time(last.start,true)}{last.start!==last.end && '–'+time(last.end,true)}</time></small>}
          </div>
        </div>;
      })}
    </div>
    {hiddenShortSpans && <p className="activity-scale-note">短时段收在各行名称的明细中，放大后可在图上查看。</p>}
    <div className="overview-moment">
      <time>{time(position,true)}</time>
      {current ? <button type="button" className="overview-moment-title" title={current.b.label}
        onClick={e=>{if(active.length>1){setChoices(active.map(x=>x.b));setQuery('');}else open(e.currentTarget,current.b);}}>
        {current.b.kind==='ai' ? "AI runtime only · " : current.b.kind==='app' ? "Foreground · " : ''}{current.name}{current.b.label!==current.name && ' · '+current.b.label}{active.length>1 && <small> +{active.length-1}</small>}
      </button> : <span>No records in this period</span>}
      <nav aria-label="Browse activity by time">
        <button type="button" aria-label="Previous session" disabled={previous===undefined} onClick={()=>setCursor(previous!)}>‹</button>
        <button type="button" aria-label="Next session" disabled={next===undefined} onClick={()=>setCursor(next!)}>›</button>
      </nav>
    </div>
    {lanes.length>5 && <button type="button" className="activity-more" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?"Collapse activity":"Show another "+(lanes.length-5)+" activities"}</button>}
    {((terms && !matchingContent.length) || (!terms && choices.length>0)) && <BlockResults key={terms || choices.map(keyOf).join(',')} items={all} time={time} open={open} close={()=>{setChoices([]);setQuery('');}} search={!!terms}/>}
  </>;
}

function BlockResults({items,time,open,close,search}:{items:Block[];time:Props['time'];open:(b:HTMLButtonElement,item:Block)=>void;close:()=>void;search:boolean}) {
  const [limit,setLimit]=useState(12);
  return <div className="overview-results"><header><b>{search?"Search results":"Activity sessions"} · {items.length}</b><button className="activity-more" onClick={close}>Close</button></header>
    {items.length===0 && <p>没有找到匹配的活动。</p>}
    {items.slice(0,limit).map(b=><button className="overview-result" key={keyOf(b)} onClick={e=>open(e.currentTarget,b)}>
      <time>{time(b.start,true)}{b.end!==b.start && '–'+time(b.end,true)}</time><strong>{b.label}</strong><small>{kindName[b.kind]} · {b.row.conversation?.appName || b.row.name}</small>
    </button>)}
    {items.length>limit && <button className="activity-more" onClick={()=>setLimit(limit+24)}>Show more sessions</button>}
  </div>;
}
