import ActivityAttribution from './ActivityAttribution';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { readableAiSession, type RecorderControls } from './ForegroundRecord';
import type { Task } from '../../contracts/daily-overview';
import type { AiSession, FocusReview, ReviewObservation } from '../../contracts/focus-review';
import { groupAiConversations, conversationSessionOnDay, type AiConversation } from '../../contracts/ai-conversations';
import { checkpointSourceLabel, PAPER_READER } from '../../contracts/screen-checkpoint';
import ActivityOverview from './ActivityOverview';
import { onlyPartialObservation } from './activity-content';
import { formatActivityDuration, intervalPixels, minimumBarWidth } from './timeline-scale';
import {isCaptureGapReason} from '../../contracts/foreground-recorder';
import CaptureCoverage, {type LiveCaptureGap} from './CaptureCoverage';
export {formatActivityDuration} from './timeline-scale';
import { observedScreenTopic } from '../../contracts/visible-topic';
import ActivityStorylines from './ActivityStorylines';
import './activity-timeline.css';

type AiRunIdentity = Pick<AiSession, 'appName' | 'runId' | 'from'>;
export type RevealAiRecord = AiRunIdentity & {request:number; opener?:HTMLButtonElement};
function sameRun(session:AiSession, identity:AiRunIdentity) {
  return session.appName === identity.appName && session.runId === identity.runId && session.from === identity.from;
}
function hasRun(turn:AiConversation['turns'][number], runId:string) {
  return turn.sourceRunIds?.includes(runId) || turn.sourceRunId === runId;
}
function rowForRun(rows:TimelineTrack[], identity:AiRunIdentity) {
  return rows.find(row => row.conversation?.appName === identity.appName &&
    row.conversation.turns.some(turn => hasRun(turn,identity.runId)));
}

interface Props {
  review: FocusReview | null;
  historical?: boolean;
  recorder?: RecorderControls;
  tasks?: readonly Pick<Task, 'id' | 'title'>[];
  revealApp?: { name: string; request: number } | null;
  revealAi?: RevealAiRecord | null;
  error?: string;
  onRetry?: () => void;
  onAttributionChange?: () => void;
}

export type TimelineEntry = { id: string; kind: 'focus' | 'app' | 'ai' | 'observation'; start: number; end: number; seconds: number; detail: string; source?: string; pageTitle?:string; observation?:ReviewObservation; observationGroup?: string; taskId?: string | null };
type Entry = TimelineEntry;
export type TimelineTrack = { id: string; name: string; kind: 'focus' | 'app' | 'ai'; entries: Entry[]; seconds: number; conversation?: AiConversation; summary?:string };
type Track = TimelineTrack;
const aiLabels = {running:"In progress", finished:"Ended", interrupted:"Interrupted"};
const measureLabels = {focus:"Timer", app:"Foreground", ai:"AI activity"} as const;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const shownTracks = 5;
// The recorder normally revisits a stable page every 45 seconds. Use close samples only to
// show the first-to-last observation window; it never contributes to measured foreground time.
const observationGap = 60_000;
const colors = ['#4b78c4', '#8472bb', '#7189c9', '#9e7fc3', '#5978b5', '#8272aa', '#786bb1', '#9a7ba5'];
const endLabels = {running:"Timing", stopped:"Ended early", expired:"Expired", unobserved:"Last confirmed time", continued:"Continued the next day"};

