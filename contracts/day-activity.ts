import type { ActivityStoryline, ActivityStorylines, ActivityStorylineSegment, ActivityStorylineEvidence, FocusReview, ExcerptSubject, ForegroundCoverage, ForegroundCoveragePeriod, ReviewSegment } from './focus-review.ts';
import {isPrivateVisibleText,isReportedActivity} from './visible-topic.ts';
import {screenReviewObservations,materialSightingDescription,validMaterialSighting} from './focus-review.ts';
import {validReadingDocument,validActivityEvidence} from './screen-checkpoint.ts';
import {captureAppKey,validCaptureApp,isCaptureGapReason} from './foreground-recorder.ts';

type Interval = {from:number; to:number};
type Content = Interval & {
  kind:'goal'; goal:ActivityStoryline; segments:ActivityStorylineSegment[]; followups:ActivityStorylineSegment[]; index:number;
};
type Interruption = Interval & {goalId:string};
type Timer = Interval & {kind:'timer'; timer:ReviewSegment};
export type DayBlock = Content | Timer;

const minimumSpan = 2 * 60_000;
const nearby = 15 * 60_000;
const stamp = (s:{from:string;to:string})=>({from:Date.parse(s.from),to:Date.parse(s.to)});

function detailedDescription(text:string) {
  return !!text.trim() && !/^(?:画面文字\s*·|窗口标题《|讨论《[^》]+》[。.]?$|查看《[^》]+》[。.]?$|仅记录到)/u.test(text.trim());
}

export function dayBlockProgress(block:Content):string {
  if (block.goal.segments.length === block.segments.length) {
    const steps = block.goal.progress.split(' → ').filter(detailedDescription);
    if (steps.length) return steps.join(' → ');
  }
  // A later or merely incidental update belongs to its evidence detail, outside this time block.
  const local = block.segments.flatMap(segment=>segment.evidence).filter(row=>detailedDescription(row.description));
  return local.at(-1)?.description ?? '';
}

function corroboratedRange(segments:ActivityStorylineSegment[]):Interval|undefined {
  const points = segments.flatMap(segment=>segment.evidence).flatMap(row=>{
    if (row.origin === 'ai-session' || row.basis === 'observed-material') return [];
    const description = row.description.trim();
    if (!detailedDescription(description)) return [];
    const body = description.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
    const at = Date.parse(row.at);
    return body && Number.isFinite(at) ? [{body,at}] : [];
  }).sort((a,b)=>a.at-b.at);
  if (points.length < 2) return;
  const first = points[0], last = points[points.length - 1];
  // Compare facts at distinct times. Counting duplicate headings would turn an idle window into activity.
  if (points.some(point=>(point.body !== first.body && point.at - first.at >= minimumSpan) ||
    (point.body !== last.body && last.at - point.at >= minimumSpan))) return {from:first.at,to:last.at};
}

function goalBlocks(goal:ActivityStoryline,gaps:Interval[],interruptions:Interruption[]):Content[] {
  const runs:Content[] = [];
  for (const segment of goal.segments) {
    if (!segment.evidence.length) continue;
    const range = stamp(segment);
    const last = runs.at(-1);
    const paused = last && gaps.some(gap=>gap.from < range.from && gap.to > last.to);
    const independentChat = last?.segments.at(-1)?.evidence.at(-1)?.origin === 'ai-session' &&
      segment.evidence[0].origin === 'ai-session';
    const anotherActivity = last && interruptions.some(other=>other.goalId !== goal.id && other.from >= last.to && other.to <= range.from);
    if (last && range.from - last.to <= nearby && !anotherActivity && (!paused || independentChat)) {
      last.to = Math.max(last.to,range.to);
      last.segments.push(segment);
    } else runs.push({...range,kind:'goal',goal,segments:[segment],followups:[],index:0});
  }
  const blocks:Content[] = [];
  for (const run of runs) {
    const range = corroboratedRange(run.segments);
    if (range) {
      run.from = range.from;
      run.to = range.to;
      run.index = blocks.length;
      blocks.push(run);
    }
  }
  if (!blocks.length) return [];
  // A brief follow-up can explain what happened to the goal without lengthening its time block.
  let prior = 0;
  for (const run of runs) {
    while (prior + 1 < blocks.length && blocks[prior + 1].from <= run.from) prior++;
    if (run !== blocks[prior]) blocks[prior].followups.push(...run.segments);
  }
  return blocks;
}

/** The day map shows sustained, identifiable work. The source views keep every observation and application span. */
export function dayActivityBlocks(stories:ActivityStorylines, timers:readonly ReviewSegment[] = [],
  captureGaps?:FocusReview['captureGaps']):DayBlock[] {
  const gaps = (captureGaps ?? []).map(stamp);
  const goals = stories.goals.filter(goal=>goal.evidenceKind !== 'screen-text');
  const interruptions = goals.flatMap(goal=>goal.segments.flatMap(segment=>{
    const range = corroboratedRange([segment]);
    return range ? [{...range,goalId:goal.id}] : [];
  }));
  const content = goals.flatMap(goal=>goalBlocks(goal,gaps,interruptions));
  const blocks:DayBlock[] = [...content];
  for (const timer of timers) {
    const range = stamp(timer);
    if (timer.seconds * 1000 >= minimumSpan && range.to - range.from >= minimumSpan &&
        !content.some(row=>row.goal.taskId === timer.taskId && row.from <= range.from && row.to >= range.to)) {
      blocks.push({...range,kind:'timer',timer});
    }
  }
  return blocks.sort((a,b)=>a.from-b.from || a.to-b.to);
}

