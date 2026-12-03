import type { ActivityStoryline, ActivityStorylines, ActivityStorylineSegment, ActivityStorylineEvidence, FocusReview, ReviewSegment } from './focus-review.ts';
import {isPrivateVisibleText} from './visible-topic.ts';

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
  if (row.basis === 'observed-material') return row.origin !== 'ai-session' && /^查看《[^》]+》[。.]?$/u.test(row.description.trim());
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
      }).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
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
      let title = row.description.slice('窗口标题 · '.length).trim();
      for (const separator of [' — ',' – ',' - ']) {
        const suffix = separator + row.source;
        if (title.endsWith(suffix)) title = title.slice(0,-suffix.length).trim();
      }
      if (title.length < 4 || genericCaption.test(title) || fileDialogCaption.test(title) || isPrivateVisibleText(title)) return [];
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