function dayBounds(date: string, zone: string) {
  const calendar = new Intl.DateTimeFormat('sv-SE', {timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit'});
  // Find the first actual instant of each local date, including days with offset changes.
  function startOf(utcDate: number) {
    const label = new Date(utcDate).toISOString().slice(0, 10);
    let before = utcDate - DAY * 2, after = utcDate + DAY * 2;
    while (after - before > 1) {
      const mid = Math.floor((before + after) / 2);
      if (calendar.format(mid) < label) before = mid;
      else after = mid;
    }
    return after;
  }
  const midnight = Date.parse(date + 'T00:00:00Z');
  return {begin:startOf(midnight), end:startOf(midnight + DAY)};
}

function buildTracks(review: FocusReview, day: ReturnType<typeof dayBounds>) {
  const tracks = new Map<string, Track>();
  function add(id: string, name: string, kind: Track['kind'], entry: Entry) {
    if (!Number.isFinite(entry.start) || !Number.isFinite(entry.end) || entry.end < entry.start ||
        entry.start >= day.end || entry.end < day.begin || (entry.end === day.begin && entry.start < day.begin)) return;
    entry.start = Math.max(day.begin, entry.start);
    entry.end = Math.min(day.end, entry.end);
    entry.seconds = Math.min(entry.seconds, (entry.end - entry.start) / 1000);
    const track: Track = tracks.get(id) ?? {id, name, kind, entries:[], seconds:0};
    track.entries.push(entry);
    track.seconds += entry.seconds;
    tracks.set(id, track);
  }
  for (const [i, segment] of review.sessions.entries()) {
    add('task:' + segment.taskId, segment.title, 'focus', {id:'f' + segment.from + ':' + i, kind:'focus',
      start:Date.parse(segment.from), end:Date.parse(segment.to), seconds:(Date.parse(segment.to) - Date.parse(segment.from)) / 1000, detail:endLabels[segment.end]});
  }
  for (const [i, segment] of (review.appSessions ?? []).entries()) {
    const name = segment.appName.trim();
    add('app:' + name, name || "Unknown app", 'app', {id:'a' + segment.from + ':' + i, kind:'app',
      start:Date.parse(segment.from), end:Date.parse(segment.to), seconds:segment.seconds, detail:"Foreground session"});
  }
  const aiSessions = (review.aiSessions ?? []).filter(s => Date.parse(s.from) < day.end &&
    (Date.parse(s.to) > day.begin || Date.parse(s.from) === day.begin));
  for (const chat of groupAiConversations(aiSessions,{date:review.date,timezone:review.timezone})) {
    const id = 'ai:' + chat.key, name = chat.appName + ' · ' + chat.title;
    if (chat.linked) {
      add(id, name, 'ai', {id, kind:'ai', start:chat.from, end:chat.to, seconds:chat.activeSeconds, detail:aiLabels[chat.state]});
    } else {
      for (const window of chat.windows) add(id, name, 'ai', {id:id + ':' + window.from, kind:'ai', start:window.from, end:window.to,
        seconds:(window.to - window.from)/1000, detail:aiLabels[chat.state]});
    }
    const track = tracks.get(id);
    if (track) { track.conversation = chat; track.summary = review.aiConversationSummaries?.[chat.key]; }
  }
  // A confirmed capture gap breaks the observation window even if the same app returns.
  const foreground = [
    ...(review.appSessions ?? []).map(s => ({name:s.appName.trim(), from:Date.parse(s.from), to:Date.parse(s.to)})),
    ...(review.captureGaps ?? []).map(s => ({name:null, from:Date.parse(s.from), to:Date.parse(s.to)})),
  ].sort((a,b) => a.from - b.from);
  const observations = review.observations.map(o => ({o, at:Date.parse(o.at)})).filter(({at}) => at >= day.begin && at < day.end)
    .sort((a,b) => a.at - b.at);
  let previous: {at:number; name:string; group:string; task?:string | null} | undefined;
  let spanIndex = 0;
  for (const {o, at} of observations) {
    const name = o.appName?.trim();
    let group = o.id;
    if (o.source === 'automatic' && name) {
      if (previous && previous.name === name && previous.task === o.taskId && at - previous.at <= observationGap) {
        while (spanIndex < foreground.length && foreground[spanIndex].to <= previous.at) spanIndex++;
        let interrupted = false;
        for (let j = spanIndex; j < foreground.length && foreground[j].from < at; j++) {
          if (foreground[j].to > previous.at && foreground[j].name !== name) { interrupted = true; break; }
        }
        if (!interrupted) group = previous.group;
      }
      previous = {at, name, group, task:o.taskId};
    } else previous = undefined;
    add(name ? 'app:' + name : 'observations', name || "Screen observation", 'app', {id:'o' + o.id, kind:'observation',
      start:at, end:at, seconds:0, observation:o, pageTitle:o.pageTitle, observationGroup:group, detail:o.summary, source:checkpointSourceLabel(o.source), taskId:o.taskId});
  }
  const rows = [...tracks.values()];
  for (const row of rows) row.entries.sort((a,b) => a.start - b.start || a.id.localeCompare(b.id));
  rows.sort((a,b) => Number(b.kind === 'focus') - Number(a.kind === 'focus') || b.seconds - a.seconds ||
    b.entries.length - a.entries.length || a.name.localeCompare(b.name, 'zh'));
  return rows;
}

function observationRanges(entries: Entry[]) {
  const ranges = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = entry.observationGroup!;
    const range = ranges.get(key);
    if (range) range.push(entry);
    else ranges.set(key, [entry]);
  }
  return [...ranges.values()];
}

type Mark = {entries:Entry[]; from:number; to:number; left:number; right:number};
type MarkGroup = {marks:Mark[]; left:number; right:number};

// Single observations have timestamp badges. Durations keep their measured width.
function placeMarks(ranges: Entry[][], start: number, span: number, plotWidth: number) {
  const layout: Mark[] = [];
  for (const entries of ranges) {
    const from = entries[0].start, to = entries.at(-1)!.end;
    const clippedFrom = Math.max(from, start), clippedTo = Math.min(to, start + span);
    if (clippedTo < clippedFrom || (clippedTo === clippedFrom && from !== to)) continue;
    const natural = intervalPixels(from,to,start,start + span,plotWidth);
    const badge = entries[0].kind === 'observation' && from === to;
    if (!badge && natural < minimumBarWidth) continue;
    const width = badge ? Math.min(48,plotWidth) : natural;
    const left = Math.max(0, Math.min(plotWidth - width, plotWidth * (clippedFrom - start) / span - (width - natural) / 2));
    layout.push({entries, from, to, left, right:left + width});
  }
  const groups: MarkGroup[] = [];
  for (const mark of layout.sort((a,b) => a.left - b.left || a.from - b.from)) {
    const {left, right} = mark;
    const previous = groups.at(-1);
    if (previous && left < previous.right - .01) {
      previous.marks.push(mark);
      previous.left = Math.min(previous.left, left);
      previous.right = Math.max(previous.right, right);
    } else groups.push({marks:[mark],left,right});
  }
  return groups;
}

function trackColors(rows: Track[]) {
  const result = new Map<string, string>();
  const apps = rows.filter(row => row.kind === 'app').map(row => row.id).sort();
  const remaining = new Set(colors);
  for (const [index, id] of apps.entries()) {
    const seed = [...id].reduce((sum, char) => sum + char.codePointAt(0)!, 0);
    let slot = seed % colors.length;
    if (remaining.size) {
      while (!remaining.has(colors[slot])) slot = (slot + 1) % colors.length;
      result.set(id, colors[slot]);
      remaining.delete(colors[slot]);
    } else result.set(id, 'hsl(' + (210 + Math.round(index * 23.5) % 70) + ' 43% 48%)');
  }
  return result;
}

function Chart({review, tasks, revealApp, revealAi, handledAi, handled, historical, recording, liveGap, aiStatusUnconfirmed, onAttributionChange}: {
  recording?: boolean; liveGap?: LiveCaptureGap; aiStatusUnconfirmed?:boolean;
  onAttributionChange?: () => void;
  review: FocusReview; tasks?: Props['tasks']; historical?: boolean; revealApp?: Props['revealApp']; handled: RefObject<Props['revealApp']>;
  revealAi?: Props['revealAi']; handledAi: RefObject<Props['revealAi']>;
}) {
  const day = useMemo(() => dayBounds(review.date, review.timezone), [review.date, review.timezone]);
  const rows = useMemo(() => buildTracks(review, day), [review, day]);
  const palette = useMemo(() => trackColors(rows), [rows]);
  const clock = useMemo(() => new Intl.DateTimeFormat('en-US', {timeZone:review.timezone, hour:'2-digit',
    minute:'2-digit', hourCycle:'h23'}), [review.timezone]);
  const exact = useMemo(() => new Intl.DateTimeFormat('en-US', {timeZone:review.timezone, hour:'2-digit',
    minute:'2-digit', second:'2-digit', hourCycle:'h23'}), [review.timezone]);
  const subsecond = useMemo(() => new Intl.DateTimeFormat('en-US', {timeZone:review.timezone, hour:'2-digit',
    minute:'2-digit', second:'2-digit', fractionalSecondDigits:3, hourCycle:'h23'}), [review.timezone]);
  const [view, setView] = useState<'stories' | 'overview' | 'detailed'>('stories');
  const detailed = view === 'detailed';
  const [all, setAll] = useState(false);
  const [zoom, setZoom] = useState<{from:number; to:number} | null>(null);
  const resetZoom = useRef<HTMLButtonElement | null>(null);
  const [limit, setLimit] = useState(12);
  const [selection, setSelection] = useState<{rowId:string; ids?:string[]; excerpts?:boolean; range?:{start:number;end:number}; heading?:string; turnId?:string; aiRecord?:AiRunIdentity} | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const ruler = useRef<HTMLDivElement | null>(null);
  const [plotWidth, setPlotWidth] = useState(360);
  const detailsId = useId();
  useEffect(() => {
    if (!revealApp || (handled.current?.request === revealApp.request && handled.current.name === revealApp.name)) return;
    const index = rows.findIndex(row => row.id === 'app:' + revealApp.name.trim());
    if (index < 0) return;
    handled.current = revealApp;
    setView(current => current === 'detailed' ? current : 'overview');
    setZoom(null);
    opener.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    setAll(true);
    setLimit(12);
    setSelection({rowId:rows[index].id});
  }, [revealApp, rows, handled]);
  useEffect(() => {
    if (!revealAi || handledAi.current === revealAi) return;
    const row = rowForRun(rows,revealAi);
    const turn = row?.conversation?.turns.find(turn => hasRun(turn,revealAi.runId));
    if (!row || !turn) return;
    handledAi.current = revealAi;
    opener.current = revealAi.opener ?? (document.activeElement instanceof HTMLButtonElement ? document.activeElement : null);
    setView(current => current === 'stories' ? 'overview' : current);
    setLimit(12);
    setSelection({rowId:row.id, turnId:turn.id, excerpts:true,
      aiRecord:{appName:revealAi.appName,runId:revealAi.runId,from:revealAi.from}});
  }, [revealAi, rows, handledAi]);
  useEffect(() => { if (selection) detailHeading.current?.focus(); }, [selection]);
  useEffect(() => { if (zoom) resetZoom.current?.focus({preventScroll:true}); }, [zoom]);
  const selectedSource = selection?.aiRecord ? review.aiSessions?.find(session => sameRun(session,selection.aiRecord!)) : undefined;
  const selectedAi = selectedSource && conversationSessionOnDay(selectedSource,review);
  const aiRun = selectedAi && !readableAiSession(selectedAi) ? selectedAi : undefined;
  const missingNotice = selection?.aiRecord && !selectedAi && <p role="status" className="activity-range-note">
    这条 AI 记录已不在当前数据中，请重新选择。<button type="button" className="activity-more" onClick={close}>Hide details</button>
  </p>;
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!hasRows || !ruler.current) return;
    const node = ruler.current;
    function measure() {
      const width = node.getBoundingClientRect().width;
      if (width > 0) setPlotWidth(width);
    }
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasRows, view]);
  const gaps = review.captureGaps ?? [];
  const gapTime = (iso:string) => Date.parse(iso) >= day.end ? '24:00:00' : exact.format(Math.max(day.begin,Date.parse(iso)));
  const hasReader = rows.some(row=>row.name === PAPER_READER);
  const coverage = (liveGap || gaps.length > 0) && <CaptureCoverage live={liveGap} gaps={gaps} time={gapTime} hasReader={hasReader}/>;
  const hasStories = !!(review.storylines?.goals.length || review.storylines?.unknownCount);
  if (!hasRows && !hasStories) {
    if (coverage || recording) return <>{missingNotice}{coverage}<p className="activity-empty">{coverage ? '这一天尚无可回看的活动内容。' : '记录已开启，正在等待第一条活动。'}</p></>;
    return <>{missingNotice}<p className="activity-empty">{historical ? '这一天没有活动记录。' : '今天还没有活动记录。开启记录或开始一次专注计时后，时间轴会出现在这里。'}</p></>;
  }
  function switchView(next: typeof view) {
    setView(next);
    setSelection(null);
  }
  const modes = hasRows && <div className="timeline-mode" role="group" aria-label="Timeline view">
    <button type="button" aria-pressed={view === 'stories'} onClick={()=>switchView('stories')}>By topic</button>
    <button type="button" aria-pressed={view === 'overview'} onClick={()=>switchView('overview')}>By app</button>
    <button type="button" aria-pressed={detailed} onClick={()=>switchView('detailed')}>Detailed tracks</button>
  </div>;
  const captureNotice = coverage || (!!review.aiSessions?.length && !rows.some(row => row.entries.some(entry => entry.kind === 'app' || entry.observation?.source === 'automatic')) &&
    <p className="activity-range-note">这一天尚无自动记录的前台活动。AI 可在后台运行，无法据此判断当时查看的内容。</p>);
  if (view === 'stories' || !hasRows) return <>
    {missingNotice}<ActivityStorylines views={modes} date={review.date} storylines={review.storylines ?? {goals:[],unknownCount:0}} timezone={review.timezone}
      sessions={review.sessions} captureGaps={review.captureGaps}/>{captureNotice}
  </>;

  let earliest = day.end, latest = day.begin;
  for (const row of rows) for (const entry of row.entries) {
    earliest = Math.min(earliest, entry.start);
    latest = Math.max(latest, entry.end);
  }
  const ai = rows.filter(row => row.kind === 'ai');
  const range = latest - earliest;
  const unit = range > 30 * 60_000 ? HOUR : range > 5 * 60_000 ? 5 * 60_000 : range > 90_000 ? 60_000 : range > 30_000 ? 15_000 : 5_000;
  const minimum = Math.max(20_000, unit);
  const start = zoom?.from ?? Math.min(day.end - minimum, day.begin + Math.floor((earliest - day.begin) / unit) * unit);
  const end = zoom?.to ?? Math.min(day.end, Math.max(start + minimum, day.begin + Math.ceil((latest - day.begin) / unit) * unit));
  const span = end - start;
  const percent = (at: number) => 100 * (at - start) / span;
  const time = (at: number, seconds = span <= 5 * 60_000) => at === day.end ? (seconds ? '24:00:00' : '24:00') : (seconds ? exact : clock).format(at);
  const newest = [...ai].sort((a,b) => b.entries.at(-1)!.end - a.entries.at(-1)!.end);
  const lead = [rows.find(row => row.kind === 'focus'), rows.find(row => row.kind === 'app'),
    newest.find(row => row.entries.at(-1)?.detail === aiLabels.running) ?? newest[0]].filter((row): row is Track => !!row);
  const ordered = ai.length ? [...new Set([...lead, ...rows])] : rows;
  const visibleRows = all ? ordered : ordered.slice(0, shownTracks);
  const plots = visibleRows.map(row => {
    const spans = row.entries.filter(e => e.kind !== 'observation');
    const observations = row.entries.filter(e => e.kind === 'observation');
    const ranges = observationRanges(observations.filter(e=>!onlyPartialObservation(e)));
    const instants = ranges.filter(r => r[0].start === r.at(-1)!.end);
    const windows = ranges.filter(r => r[0].start !== r.at(-1)!.end);
    return {row, spans, observations, durations:placeMarks(spans.map(e => [e]), start, span, plotWidth),
      evidence:placeMarks(windows, start, span, plotWidth), stamps:placeMarks(instants, start, span, plotWidth)};
  });
  const hiddenShortSpans = plots.some(p => p.spans.some(e => e.end > start && e.start < end && e.end > e.start &&
    intervalPixels(e.start,e.end,start,end,plotWidth) < minimumBarWidth));
  const current = selection?.aiRecord
    ? selectedAi && rowForRun(rows,selection.aiRecord)
    : rows.find(row => row.id === selection?.rowId);
  const selectedIds = selection?.ids && new Set(selection.ids);
  const details = current?.entries.filter(entry => !selectedIds || selectedIds.has(entry.id)).map(entry => {
    if (!selection?.range || entry.kind !== 'app') return entry;
    const {start,end}=selection.range;
    return {...entry,start,end,seconds:Math.min(entry.seconds,(end-start)/1000)};
  }) ?? [];
  const partialSamples = details.filter(onlyPartialObservation);
  const visibleDetails = partialSamples.length ? details.filter(e => !onlyPartialObservation(e)) : details;
  const selectedRanges = selection?.ids ? observationRanges(visibleDetails.filter(e => e.kind === 'observation')) : [];
  const selectedTurn = current?.conversation?.turns.find(turn => selection?.aiRecord
    ? hasRun(turn,selection.aiRecord.runId) : turn.id === selection?.turnId);
  const selectedFrom = (selectedAi ? Date.parse(selectedAi.from) : selectedTurn?.from) ?? (details.length ? Math.min(...details.map(e => e.start)) : 0);
  const selectedTo = (selectedAi ? Date.parse(selectedAi.to) : selectedTurn?.to) ?? (details.length ? Math.max(...details.map(e => e.end)) : 0);
  const zoomLength = Math.max(20_000, (selectedTo - selectedFrom) * 1.5);
  const selectedChat = current?.conversation;
  const directTurn = selectedAi && selectedTurn ? {...selectedTurn,
    from:Date.parse(selectedAi.from),to:Date.parse(selectedAi.to),state:selectedAi.state,
    userExcerpt:selectedAi.userExcerpt,assistantExcerpt:selectedAi.assistantExcerpt,turnSummary:selectedAi.turnSummary,
    taskId:selectedAi.taskId,taskTitle:selectedAi.taskTitle,attribution:selectedAi.attribution,sourceRunId:selectedAi.runId,
  } : undefined;
  const selectedTurns = selection?.aiRecord ? (directTurn ? [directTurn] : [])
    : selectedChat?.turns.filter(t => !selection?.turnId || t.id === selection.turnId) ?? [];
  const showConversation = !aiRun && selectedChat && (selectedChat.linked || !!selection?.turnId || (!!onAttributionChange && selectedChat.turns.length === 1));
  const detailTitle = selectedAi
    ? selectedAi.appName + (aiRun ? " · AI runtime" : " · Conversation excerpt")
    : selection?.heading ?? current?.name;
  let detailScope = details.length + " records";
  if (showConversation) detailScope = selectedTurn
    ? "View turn " + (selectedChat!.turns.indexOf(selectedTurn) + 1) + " turn"
    : selectedTurns.length + " turns";
  const observedWindows = selectedRanges.filter(entries => entries[0].start < entries.at(-1)!.end);
  const singleSamples = selectedRanges.length > observedWindows.length;
  // Include a little context on either side of the selection. All parallel rows
  // share the magnified scale and keep their original timestamps and daily totals.
  function zoomToRange(from:number,to:number) {
    const zoomLength = Math.max(20_000,(to-from)*1.5);
    const left = Math.max(day.begin, Math.min(day.end - zoomLength, Math.floor((from + to - zoomLength) / 2)));
    setZoom({from:left, to:left + zoomLength});
  }
  function select(button: HTMLButtonElement, rowId: string, entries?: Entry[], excerpts = false, range?:{start:number;end:number}, heading?:string, turnId?:string) {
    opener.current = button;
    if (zoom) {
      const turn = turnId && rows.find(row=>row.id===rowId)?.conversation?.turns.find(t=>t.id===turnId);
      const at = turn ? turn.from : range?.start ?? entries?.[0]?.start;
      if (at !== undefined && (at < zoom.from || at > zoom.to)) setZoom(null);
    }
    setLimit(12);
    setSelection({rowId, excerpts, range, heading, turnId, ids:entries?.map(e => e.id)});
  }
  function close() {
    setSelection(null);
    opener.current?.focus({preventScroll:true});
  }
  function renderDetail(entry:Entry, partial=false) {
    const task = entry.taskId && tasks?.find(t=>t.id===entry.taskId);
    const fine = entry.end > entry.start && entry.end - entry.start < 1000;
    const topic = entry.observation && observedScreenTopic(entry.observation);
    const canZoom = !zoom && entry.end > entry.start && Math.max(20_000,(entry.end-entry.start)*1.5) < span &&
      (entry.start !== selectedFrom || entry.end !== selectedTo);
    return <li key={entry.id}>
      <time dateTime={new Date(entry.start).toISOString()}>{fine ? subsecond.format(entry.start) : time(entry.start,true)}
        {entry.kind !== 'observation' && '–' + (fine ? subsecond.format(entry.end) : time(entry.end,true))}</time>
      <div>{entry.kind !== 'observation' && <strong>{measureLabels[entry.kind]} {formatActivityDuration(entry.seconds)} · </strong>}
        {!partial && (topic === undefined ? entry.detail : topic ? "Screen text · " + topic : "Topic unidentified")}
        {entry.kind === 'observation' && <small>{entry.source}{task ? ' · ' + task.title : ''}</small>}
        {canZoom && <button type="button" className="activity-more" aria-label={"Zoom in "+time(entry.start,true)+" sessions"}
          onClick={()=>zoomToRange(entry.start,entry.end)}>Zoom in</button>}
        {entry.observation && onAttributionChange && tasks && <ActivityAttribution target={{kind:'checkpoint',id:entry.observation.id}} tasks={tasks}
          taskId={entry.taskId} attribution={entry.observation.attribution} onChange={onAttributionChange}/>}</div>
    </li>;
  }
  return <>
    {missingNotice}
    {ai.length > 0 && <p className="activity-range-note">AI 运行时间包含后台生成。前台时长单独统计。</p>}
    {captureNotice}
    {modes}
    {detailed && <div className="activity-legend">
      <span><i className="activity-key-focus" />Task timer</span><span><i className="activity-key-app" />Foreground apps</span>
      {ai.length > 0 && <span><i className="activity-key-ai" />Concurrent AI activity</span>}
      {review.observations.length > 0 && <span><i className="activity-key-shot" />{hasReader ? "Page observation range" : "Screenshot observation range"}</span>}
      <span className="activity-latest-label"><i/>Latest record <time dateTime={new Date(latest).toISOString()}>{time(latest)}</time></span>
    </div>}
    {zoom && <div className="activity-zoom"><span>Timeline selection {time(start,true)}–{time(end,true)} · 行内时长为全天累计</span>
      <button className="activity-more" ref={resetZoom} onClick={() => { setZoom(null); detailHeading.current?.focus({preventScroll:true}); }}>Back to full day</button></div>}
    {detailed ? <><div className="activity-grid">
      <span className="activity-axis-heading">Time</span>
      <div className="activity-axis" ref={ruler} aria-label="Time scale">
        {(plotWidth < 180 ? [0,1] : plotWidth < 400 ? [0,.5,1] : [0,.25,.5,.75,1]).map(fraction => <span key={fraction} style={{left:(100 * fraction) + '%'}}>{time(start + fraction * span)}</span>)}
      </div>
      {plots.map(({row, spans:spanEntries, observations:points, durations, evidence, stamps}) => {
        const chat = row.conversation;
        const measure = measureLabels[row.kind];
        const color = row.kind === 'ai' ? '#526ec6' : row.kind === 'focus' ? '#6a68bd' : palette.get(row.id);
        const trackStyle = {'--activity-color':color} as CSSProperties;
        const hasMarks = !!(durations.length || evidence.length || stamps.length);
        const lastVisible = !hasMarks && row.entries.filter(e=>e.end>=start && e.start<=end).at(-1);
        return <div className="activity-row" key={row.id} style={trackStyle}>
          <button type="button" className="activity-name" aria-label={"View " + row.name + " all records"} aria-controls={detailsId}
            onClick={e => select(e.currentTarget, row.id)}>
            <strong className={chat?.linked ? 'activity-chat-title' : undefined} title={row.name}>{row.name}</strong>
            <small className="activity-row-metrics">
              {chat?.linked && <span>{chat.turns.length} 轮 · </span>}
              {spanEntries.length > 0 && <span>{measure} {formatActivityDuration(row.seconds)}</span>}
              {row.kind === 'ai' && <span> · {row.entries.at(-1)?.detail}</span>}
              {spanEntries.length > 0 && points.length > 0 && <span className="activity-metric-divider"> · </span>}
              {points.length > 0 && <span>{points.length} observations</span>}
            </small>
          </button>
          <div className={'activity-track'+(lastVisible ? ' activity-track-text' : '')} style={{'--lanes':Number(durations.length > 0) + Number(evidence.length > 0) + Number(stamps.length > 0)} as CSSProperties} role="group" aria-label={row.name + " Time tracks"}>
            {lastVisible && <small className="activity-short-label">{lastVisible.start===lastVisible.end ? "samples" : "Recent sessions"} <time>{time(lastVisible.start,true)}{lastVisible.start!==lastVisible.end && '–'+time(lastVisible.end,true)}</time></small>}
            {hasMarks && latest >= start && latest <= end && <span className="activity-latest-line" style={{left:percent(latest) + '%'}} aria-hidden="true"/>}
            {[...durations, ...evidence, ...stamps].map(group => {
              const {marks, left, right} = group;
              const isEvidence = marks[0].entries[0].kind === 'observation';
              const entries = marks.flatMap(m => m.entries);
              const first = Math.min(...marks.map(m => m.from)), last = Math.max(...marks.map(m => m.to));
              const stamp = first === last;
              const showSeconds = !stamp && last - first < 60_000 || span <= 5 * 60_000;
              const when = time(first,showSeconds) + (stamp ? '' : '–' + time(last,showSeconds));
              const label = row.name + ' · ' + (isEvidence ? when + ' · ' + entries.length + (row.name === PAPER_READER ? " page records" : " screen observations") :
                measure + ' ' + when + ' · ' + formatActivityDuration(entries.reduce((sum,e) => sum + e.seconds, 0))) +
                (marks.length > 1 && !stamp ? ' · ' + marks.length + " groups" : '');
              const onlyBadges = isEvidence && marks.every(m => m.from === m.to);
              return <button type="button" className={'activity-span ' + (onlyBadges ? 'activity-badges' : isEvidence ? 'activity-evidence' : 'activity-duration')}
                key={entries[0].id} aria-label={label} title={label} aria-controls={detailsId}
                style={{'--lane':(isEvidence && durations.length ? 1 : 0) + (onlyBadges && evidence.length ? 1 : 0),
                  left:(100 * left / plotWidth) + '%', width:(100 * (right - left) / plotWidth) + '%'} as CSSProperties}
                onClick={e => select(e.currentTarget, row.id, row.kind === 'app' && !isEvidence
                  ? [...entries, ...points.filter(point => marks.some(mark => point.start >= mark.from && point.start <= mark.to))]
                  : entries)}>
                {chat?.linked ? <>
                  <i className="activity-chat-envelope" aria-hidden="true" />
                  {chat.windows.map(window => {
                    const wStart = Math.max(start,window.from), wEnd = Math.min(end,window.to);
                    if (wEnd < wStart || (wEnd === wStart && window.from !== window.to)) return null;
                    const firstVisible = Math.max(start,chat.from);
                    const visibleDuration = Math.min(end,chat.to) - firstVisible;
                    const px = intervalPixels(wStart,wEnd,start,end,plotWidth);
                    if (px < minimumBarWidth) return null;
                    const offset = visibleDuration ? Math.max(0, Math.min(right-left-px,(right-left)*(wStart-firstVisible)/visibleDuration)) : 0;
                    return <i className="activity-chat-active" aria-hidden="true" key={window.from}
                      style={{left:100*offset/(right-left)+'%',width:100*px/(right-left)+'%'}}/>;
                  })}
                </> : onlyBadges ? <i aria-hidden="true" className="activity-stamp">{entries.length === 1 ? time(first,false) : entries.length + " images"}</i> :
                  marks.map(mark => <i aria-hidden="true" key={mark.entries[0].id}
                    className={isEvidence ? 'activity-observed' : undefined}
                    style={{left:(100 * (mark.left - left) / (right - left)) + '%', width:(100 * (mark.right - mark.left) / (right - left)) + '%'}} />)}
              </button>;
            })}
          </div>
          {chat?.linked && <div className="activity-chat-summary"><button type="button" className="activity-more"
            aria-expanded={selection?.rowId === row.id && !!selection.excerpts} aria-controls={detailsId}
            onClick={e => selection?.rowId === row.id && selection.excerpts ? close() : select(e.currentTarget, row.id, undefined, true)}>
            {selection?.rowId === row.id && selection.excerpts ? "Hide excerpts" : "View excerpts"}
          </button></div>}
          {chat?.key.endsWith(':unlinked') && <div className="activity-chat-summary">只保留了活动时间，未找到可核对的对话来源。</div>}
        </div>;
      })}
    </div>
    {hiddenShortSpans && <p className="activity-scale-note">短时段收在各行名称的明细中，放大后可在图上查看。</p>}
    {rows.length > shownTracks && <button type="button" className="activity-more" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? "Collapse row" : "Show another " + (rows.length - shownTracks) + " rows"}</button>}
    </> : <ActivityOverview rows={rows} tasks={tasks} start={start} end={end} latest={latest} time={time} ruler={ruler} plotWidth={plotWidth}
        showRecent={!historical} duration={formatActivityDuration} select={select} detailsId={detailsId}/>}
    <div id={detailsId} className={details.length ? 'activity-details' : undefined}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}>
      {current && details.length > 0 && <>
        <header><h3 tabIndex={-1} ref={detailHeading}>{detailTitle}{!aiRun && <> · {detailScope}</>}</h3>
          <button type="button" className="activity-more" onClick={close}>Hide details</button></header>
        {!zoom && zoomLength < span && <button type="button" className="activity-more"
          onClick={()=>zoomToRange(selectedFrom,selectedTo)}>Zoom to session</button>}
        {observedWindows.slice(0,limit).map(entries => <p className="activity-range-note" key={entries[0].id}>
          Observation range {time(entries[0].start,true)}–{time(entries.at(-1)!.end,true)} · {entries.length} {current.name === PAPER_READER ? "page records" : "screenshots"}，仅表示首次至末次观察
        </p>)}
        {singleSamples && <p className="activity-range-note">{current.name === PAPER_READER ? '页码记录显示页面停留的时刻，阅读时长未知。' : '单次截图仅有采样时刻，持续时间未知。'}</p>}
        {selection?.aiRecord && aiStatusUnconfirmed && <p role="status" className="activity-range-note">最新状态待确认，以下保留上次读到的记录。</p>}
        {aiRun ? <>
          <p><time dateTime={aiRun.from}>{time(Date.parse(aiRun.from),true)}–{time(Date.parse(aiRun.to),true)}</time> · AI runtime {formatActivityDuration((Date.parse(aiRun.to) - Date.parse(aiRun.from)) / 1000)} · {aiStatusUnconfirmed ? "Awaiting confirmation" : aiLabels[aiRun.state]}</p>
          <p className="activity-range-note">只记录到运行时间，暂无可回看的消息摘录，不能据此判断完成了什么任务。</p>
        </> : showConversation ? <>
          {selectedTurn ? <p className="activity-range-note">Turn recorded at {time(directTurn?.from ?? selectedTurn.from,true)}–{time(directTurn?.to ?? selectedTurn.to,true)}。以下是这轮已记录的内容。</p>
            : <p className="activity-range-note">Conversation span {time(selectedChat.from,true)}–{time(selectedChat.to,true)} · 实际 AI 活动 {formatActivityDuration(selectedChat.activeSeconds)}。浅色连接同一对话，深色表示观察到的活动。小结依据当天可读的提问与公开答复摘录。</p>}
          {selection?.excerpts && (!selection.turnId || selectedChat.turns.length === 1) && review.aiConversationSummaries?.[selectedChat.key] && <p className="activity-chat-excerpt"><b>Conversation summary</b>{review.aiConversationSummaries[selectedChat.key]}</p>}
          <ol>{selectedTurns.slice(0,limit).map((turn) => <li key={turn.id}>
            <time dateTime={new Date(turn.from).toISOString()}>{time(turn.from,true)}–{time(turn.to,true)}</time>
            <div><strong>No. {selectedChat.turns.findIndex(item => item.id === turn.id) + 1} 轮 · {selection?.aiRecord && aiStatusUnconfirmed ? "Awaiting confirmation" : aiLabels[turn.state]}</strong>
              {turn.turnSummary && <p>{turn.turnSummary.title}{turn.turnSummary.summary && ' · ' + turn.turnSummary.summary}</p>}
              {turn.taskTitle && <small>Linked task · {turn.taskTitle}</small>}
              {onAttributionChange && tasks && turn.sourceRunId && <ActivityAttribution target={{kind:'ai',appName:selectedChat.appName,runId:turn.sourceRunId}} tasks={tasks}
                taskId={turn.taskId} attribution={turn.attribution} onChange={onAttributionChange}/>}
              {selection?.excerpts && turn.userExcerpt && <p className="activity-chat-excerpt"><b>You</b>{turn.userExcerpt}</p>}
              {selection?.excerpts && turn.assistantExcerpt && <p className="activity-chat-excerpt"><b>AI</b>{turn.assistantExcerpt}</p>}
              {selection?.excerpts && !turn.userExcerpt && !turn.assistantExcerpt && <small>暂无可读的消息摘录</small>}
            </div>
          </li>)}</ol>
        </> : <>
          {!!visibleDetails.length && <ol>{visibleDetails.slice(0,limit).map(entry=>renderDetail(entry))}</ol>}
          {partialSamples.length > 0 && <details className="activity-partial-samples" key={partialSamples[0].id}>
            <summary>{partialSamples.length} unidentified samples</summary>
            <p className="activity-range-note">采集器只读取了窗口露出的区域，其中的文字不足以判断当时在做什么。</p>
            <ol>{partialSamples.slice(0,limit).map(entry=>renderDetail(entry,true))}</ol>
            {partialSamples.length > limit && <button type="button" className="activity-more" onClick={()=>setLimit(limit + 24)}>More sample times</button>}
          </details>}
        </>}
        {(showConversation ? selectedTurns.length : visibleDetails.length) > limit && <button type="button" className="activity-more" onClick={() => setLimit(limit + 24)}>Show more details</button>}
      </>}
    </div>
  </>;
}