export interface DayReadingRecord {
  evidence:ActivityStorylineSegment['evidence'][number];
  copies:ActivityStorylineSegment['evidence'];
}
export interface DayReadingGoal {
  goal:ActivityStoryline;
  records:DayReadingRecord[];
  intervals:Interval[];
  latest:number;
}
export interface DayReadingRange {from:number; to:number}

function readableEvidence(row:ActivityStorylineEvidence) {
  // Only the producer can attest a document identity. Never recover that identity from a caption alone.
  if (row.material !== undefined && row.basis !== 'observed-material') return false;
  if (row.basis === 'observed-material') {
    if (row.material !== undefined) return row.origin !== 'ai-session' && validMaterialSighting(row.material) &&
      typeof row.description === 'string' && !!row.description.trim() && row.description.length<=240 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(row.description) &&
      !isPrivateVisibleText(row.description);
    // The document reader may retain one safe supporting sentence. Only this
    // producer grammar extends an attested sighting; arbitrary legacy captions
    // or claimed work outcomes do not acquire a material identity here.
    const material = /^查看《([^》]+)》(?: · 正文提到“(.{1,120})”)?[。.]?$/u.exec(row.description.trim());
    return row.origin !== 'ai-session' && !!material && validReadingDocument(material[1]) &&
      !isPrivateVisibleText(row.description);
  }
  return detailedDescription(row.description) &&
    !/^(?:有问答记录，具体进展待核对|有提问记录，结果待确认|对话内容待归纳)[。.]?$/u.test(row.description.trim());
}

/** Discrete facts remain readable even when they cannot establish sustained work. */
export function dayActivityReading(stories:ActivityStorylines, timers:readonly ReviewSegment[] = [],
  captureGaps?:FocusReview['captureGaps'], range?:DayReadingRange):{goals:DayReadingGoal[];timers:ReviewSegment[]} {
  const seen = new Set<string>();
  const goals = stories.goals.filter(goal=>goal.evidenceKind !== 'screen-text').map(goal=>({
    ...goal,segments:goal.segments.flatMap(segment=>{
      const evidence = segment.evidence.filter(row=>{
        const at = Date.parse(row.at);
        if (seen.has(row.id) || !Number.isFinite(at) || !row.source.trim() || !readableEvidence(row) ||
            (range && (at < range.from || at > range.to))) return false;
        seen.add(row.id);
        return true;
      }).map(row=>row.material ? {...row,description:materialSightingDescription(row.material)} : row)
        .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
      return evidence.length ? [{from:evidence[0].at,to:evidence.at(-1)!.at,evidence}] : [];
    }),
  })).filter(goal=>goal.segments.length);
  const scoped = {...stories,goals};
  const blocks = dayActivityBlocks(scoped,[],captureGaps);
  const reading = goals.map(goal=>{
    const records = new Map<string,DayReadingRecord>();
    let latest = -Infinity;
    for (const evidence of goal.segments.flatMap(segment=>segment.evidence).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))) {
      const text = evidence.description.normalize('NFKC').replace(/\s+/gu,' ').trim();
      const key = [evidence.source,evidence.basis ?? evidence.origin ?? 'observed',text].join('\0');
      latest = Math.max(latest,Date.parse(evidence.at));
      const previous = records.get(key);
      if (previous) previous.copies.push(evidence);
      else records.set(key,{evidence,copies:[]});
    }
    const intervals = blocks.flatMap(block=>block.kind === 'goal' && block.goal.id === goal.id ? [{from:block.from,to:block.to}] : []);
    const all = [...records.values()];
    return {goal,records:all,intervals,latest};
  }).sort((a,b)=>b.latest-a.latest || a.goal.id.localeCompare(b.goal.id));
  // A timer is its own explicit measurement; only show the overlap when a range is selected.
  const visibleTimers = timers.flatMap(timer=>{
    const from = Date.parse(timer.from), to = Date.parse(timer.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return [];
    const begin = Math.max(from,range?.from ?? from), end = Math.min(to,range?.to ?? to);
    if (end <= begin || timer.seconds < minimumSpan/1000 || to-from < minimumSpan) return [];
    if (reading.some(row=>row.goal.taskId === timer.taskId && row.intervals.some(span=>span.from<=begin && span.to>=end))) return [];
    return [{...timer,from:new Date(begin).toISOString(),to:new Date(end).toISOString(),seconds:Math.min(timer.seconds,(end-begin)/1000)}];
  });
  return {goals:reading,timers:visibleTimers};
}

export interface DayWindowClue {title:string;source:string;times:number[]}
export interface DayWindowClueGroup {from:number;to:number;items:DayWindowClue[]}

const genericCaption = /^(?:无标题|未命名(?:文件夹|文稿|文档)?|首页|历史记录|近期的下载记录|下载(?:记录)?|仪表盘(?:\s*[-—].*)?|general|overview|home|untitled|new tab|新标签页|readme(?:\.md)?|starter|warmup|problem\d+(?:[_\s][\w-]+)?|w\d+[_-]\w+|.+\.(?:py|md|txt|json|csv|yaml|yml|docx?|pptx?|xlsx?))$/iu;
const fileDialogCaption = /^(?:(?:打开|存储|保存|另存为|选择|上传|下载|打印)(?:$|文件|文档|位置|到|[\s：:])|(?:open|save|save as|select)(?:$|[\s：:]))/iu;

/** Useful captions remain visible as sightings, separate from material reading and work outcomes. */
export function dayActivityWindowClues(stories:ActivityStorylines, range?:DayReadingRange):DayWindowClueGroup[] {
  const seen = new Set<string>();
  const points = stories.goals.filter(goal=>goal.evidenceKind === 'screen-text').flatMap(goal=>
    goal.segments.flatMap(segment=>segment.evidence.flatMap(row=>{
      if (!row.description.startsWith('窗口标题 · ') || /^(?:访达|Finder|文件资源管理器|Windows Explorer)$/iu.test(row.source.trim())) return [];
      const at = Date.parse(row.at);
      if (!Number.isFinite(at) || !row.source.trim() || (range && (at < range.from || at > range.to))) return [];
      const title = windowCaptionText(row.description.slice('窗口标题 · '.length),row.source);
      if (!title) return [];
      const key = [row.source,title.normalize('NFKC').toLowerCase(),at].join('\0');
      if (seen.has(key)) return [];
      seen.add(key);
      return [{title,source:row.source,at}];
    }))).sort((a,b)=>a.at-b.at || a.title.localeCompare(b.title));
  const groups:DayWindowClueGroup[] = [];
  for (const point of points) {
    let group = groups.at(-1);
    if (!group || point.at - group.to > nearby) {
      group = {from:point.at,to:point.at,items:[]};
      groups.push(group);
    }
    group.to = point.at;
    const existing = group.items.find(item=>item.source === point.source && item.title.normalize('NFKC').toLowerCase() === point.title.normalize('NFKC').toLowerCase());
    if (existing) existing.times.push(point.at);
    else group.items.push({title:point.title,source:point.source,times:[point.at]});
  }
  return groups;
}

/** Shared caption filtering for window clues and measured foreground coverage. */
function windowCaptionText(value:string,source:string):string | undefined {
  if (/^(?:访达|Finder|文件资源管理器|Windows Explorer)$/iu.test(source.trim())) return;
  let title=value.trim();
  for (const separator of [' — ',' – ',' - ']) {
    const suffix=separator+source;
    if (title.endsWith(suffix)) title=title.slice(0,-suffix.length).trim();
  }
  if (title.length<4 || !validReadingDocument(title) || genericCaption.test(title) || fileDialogCaption.test(title) ||
      isPrivateVisibleText(title) || captureAppKey(title)===captureAppKey(source)) return;
  return title;
}

/*! @license
MIT License

Copyright (c) 2025 Jerry Liu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
/** Clip/union and coverage difference adapted from Dayflow b9480f4,
 * IdleBatchClassifier.mergeCoverageSegments / invertedCoverageSegments.
 * MIT attribution and exact source ranges: third_party/dayflow/SOURCE.md.
 * No tolerance: a real unsampled gap must remain a gap. */
export function unionActivityIntervals(input:readonly Interval[]):Interval[] {
  const ordered=input.filter(row=>Number.isFinite(row.from)&&Number.isFinite(row.to)&&row.to>row.from)
    .map(row=>({...row})).sort((a,b)=>a.from-b.from||a.to-b.to);
  const result:Interval[]=[];
  for (const row of ordered) {
    const last=result.at(-1);
    if (last && row.from<=last.to) last.to=Math.max(last.to,row.to);
    else result.push(row);
  }
  return result;
}
export function subtractActivityIntervals(input:readonly Interval[], covered:readonly Interval[]):Interval[] {
  const masks=unionActivityIntervals(covered),result:Interval[]=[];let index=0;
  for (const row of unionActivityIntervals(input)) {
    let cursor=row.from;
    while(index<masks.length&&masks[index].to<=cursor) index++;
    for(let i=index;i<masks.length&&masks[i].from<row.to;i++) {
      if(masks[i].from>cursor) result.push({from:cursor,to:Math.min(row.to,masks[i].from)});
      cursor=Math.max(cursor,masks[i].to);
      if(cursor>=row.to)break;
    }
    if(cursor<row.to)result.push({from:cursor,to:row.to});
  }
  return result;
}

/** The existing timeline's local-day bounds, also used by the API projection. */
export function activityDayBounds(date:string,timezone:string):Interval {
  const day=86_400_000,calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'});
  function startOf(utcDate:number) {
    const label=new Date(utcDate).toISOString().slice(0,10);let before=utcDate-day*2,after=utcDate+day*2;
    while(after-before>1){const mid=Math.floor((before+after)/2);if(calendar.format(mid)<label)before=mid;else after=mid;}
    return after;
  }
  const midnight=Date.parse(date+'T00:00:00Z');
  return {from:startOf(midnight),to:startOf(midnight+day)};
}