export default function ActivityTimeline({review, tasks, revealApp, revealAi, error, onRetry, historical, recorder, onAttributionChange}: Props) {
  const heading = useId();
  const handled = useRef<Props['revealApp']>(null);
  const handledAi = useRef<Props['revealAi']>(null);
  const state = recorder?.status?.state;
  const recording = state === 'recording' || state === 'starting' || state === 'stopping';
  const aiOnly = recording && recorder?.status?.mode === 'ai';
  const health = recorder?.status?.captureHealth;
  const liveGap = !historical && state === 'recording' && !recorder?.readError && !aiOnly &&
    health?.kind === 'unavailable' && isCaptureGapReason(health.reason) ? {since:health.since, reason:health.reason} : undefined;
  return <section className="activity-timeline" aria-labelledby={heading}>
    <header className="activity-header"><h2 id={heading} lang="en">{historical ? 'Activity Timeline' : 'Today’s Activity'}</h2>
      {review && <span><time dateTime={review.date}>{review.date}</time> · {review.timezone}</span>}
    </header>
    {error && <p role="alert" className="activity-error">活动记录读取失败。{error} {onRetry &&
      <button type="button" className="activity-more" onClick={onRetry}>Retry</button>}</p>}
    {review?.aiUnavailable && <p className="activity-error" role="status">AI 活动记录暂时无法读取。</p>}
    {review ? <Chart key={review.date + review.timezone} review={review} historical={historical}
        recording={!historical && recording && !recorder?.readError}
        aiStatusUnconfirmed={!!error || !!recorder?.readError || review.aiUnavailable}
        liveGap={liveGap} tasks={tasks} revealApp={revealApp} handled={handled} revealAi={revealAi} handledAi={handledAi} onAttributionChange={onAttributionChange}/> :
      !error && <p className="activity-empty" role="status">Loading activity…</p>}
    {recorder?.status && (!recording || aiOnly) && <button type="button" className="activity-more ai-only-button"
      disabled={!!recorder.pending || !!recorder.readError || state === 'stopping'}
      onClick={() => void recorder.change(aiOnly ? 'stop' : 'start-ai')}>{aiOnly ? "Stop AI tracking" : "Track AI only"}</button>}
    {!historical && <details className="activity-setup"><summary>How parallel AI activity is recorded</summary>
      <p>「开始记录」会记录前台画面和 AI 状态。「仅记录 AI 状态」只读取轮次和生成信号，整个过程不截图。总览可按任务、文档或讨论内容查找记录，详细轨道可逐个查看对话。对话主题和本机小结会随记录更新。</p>
      <p>首次接入 ChatGPT 时，<a href="/focusdesk-chatgpt.zip" download>Download extension</a>并解压，在 Chrome 或 Edge 的扩展管理页打开开发者模式，选择「加载已解压的扩展程序」，再刷新 ChatGPT 标签页。Hub 使用自定义端口时，可在扩展选项中填写。</p>
      <p>升级已安装的扩展时，将新版解压到原目录，点击扩展管理页的「重新加载」，再刷新打开的 ChatGPT 标签页。</p>
      <p>要让普通 arXiv PDF 链接保存阅读页码，请在扩展选项中开启「用 FocusDesk 打开 arXiv PDF」并允许访问 arxiv.org。工作台开启录制后生效；阅读器内可随时返回官方 PDF。</p>
      <p>扩展在记录期间读取当前对话的主题和简短消息摘录。本机模型据此生成小结；标签休眠或断连时，活动停在最后一次确认处。</p>
    </details>}
  </section>;
}