export function clipForegroundCoverage(coverage:ForegroundCoverage|undefined,range?:DayReadingRange):ForegroundCoverage|undefined {
  if(!coverage)return;
  const periods=coverage.periods.flatMap(period=>{
    const from=Math.max(Date.parse(period.from),range?.from??-Infinity),to=Math.min(Date.parse(period.to),range?.to??Infinity);
    if(to<=from)return [];
    return [{...period,from:new Date(from).toISOString(),to:new Date(to).toISOString(),seconds:(to-from)/1000,
      bodyEvidence:period.bodyEvidence.filter(row=>Date.parse(row.at)>=from&&Date.parse(row.at)<to),
      titles:period.titles.filter(row=>Date.parse(row.at)>=from&&Date.parse(row.at)<to)}];
  });
  if(!periods.length)return;
  return {from:periods[0].from,to:periods.at(-1)!.to,
    foregroundSeconds:periods.filter(row=>row.kind==='foreground').reduce((sum,row)=>sum+row.seconds,0),periods};
}

/** Every period names only its measured source. Content records remain discrete points;
 * one quotation never gives its subject to an entire foreground interval. */
export function dayForegroundCoverage(review:Pick<FocusReview,'date'|'timezone'|'appSessions'|'captureGaps'|'observations'>):ForegroundCoverage|undefined {
  const bounds=activityDayBounds(review.date,review.timezone);
  const apps=new Map<string,{name:string;ranges:Interval[]}>();
  const gaps=new Map<NonNullable<ForegroundCoveragePeriod['reason']>,Interval[]>();
  function clipped(from:string,to:string):Interval|undefined {
    const begin=Math.max(bounds.from,Date.parse(from)),end=Math.min(bounds.to,Date.parse(to));
    return Number.isFinite(begin)&&Number.isFinite(end)&&end>begin?{from:begin,to:end}:undefined;
  }
  for(const row of review.appSessions??[]) {
    const range=clipped(row.from,row.to);
    if(!range||!validCaptureApp(row.appName)||isPrivateVisibleText(row.appName))continue;
    const key=captureAppKey(row.appName),app=apps.get(key)??{name:row.appName.trim(),ranges:[]};
    app.ranges.push(range);apps.set(key,app);
  }
  for(const row of review.captureGaps??[]) {
    const range=clipped(row.from,row.to);
    if(!range||!isCaptureGapReason(row.reason))continue;
    const ranges=gaps.get(row.reason)??[];ranges.push(range);gaps.set(row.reason,ranges);
  }
  type Event={kind:'app'|'gap';key:string;delta:number};
  const events=new Map<number,Event[]>();
  function event(at:number,value:Event){const list=events.get(at)??[];list.push(value);events.set(at,list);}
  for(const [key,app] of apps)for(const range of unionActivityIntervals(app.ranges)) {
    event(range.from,{kind:'app',key,delta:1});event(range.to,{kind:'app',key,delta:-1});
  }
  for(const [key,ranges] of gaps)for(const range of unionActivityIntervals(ranges)) {
    event(range.from,{kind:'gap',key,delta:1});event(range.to,{kind:'gap',key,delta:-1});
  }
  const times=[...events.keys()].sort((a,b)=>a-b);
  if(times.length<2)return;
  const activeApps=new Set<string>(),activeGaps=new Set<string>(),periods:ForegroundCoveragePeriod[]=[];
  for(let i=0;i<times.length-1;i++) {
    const from=times[i],to=times[i+1];
    for(const e of events.get(from)!) {
      const active=e.kind==='app'?activeApps:activeGaps;
      if(e.delta>0)active.add(e.key);else active.delete(e.key);
    }
    if(!activeApps.size&&!activeGaps.size)continue;
    const reason=activeGaps.size ? (activeGaps.has('screen-locked')?'screen-locked':'secure-input') : activeApps.size>1?'conflicting-apps':undefined;
    const kind:ForegroundCoveragePeriod['kind']=activeGaps.size?'capture-gap':activeApps.size===1?'foreground':'unobserved';
    const appName=kind==='foreground'?apps.get(activeApps.values().next().value!)!.name:undefined;
    const last=periods.at(-1);
    if(last&&last.kind===kind&&last.appName===appName&&last.reason===reason&&Date.parse(last.to)===from) {
      last.to=new Date(to).toISOString();last.seconds+=(to-from)/1000;
    } else periods.push({from:new Date(from).toISOString(),to:new Date(to).toISOString(),seconds:(to-from)/1000,kind,
      ...(appName?{appName}:{}),...(reason?{reason}:{}),bodyEvidence:[],titles:[]});
  }
  // Use the same coverage difference operation for genuine holes, without extending
  // beyond the first/last source interval or treating the rest of the day as missing.
  const known=periods.map(row=>({from:Date.parse(row.from),to:Date.parse(row.to)}));
  const holes=subtractActivityIntervals([{from:times[0],to:times.at(-1)!}],known);
  periods.push(...holes.map(hole=>({from:new Date(hole.from).toISOString(),to:new Date(hole.to).toISOString(),
    seconds:(hole.to-hole.from)/1000,kind:'unobserved' as const,bodyEvidence:[],titles:[]})));
  periods.sort((a,b)=>a.from.localeCompare(b.from));
  // Validate each observation once, then attach source instants in one forward
  // pass per app. Half-open periods assign a switch-time point to its new span.
  type Point={ms:number;id:string;at:string;title?:string};
  const byApp=new Map<string,Point[]>();
  for(const row of screenReviewObservations(review.observations,review)) {
    if(row.source!=='automatic'||!row.appName)continue;
    const app=captureAppKey(row.appName),points=byApp.get(app)??[];
    if(row.detailSource==='window-title'&&row.pageTitle) {
      const title=windowCaptionText(row.pageTitle,row.appName),ms=Date.parse(row.at);
      if(title&&Number.isFinite(ms))points.push({ms,id:row.id,at:row.at,title});
    } else if((row.activityEvidence&&validActivityEvidence(row.activityEvidence)&&
        (row.activityEvidence.visibleLines?.length||row.activityEvidence.readingSource==='ai-reply')) ||
        ((row.paper||row.readingDocument)&&/正文提到“[^”]{1,180}”[。.]?$/u.test(row.summary)&&!isPrivateVisibleText(row.summary))) {
      const samples=row.activityEvidence?.visibleFrames?.map(frame=>({id:row.id,at:frame.capturedAt}))??[{id:row.id,at:row.at}];
      for(const point of samples){const ms=Date.parse(point.at);if(Number.isFinite(ms))points.push({...point,ms});}
    }
    if(points.length)byApp.set(app,points);
  }
  for(const points of byApp.values())points.sort((a,b)=>a.ms-b.ms||a.id.localeCompare(b.id));
  const cursors=new Map<string,number>();
  for(const period of periods) {
    if(period.kind!=='foreground')continue;
    const app=captureAppKey(period.appName!),points=byApp.get(app)??[],from=Date.parse(period.from),to=Date.parse(period.to);
    let cursor=cursors.get(app)??0;
    while(cursor<points.length&&points[cursor].ms<from)cursor++;
    const seen=new Set<string>();
    while(cursor<points.length&&points[cursor].ms<to) {
      const {id,at,title}=points[cursor++],key=JSON.stringify([id,at,title]);
      if(seen.has(key))continue;seen.add(key);
      if(title!==undefined)period.titles.push({id,at,title});else period.bodyEvidence.push({id,at});
    }
    cursors.set(app,cursor);
  }
  return {from:periods[0].from,to:periods.at(-1)!.to,
    foregroundSeconds:periods.filter(row=>row.kind==='foreground').reduce((sum,row)=>sum+row.seconds,0),periods};
}

/** Display-only repeated excerpts. A matching application name alone never
 * establishes continuity: both source instants must lie in one measured span. */
export function dayScreenExcerptReading(stories:ActivityStorylines,coverage?:ForegroundCoverage,range?:DayReadingRange):DayReadingRecord[] {
  const rows=stories.goals.filter(goal=>goal.evidenceKind==='screen-text').flatMap(goal=>goal.segments.flatMap(segment=>segment.evidence))
    .filter(row=>row.excerptLines?.length&&Number.isFinite(Date.parse(row.at))&&(!range||(Date.parse(row.at)>=range.from&&Date.parse(row.at)<=range.to)))
    .sort((a,b)=>a.at.localeCompare(b.at));
  const normalized=(line:string)=>line.normalize('NFKC').replace(/\s+/gu,' ').trim();
  const substantial=(line:string)=>(line.match(/\p{Script=Han}/gu)?.length??0)>=10||(line.match(/[A-Za-z]+/gu)?.length??0)>=6;
  const spans=new Map<string,{period:ForegroundCoveragePeriod;from:number;to:number}[]>(),cursors=new Map<string,number>();
  for(const period of coverage?.periods??[])if(period.kind==='foreground'&&period.appName){
    const items=spans.get(period.appName)??[];items.push({period,from:Date.parse(period.from),to:Date.parse(period.to)});spans.set(period.appName,items);
  }
  const result:(DayReadingRecord&{lines:Set<string>;period?:ForegroundCoveragePeriod})[]=[];
  for(const row of rows) {
    const at=Date.parse(row.at),lines=new Set(row.excerptLines!.map(normalized));
    const appSpans=spans.get(row.source)??[];let cursor=cursors.get(row.source)??0;
    while(cursor<appSpans.length&&appSpans[cursor].to<=at)cursor++;
    cursors.set(row.source,cursor);
    const period=appSpans[cursor]?.from<=at?appSpans[cursor].period:undefined;
    let prior:typeof result[number]|undefined;
    if(period&&row.excerptRepeatKey)for(let i=result.length-1;i>=0;i--){
      const item=result[i];
      if(at-Date.parse(item.evidence.at)>nearby)break;
      if(item.evidence.excerptRepeatKey!==row.excerptRepeatKey||item.period!==period)continue;
      const exact=lines.size===item.lines.size&&[...lines].every(line=>item.lines.has(line));
      const repeated=[...lines].filter(line=>substantial(line)&&item.lines.has(line)).length;
      // Compare against the first record, never a transitive chain of later text.
      if(exact||repeated>=2){prior=item;break;}
    }
    if(prior)prior.copies.push(row);else result.push({evidence:row,copies:[],lines,period});
  }
  return result.sort((a,b)=>(b.copies.at(-1)?.at??b.evidence.at).localeCompare(a.copies.at(-1)?.at??a.evidence.at))
    .map(({evidence,copies})=>({evidence,copies}));
}


const subjectWords=new Intl.Segmenter('zh',{granularity:'word'});
const subjectFillers=new Set(('期间 本次 此次 同时 曾经 允许 替换 重新 方法 整理 提取 采用 按照 组织 生成 拆分 条目 主题 目标 活动 公式 方程 表达式 两大 三大 两种 三种 几个 若干 所谓 启动 停止 恢复 切换 是否 正式 当前 今日 具体 既有 最新 目前 默认 正常 实际 原来 旧版 新版 界面 工作台 页面 窗口 运行 已知 单独 持续 稳定 只读 本机 自然 标准 普通 可见 已有 使用 每次 每个 各个 所有 其中 分别 求 设 两组 取 至少 所以 因此 显著 高于 低于 多于 少于 等于 得到 导致 发生 保持 通过 随着 我 你 他 她 它 您 我们 你们 这个 那个 这些 那些 一个 一下 一些 一句 一句话 从 对 在 把 给 用 以 由 为 的 地 得 了 是 有 将 会 能 可 被 到 这 那 也 都 很 更 最 就 才 仍 还 只 已 正 先 再 又 让 令 求 分别 然后 现在 之前 之后 今天 接下来 首先 其次 最后 继续 开始 可以 需要 应该 必须 没有 不要 不会 已经 正在 仍然 可用 不能 无法 请 帮我 帮你 帮助 告诉 确认 核对 检查 处理 查看 阅读 讲解 解释 介绍 说明 总结 内容 部分 章节 下一章 上一章 下一步 结论 步骤 问题 答案 回复 对话 标题 题名 片段 记录 事项 情况 结果 状态 完整 完全 正确 清楚 简单 严谨 彻底 直接 真正 保留 完成 更新 修复 操作 ' +
  'overview current visible screen source excerpt passage literal a an the this that these those i you we it its my your our they their is are was were be been to of from in on at by for with as and or but if then now next later first last just also only can could will would should must not do does did has have had please help reply answer summary chapter section content step result status question title').split(' '));
const excerptToolLog=/(?:编辑.{0,10}文件.{0,20}(?:运行|执行).{0,8}命令|(?:读取|运行|执行)了.{0,12}(?:文件|命令)|\b(?:read files|ran commands|edited files|tool calls|files changed)\b)/iu;
const namedSettingObject=/\b[A-Z][A-Za-z0-9_-]+(?: [A-Z][A-Za-z0-9_-]+){1,3}\b/u;
const subjectConnectors=new Set(['和','与','及','and','of']);
const subjectNorm=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');

/** Discourse is retained in the evidence drawer, but cannot name the material
 * being shown. A helper's recap of another app is not a sighting in that app. */
export function excerptSubjectLine(line:string):boolean {
  return !!line.trim()&&!isPrivateVisibleText(line)&&
    !/(?:一句话总结|下一章|下一个章节|下一步我|稍后我|我(?:会|将|已经|已|马上|这边|先|继续)|你(?:刚才|之前|现在|正在)?在.{0,35}(?:看|读|学习|使用)|用户.{0,20}(?:刚才|之前|正在).{0,20}(?:看|读)|\b(?:I (?:will|have|am going to)|I'll|you (?:were|are) (?:reading|viewing|using)|next chapter|in (?:one|a single) sentence)\b)/iu.test(line)&&
    !/^(?:好的|收到|明白|没问题|当然可以|谢谢|不客气|sure[,!. ]|okay[,!. ]|understood[,!. ])/iu.test(line.trim());
}
function subjectTitle(value:string):boolean {
  return typeof value==='string'&&value===value.trim()&&value.length>=3&&value.length<=80&&validReadingDocument(value)&&!isPrivateVisibleText(value)&&
    excerptSubjectLine(value)&&!/[。！？!?；;\r\n]/u.test(value)&&
    [...subjectWords.segment(value)].some(part=>part.isWordLike&&!subjectFillers.has(part.segment.toLowerCase()))&&
    (value.match(/[A-Za-z]+/gu)??[]).length<=9&&(value.match(/\p{Script=Han}/gu)??[]).length<=36&&
    !/(?:已(?:经)?完成|已发送|已提交|已读完|\b(?:finished|completed|sent|submitted)\b)/iu.test(value)&&
    !/^(?:画面摘录|可见答复片段|本屏可见|主题待确认|原文|总结|结论|下一章|旧授权)$/u.test(value);
}

/** Literal screen-local noun phrases. No app/time proximity or keyword table
 * assigns a subject. Every candidate remains a substring of its own source row. */
function literalExcerptSubject(row:ActivityStorylineEvidence):{title:string;score:number;material?:true;objectPhrases:string[]}|undefined {
  const lines=(row.excerptLines??[]).filter(excerptSubjectLine),terms=new Map<string,{text:string;rows:Set<number>;score:number;dependent?:true}>();
  function add(text:string,index:number,bonus=0,dependent=false) {
    if((!subjectTitle(text)&&!dependent)||text.length>48||subjectFillers.has(text.toLowerCase())||subjectNorm(text)===subjectNorm(row.source))return;
    const han=(text.match(/\p{Script=Han}/gu)??[]).length,words=(text.match(/[A-Za-z]+/gu)??[]).length;
    if(han>10||(bonus===0&&han>0&&words>0)||(!dependent&&han<4&&words<2&&!/^[A-Z][A-Za-z0-9._-]{3,30}$/u.test(text)))return;
    if(/(?:显著|高于|低于|多于|少于|等于|导致|发生|已经|正在|可以|需要|必须|应该|如果|假设|使用)|^(?:\d|恢复|启动|停止|切换|设|取|令|对|从|在|把|给|用|以|由|每|各|与|和|及|的|两大|三大|这种|这类)|[的地得中内上前后时]$/u.test(text))return;
    const key=subjectNorm(text),prior=terms.get(key),line=lines[index];
    const at=line.indexOf(text),parenthetical=/[（(][^）)]*$/u.test(line.slice(0,at));
    const score=Math.min(16,han+words*2)+bonus+(at<=3?5:0)-(parenthetical?6:0);
    if(prior){prior.rows.add(index);prior.score=Math.max(prior.score,score);}else terms.set(key,{text,rows:new Set([index]),score,...(dependent?{dependent:true as const}:{})});
  }
  for(const [index,line] of lines.entries()) {
    for(const title of line.matchAll(/《([^》]{3,48})》/gu))add(title[1],index,20);
    for(const named of line.matchAll(new RegExp(namedSettingObject.source,'gu')))add(named[0],index,16);
    if(namedSettingObject.test(line))for(const setting of line.matchAll(/(?:旧|新)?(?:授权|权限|设置|参数|选项|开关|账户|模式)/gu))add(setting[0],index,0,true);
    const tokens=[...subjectWords.segment(line)];
    for(let i=0;i<tokens.length;i++) {
      const first=tokens[i];if(!first.isWordLike||subjectFillers.has(first.segment.toLowerCase()))continue;
      for(let j=i;j<tokens.length&&j<i+7;j++) {
        const token=tokens[j],word=token.segment.toLowerCase();
        if(!token.isWordLike){if(/^ +$/u.test(token.segment))continue;break;}
        if(subjectFillers.has(word)&&!subjectConnectors.has(word))break;
        if(subjectConnectors.has(word))continue;
        const text=line.slice(first.index,token.index+token.segment.length);
        if(text.length>48)break;
        add(text,index);
      }
    }
  }
  if(row.excerptLabel?.startsWith('本屏可见 · '))for(const text of row.excerptLabel.slice('本屏可见 · '.length).split(' / ')) {
    const index=lines.findIndex(line=>line.includes(text));if(index>=0)add(text,index,12);
  }
  const choices=[...terms.values()].map(term=>({...term,score:term.score+(term.rows.size-1)*12}))
    .sort((a,b)=>Number(!!a.dependent)-Number(!!b.dependent)||b.score-a.score||b.text.length-a.text.length);
  const chosen:typeof choices=[];
  for(const term of choices) {
    if(chosen.some(prior=>subjectNorm(prior.text).includes(subjectNorm(term.text))||subjectNorm(term.text).includes(subjectNorm(prior.text))))continue;
    if(!chosen.length&&term.dependent)continue;
    if(chosen.length&&!term.dependent&&term.score<chosen[0].score-4)continue;
    if(chosen.length&&!term.dependent&&![...term.rows].some(index=>chosen.every(prior=>!prior.rows.has(index))))continue;
    chosen.push(term);if(chosen.length===2)break;
  }
  if(!chosen.length)return;
  return {title:chosen.map(term=>term.text).join(' / '),score:chosen[0].score+(chosen.some(term=>term.dependent)?16:0),objectPhrases:choices.slice(0,32).map(term=>term.text),
    ...(lines.some(line=>[...line.matchAll(/《([^》]{3,48})》/gu)].some(match=>chosen.some(term=>term.text===match[1])))?{material:true as const}:{})};
}

/** Shared immediate read-side fallback and model-result selection. References
 * retain their complete original ID, including a projected frame's @clock.
 * Output is display organization only: no task, duration, or completion. */
export function recentExcerptSubjects(stories:ActivityStorylines,range:DayReadingRange,proposals:readonly ExcerptSubject[]=[]):ExcerptSubject[] {
  const rows=stories.goals.filter(goal=>goal.evidenceKind==='screen-text').flatMap(goal=>goal.segments.flatMap(segment=>segment.evidence))
    .filter(row=>Date.parse(row.at)>=range.from&&Date.parse(row.at)<=range.to&&row.excerptLines?.some(excerptSubjectLine));
  return selectExcerptSubjects(rows,proposals);
}

/** Select already windowed screen excerpts. This performs no time aggregation;
 * callers can share one day index and pass independent observed buckets. */
export function selectExcerptSubjects(input:readonly ActivityStorylineEvidence[],proposals:readonly ExcerptSubject[]=[]):ExcerptSubject[] {
  const rows=input.filter(row=>typeof row.id==='string'&&!!row.id.trim()&&row.id.length<=256&&!/[\p{Cc}\s]/u.test(row.id)&&
    Number.isFinite(Date.parse(row.at))&&typeof row.source==='string'&&validReadingDocument(row.source)&&!isPrivateVisibleText(row.source)&&
    row.origin!=='ai-session'&&row.basis!=='ai-question'&&row.basis!=='ai-reply'&&
    Array.isArray(row.excerptLines)&&row.excerptLines.length>=1&&row.excerptLines.length<=4&&
    row.excerptLines.every(line=>typeof line==='string'&&validReadingDocument(line)&&!isPrivateVisibleText(line)&&!excerptToolLog.test(line)&&!isReportedActivity(line))&&row.excerptLines.some(excerptSubjectLine));
  const byId=new Map(rows.map(row=>[row.id,row])),candidates:{title:string;evidenceIds:string[];score:number;latest:number;material?:true}[]=[];
  const literal=new Map(rows.map(row=>[row.id,literalExcerptSubject(row)]));
  function completeObject(title:string,ids:readonly string[]) {
    // Recover a complete literal noun when an existing short object is only its
    // suffix. This cannot append a predicate or borrow another record's prefix.
    const expansions=ids.flatMap(id=>literal.get(id)?.objectPhrases.flatMap(text=>{
      if(text===title||!text.endsWith(title)||text.length-title.length>8)return [];
      const complete=byId.get(id)!.excerptLines!.some(line=>excerptSubjectLine(line)&&line.includes(text)&&/[。！？.!?]$/u.test(line.trim()));
      return complete?[text]:[];
    })??[]).filter(text=>ids.every(id=>byId.get(id)!.excerptLines!.some(line=>excerptSubjectLine(line)&&line.includes(text)))).sort((a,b)=>b.length-a.length);
    return expansions[0]??title;
  }
  for(const proposal of proposals) {
    if(!subjectTitle(proposal.title)||!Array.isArray(proposal.evidenceIds)||!proposal.evidenceIds.length||proposal.evidenceIds.length>32||
        new Set(proposal.evidenceIds).size!==proposal.evidenceIds.length||!proposal.evidenceIds.every(id=>byId.has(id)))continue;
    candidates.push({...proposal,title:completeObject(proposal.title,proposal.evidenceIds),score:120,latest:Math.max(...proposal.evidenceIds.map(id=>Date.parse(byId.get(id)!.at)))});
  }
  for(const row of rows) {
    const candidate=literal.get(row.id);if(candidate)candidates.push({...candidate,title:completeObject(candidate.title,[row.id]),evidenceIds:[row.id],latest:Date.parse(row.at)});
  }
  const chosen:typeof candidates=[],sources=new Set<string>();
  const newestBySource=new Map<string,number>();
  for(const candidate of candidates)if(candidate.score<120)for(const id of candidate.evidenceIds) {
    const source=byId.get(id)!.source;newestBySource.set(source,Math.max(newestBySource.get(source)??-Infinity,candidate.latest));
  }
  const freshness=(candidate:typeof candidates[number])=>candidate.evidenceIds.some(id=>candidate.latest>=(newestBySource.get(byId.get(id)!.source)??candidate.latest)-15*60_000)?1:0;
  // A useful current object in the same source takes precedence over a more
  // ornate old name. Accepted upstream subjects take priority within that layer.
  const ranked=candidates.sort((a,b)=>freshness(b)-freshness(a)||Number(b.score>=120)-Number(a.score>=120)||b.score-a.score||b.latest-a.latest);
  function duplicate(candidate:typeof candidates[number]) {
    const parts=candidate.title.split(/ \/ | · /u).map(subjectNorm).filter(part=>part.length>=4);
    return chosen.some(prior=>prior.evidenceIds.some(id=>candidate.evidenceIds.includes(id))||
      prior.title.split(/ \/ | · /u).map(subjectNorm).some(first=>parts.some(second=>first===second||
        (first.length>=4&&second.includes(first))||(second.length>=4&&first.includes(second)))));
  }
  // Diversify already qualified objects; app identity never creates a subject.
  for(const candidate of ranked) {
    const names=candidate.evidenceIds.map(id=>byId.get(id)!.source);
    if(names.every(source=>sources.has(source))||duplicate(candidate))continue;
    chosen.push(candidate);names.forEach(source=>sources.add(source));if(chosen.length===3)break;
  }
  for(const candidate of ranked) {
    if(chosen.length===3)break;
    // Additional objects in one app need an attested material title or an
    // upstream accepted subject; weak phrases alone do not fill preview slots.
    if((candidate.score>=120||candidate.material)&&!duplicate(candidate))chosen.push(candidate);
  }
  return chosen.sort((a,b)=>b.latest-a.latest).map(({title,evidenceIds})=>({title,evidenceIds}));
}
