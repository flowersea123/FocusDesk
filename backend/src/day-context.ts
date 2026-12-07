import {dayForegroundCoverage} from '../../contracts/day-activity.ts';
import { createHash } from 'node:crypto';
import type { ProjectStatus } from '../../contracts/project-progress.ts';
import { calendarDay, type CalendarEntry } from '../../contracts/calendar.ts';
import { conversationEvidenceOnDay, groupAiConversations } from '../../contracts/ai-conversations.ts';
import type { Task } from '../../contracts/daily-overview.ts';
import type { DayContext, DayEvidence, DayEvidenceKind, DayEvidencePage, DayTopic } from '../../contracts/day-assistant.ts';
import { isPartialWindowFallback, reviewObservationSummary, screenExcerptCaption, screenExcerptPreview, screenReviewObservations, type FocusReview, type ReviewObservation } from '../../contracts/focus-review.ts';
import { isScreenTextOnly } from '../../contracts/visible-topic.ts';
import { buildActivityStorylines, safeStorylineText } from './activity-storylines.ts';

const MAX_PAGE_ROWS = 24;
const MAX_PAGE_EVIDENCE_BYTES = 12_000;
const MAX_EXCERPT_CHARS = 1100;
// Bare screen text or a draft layout may be incidental. They remain individually
// citable for what was visible, without promoting the topic to a recorded activity.
const topicContentKinds = new Set<DayEvidenceKind>(['confirmed-note','confirmed-reading','screen-observation','ai-question','ai-reply']);
const key = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,16);
const iso = (ms: number) => new Date(ms).toISOString();
const short = (value: string, limit: number) => value.length <= limit ? value : value.slice(0,limit - 1) + '…';
function clean(value: string): string {
  const redact = (text: string) => safeStorylineText(text).replace(/(?:\/(?:Users|home)\/[^/\s]+|[A-Z]:\\Users\\[^\\\s]+)(?:[\\/][^\s「」《》，。；）)]+)*/giu, '[本地路径]');
  const whole = redact(value);
  if (!value.includes('\n')) return whole;
  const lines = value.split(/\r?\n/u).map(redact).join('\n').trim();
  // Keep the source's rows and paragraphs whenever doing so preserves the same
  // redactions. A credential split over lines still gets the whole-text treatment.
  return lines.replace(/\s+/gu,' ') === whole ? lines : whole;
}
const title = (value: string) => short(clean(value),140);
const taskKey = (id: string) => 'T' + key('task',id);

type SourceRow = Omit<DayEvidence,'id'|'part'|'parts'>;
function observationContent(row: ReviewObservation): {kind: DayEvidenceKind; text: string} {
  if (row.detailSource === 'window-title') {
    return {kind:'window-title',text:'仅记录窗口标题：' + (row.pageTitle || row.readingDocument || row.paper?.title || row.summary)};
  }
  const summary = reviewObservationSummary(row);
  if (isScreenTextOnly(row)) return {kind:'visible-text',text:summary || '画面中没有可辨识的主题。'};
  const detail = row.activityEvidence;
  if (detail?.readingSource === 'visible-content' && detail.visibleLines?.length) {
    const caption=screenExcerptCaption(detail);
    return {kind:caption.weak ? 'visible-text' : 'screen-observation',text:[caption.weak&&caption.text==='画面摘录'?screenExcerptPreview(detail.visibleLines):caption.text,...detail.visibleLines].join('\n')};
  }
  if (row.source === 'automatic' && isPartialWindowFallback(row.summary) && !detail && !row.paper && !row.readingDocument) {
    return row.pageTitle ? {kind:'window-title',text:'仅记录窗口标题：' + row.pageTitle} :
      {kind:'foreground-only',text:'记录到应用，具体活动未知。'};
  }
  const kind = row.readingConfirmed ? 'confirmed-reading' : row.source !== 'automatic' ? 'confirmed-note' :
    detail?.workSource === 'visible-draft' ? 'visible-draft' : 'screen-observation';
  const position = row.readingPosition ?? row.paper?.position ?? detail?.position;
  const document = row.readingDocument || row.paper?.title || detail?.title;
  const section = row.readingSection || detail?.section;
  const text = [
    summary, document && '材料：' + document, detail?.subject && '主题：' + detail.subject,
    row.pageTitle && '当时窗口标题：' + row.pageTitle, row.paper && 'arXiv：' + row.paper.id,
    section && '章节：' + section, position && '可见页码：' + position.page + '/' + position.total,
    row.paper?.view === 'abstract' && '记录到摘要页', row.readingConfirmed && '用户确认已读该章节',
    detail?.readingSource === 'ai-reply' && '画面中可见 AI 答复',
    detail?.answeredItems?.length && '可见作答：' + detail.answeredItems.join('、'),
    detail?.completedItems?.length && '可见完成标记：' + detail.completedItems.join('、'),
    row.completedParts?.length && '记录的已完成子项：' + row.completedParts.join('、'),
    row.progress && '该次记录的进度：' + row.progress.percent + '%；依据：' + row.progress.evidence,
    row.nextStep && '当时记录的下一步：' + row.nextStep,
  ].filter(Boolean).join(' · ');
  return {kind,text:text || '具体活动未知。'};
}

function makePages(rows: DayEvidence[], titles: Map<string,string>): DayEvidencePage[] {
  const pages: DayEvidencePage[] = [];
  let evidence: DayEvidence[] = [], bytes = 2;
  function flush() {
    if (!evidence.length) return;
    const times = evidence.flatMap(row => row.at ? [row.at,row.to ?? row.at] : []).sort();
    const subjects = new Set<string>();
    for (const row of evidence) {
      const label = row.topicId && titles.get(row.topicId);
      if (label) subjects.add(label);
      else if (!['ai-run','foreground-only','capture-gap'].includes(row.kind)) subjects.add(short(row.text,64));
    }
    pages.push({number:pages.length + 1, ...(times.length ? {from:times[0],to:times.at(-1)!} : {}),
      subjects:[...subjects], sources:[...new Set(evidence.map(row=>row.source))],
      kinds:[...new Set(evidence.map(row=>row.kind))], evidence});
    evidence = [];
    bytes = 2;
  }
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (evidence.length >= MAX_PAGE_ROWS || bytes + size > MAX_PAGE_EVIDENCE_BYTES) flush();
    evidence.push(row);
    bytes += size;
  }
  flush();
  return pages;
}

/** Local, deterministic source projection. All questions share every page and index. */
export function buildDayContext(review: FocusReview, tasks: readonly Task[],
  current: {projects?: readonly ProjectStatus[]; calendar?: readonly CalendarEntry[]} = {}): DayContext {
  const rows = new Map<string,DayEvidence>();
  const topics = new Map<string,string>();
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:review.timezone,hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const forDay = (at: number) => Number.isFinite(at) && calendarDay(at,review.timezone) === review.date;
  const timestamp = (at: number) => ({at:iso(at),localTime:clock.format(at)});
  function interval(from: string, to: string) {
    const start = Date.parse(from), end = Date.parse(to);
    // The review journal clips intervals to the selected day. Midnight is a valid end.
    if (!forDay(start) || !Number.isFinite(end) || end < start || (end > start && !forDay(end - 1))) return;
    return {...timestamp(start),to:iso(end),localEnd:clock.format(end)};
  }
  function topic(identity: string, label: string) {
    const id = 'G' + key(identity);
    topics.set(id, title(label));
    return id;
  }
  function add(identity: unknown, input: SourceRow): string[] {
    const source = short(clean(input.source),80), text = clean(input.text);
    // Preserve every code point of a stored excerpt. Pages never silently clip a long answer.
    const chars = Array.from(text);
    const count = Math.max(1,Math.ceil(chars.length / MAX_EXCERPT_CHARS));
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const piece = count === 1 ? text : chars.slice(i * MAX_EXCERPT_CHARS,(i + 1) * MAX_EXCERPT_CHARS).join('');
      const id = 'E' + key(review.date,identity,input.kind,input.at,input.to,source,input.status,piece,i);
      rows.set(id,{...input,id,source,text:piece,...(count > 1 ? {part:i + 1,parts:count} : {})});
      ids.push(id);
    }
    return ids;
  }

  const appliesToReview = review.today === review.date;
  // The Hub may resolve today's board labels and current thread names even for an
  // archived date. Rebuild historical grouping using its own dated facts and timers.
  const datedReview = appliesToReview ? review : {...review,
    observations:review.observations.filter(row=>forDay(Date.parse(row.at))),
    aiSessions:review.aiSessions?.map(run=>({...run,title:'',taskTitle:undefined,conversationTitle:undefined,turnSummary:undefined})),
  };
  const stories = appliesToReview ? review.storylines ?? buildActivityStorylines(review,tasks) :
    buildActivityStorylines(datedReview,review.sessions.filter(timer=>forDay(Date.parse(timer.from)))
      .map(timer=>({id:timer.taskId,title:timer.title})));
  const observationTopics = new Map<string,string>();
  const excerptIds = new Set<string>();
  const namedExcerptTopics = new Set<string>();
  const aiTopics = new Map<string,string>();
  for (const goal of stories.goals) {
    const group = topic(goal.id,goal.title);
    for (const segment of goal.segments) for (const point of segment.evidence) {
      if (point.id.startsWith('o:')) observationTopics.set(point.id.slice(2),group);
      if (goal.evidenceKind === 'screen-text' && point.id.startsWith('o:')) excerptIds.add(point.id);
      if (point.sourceRunId && point.basis) aiTopics.set(key(point.source,point.sourceRunId,point.basis,Date.parse(point.at)),group);
    }
  }

  for (const subject of review.excerptSubjects ?? []) {
    const ids = subject.evidenceIds;
    // Only re-label existing screen excerpts. Their kind, timestamps, source
    // and citations stay intact, as do verified tasks and manual corrections.
    if (!ids.length || !ids.every(id => excerptIds.has(id))) continue;
    const label = clean(subject.title);
    if (!label || label !== subject.title) continue;
    const group = topic('excerpt:' + key(label, [...ids].sort()), label);
    namedExcerptTopics.add(group);
    for (const id of ids) observationTopics.set(id.slice(2), group);
  }

  for (const row of screenReviewObservations(review.observations,review)) {
    const at = Date.parse(row.at);
    if (!forDay(at)) continue;
    const {kind,text} = observationContent(row);
    const group = observationTopics.get(row.id);
    add(['observation',row.id],{kind,text,...timestamp(at),source:row.appName || (row.source === 'automatic' ? '屏幕观察' : '手动记录'),
      ...(group ? {topicId:group} : {}),...(row.taskId ? {taskId:taskKey(row.taskId)} : {})});
  }

  for (const chat of groupAiConversations(datedReview.aiSessions ?? [],review)) {
    for (const turn of chat.turns) {
      const turnId = 'R' + key(chat.key,turn.id);
      for (const point of conversationEvidenceOnDay(turn,review)) {
        const kind = point.kind === 'reply' ? 'ai-reply' : 'ai-question';
        const group = aiTopics.get(key(safeStorylineText(chat.appName),point.sourceRunId,kind,point.at)) ??
          topic(chat.linked ? chat.key : turnId,chat.sourceTitle || chat.appName + ' 对话');
        add([turnId,point.sourceRunId,kind],{kind,...timestamp(point.at),source:chat.appName,text:point.text,topicId:group,turnId,
          timeBasis:point.kind === 'question' ? 'source-run-start' : 'source-finished-reply',
          ...(turn.taskId ? {taskId:taskKey(turn.taskId)} : {})});
      }
    }
  }
  for (const run of review.aiSessions ?? []) {
    const time = interval(run.from,run.to);
    if (!time) continue;
    const end = Date.parse(run.sourceTo ?? run.to);
    const status = !forDay(end) || end > Date.parse(run.to) ? 'unknown' : run.state;
    const label = {running:'运行中',finished:'运行结束',interrupted:'运行中断',unknown:'最终状态未知'}[status];
    add(['run',run.appName,run.runId],{...time,kind:'ai-run',source:run.appName,text:'AI 后台运行记录，' + label + '。',status,
      ...(run.taskId ? {taskId:taskKey(run.taskId)} : {})});
  }
  for (const timer of review.sessions) {
    const time = interval(timer.from,timer.to);
    if (time) add(['timer',timer.taskId],{kind:'focus-timer',source:'专注计时',text:timer.title,...time,
      seconds:timer.seconds,status:timer.end,taskId:taskKey(timer.taskId)});
  }
  const foreground = new Map<string,number>();
  const measured=review.foregroundCoverage??dayForegroundCoverage(review);
  for (const period of measured?.periods??[]) {
    const time=interval(period.from,period.to);
    if(!time)continue;
    if(period.kind==='foreground') {
      const app=title(period.appName!);
      foreground.set(app,(foreground.get(app)??0)+period.seconds);
      const content=period.bodyEvidence.length ? [...new Set(period.bodyEvidence.map(point=>clock.format(Date.parse(point.at))))].slice(0,3).join('、')+' 留有正文摘录。' : '这段前台记录没有取得可核对的正文，具体活动未知。';
      const titles=period.titles.map(row=>'窗口题名出现于 '+clock.format(Date.parse(row.at))+'：'+row.title+'（仅题名，不代表阅读）').join('；');
      add(['app',period.appName],{kind:'foreground-only',source:app,text:app+' 位于前台。'+content+(titles?' '+titles:''),...time,seconds:period.seconds});
    } else if(period.kind==='unobserved') {
      add(['unobserved',period.reason??'no-witness'],{kind:'coverage',source:'前台记录范围',
        text:period.reason==='conflicting-apps'?'前台来源记录互相冲突，具体活动未知。':'这段时间没有连续的前台记录，具体活动未知。',...time,seconds:period.seconds});
    }
  }
  let captureGapCount = 0;
  for (const gap of review.captureGaps ?? []) {
    const time = interval(gap.from,gap.to);
    if (!time) continue;
    captureGapCount++;
    const text = gap.reason === 'screen-locked' ? '屏幕锁定，期间的屏幕活动未知。' : '安全输入期间停止屏幕采样，具体活动未知。';
    add(['gap',gap.reason],{kind:'capture-gap',source:'录制状态',text,...time,seconds:gap.seconds,status:gap.reason});
  }

  const taskEvidenceIds: string[] = [];
  if (appliesToReview) {
    const calendar = new Map((current.calendar ?? []).filter(item => item.plannedDate === review.date || item.dueDate === review.date ||
      (item.dueAt && forDay(Date.parse(item.dueAt)))).map(item => [item.id,item]));
    const projects = new Map((current.projects ?? []).map(project=>[project.taskId,project]));
    const calendarState = {scheduled:'已安排',waiting:'等待加入任务清单',published:'已加入任务清单',done:'清单已勾选完成',removed:'已移除'};
    const calendarText = (item: CalendarEntry) => [
      '日历事项：' + item.title, '来源：' + item.source, '计划日期：' + item.plannedDate,
      item.dueDate && '截止日期：' + item.dueDate, item.dueAt && '截止时间：' + item.dueAt,
      '日历当前状态：' + calendarState[item.status],
    ].filter(Boolean).join(' · ');
    for (const task of tasks) {
      const taskId = taskKey(task.id), entry = calendar.get(task.id);
      const text = '任务清单当前状态：' + task.title + '（' + (task.status === 'done' ? '已完成' : '未完成') + '）' +
        (task.due_at ? '。截止时间：' + task.due_at : '') + (entry ? '。' + calendarText(entry) : '');
      calendar.delete(task.id);
      taskEvidenceIds.push(...add(['task',task.id],{kind:'task-status',source:'当日读取的任务清单',text,status:task.status,taskId}));
      const project = projects.get(task.id);
      if (!project) continue;
      const automatic = new Set(project.automaticParts ?? []);
      const listed = new Set(project.completed.flatMap(name=>[name,name.split('|')[0].trim()]));
      const notes = [
        project.completed.length && '清单已完成子项：' + project.completed.map(name=>name + (automatic.has(name) ? '（自动记录）' : '')).join('、'),
        project.remaining.length && '清单剩余子项：' + project.remaining.join('、'),
        project.percent !== null && '记录的进度：' + project.percent + '%',
        project.evidence && '进度依据：' + project.evidence,
        ...(project.accomplishments ?? []).filter(item=>!listed.has(item.text)).map(item=>(item.source === 'manual' ? '手动登记：' : '自动记录：') + item.text),
        project.nextStep && '记录的下一步（' + project.nextStep.capturedAt + '）：' + project.nextStep.text,
      ].filter(Boolean);
      if (notes.length) add(['project',task.id],{kind:'project-progress',source:'项目进展（当前快照）',taskId,
        text:task.title + ' · 截至读取时累计记录 · ' + notes.join(' · ')});
    }
    for (const entry of calendar.values()) add(['calendar',entry.id],{kind:'calendar-item',source:'当前日历',
      taskId:taskKey(entry.id),text:calendarText(entry),status:entry.status});
  }
  const experiment = review.experiment;
  if (experiment?.date === review.date && experiment.plan.trim()) add(['plan',experiment.date],
    {kind:'experiment-plan',source:'用户保存的试法',text:'计划日期 ' + experiment.date + '，计划：' + experiment.plan});
  const feedback = [...(review.experimentFeedbacks ?? [])];
  if (experiment?.reviewedOn === review.date && experiment.outcome.trim() && !feedback.some(row => row.planDate === experiment.date)) {
    feedback.push({planDate:experiment.date,reviewedOn:experiment.reviewedOn,plan:experiment.plan,outcome:experiment.outcome});
  }
  for (const entry of feedback) {
    if (entry.reviewedOn !== review.date || entry.planDate > review.date || !entry.outcome.trim()) continue;
    add(['feedback',entry.planDate],{kind:'experiment-feedback',source:'用户填写的复查反馈',
      text:'计划日期 ' + entry.planDate + '，计划：' + entry.plan + '。反馈日期 ' + entry.reviewedOn + '，用户反馈：' + entry.outcome});
  }

  const timed = [...rows.values()].filter(row=>row.at && (!row.part || row.part === 1)).length;
  const coverageText = [
    '日期 ' + review.date + '，时区 ' + review.timezone + '。',
    timed ? '当天有 ' + timed + ' 条带时间的来源记录。离散采样之间的活动未知。' : '当天没有带时间的活动记录。',
    review.partial && '该日超出完整追踪范围。最早可用追踪时间：' + review.trackingSince + '。',
    review.aiUnavailable && 'AI 活动记录读取失败。',
    captureGapCount && '已知屏幕采样中断 ' + captureGapCount + ' 段。',
    '专注计时累计 ' + review.totalSeconds + ' 秒。',
    ...[...foreground].map(([app,seconds])=>app + ' 前台记录累计 ' + seconds + ' 秒。'),
    appliesToReview ? '任务清单为读取时快照，共 ' + tasks.length + ' 项。' : '缺少当日任务清单历史快照。',
  ].filter(Boolean).join(' ');
  const [coverageId] = add('coverage',{kind:'coverage',source:'当日记录范围与计时统计',text:coverageText});
  // Stable order within a single source keeps long excerpts readable. The journal
  // emits questions before replies when the underlying endpoints are identical.
  const ordered = [...rows.values()].sort((a,b)=>{
    const first = a.at ?? '~', second = b.at ?? '~';
    return first < second ? -1 : first > second ? 1 : 0;
  });
  const pages = makePages(ordered,topics);
  const index = new Map<string,DayTopic>();
  for (const page of pages) for (const row of page.evidence) {
    if (!row.topicId) continue;
    const item: DayTopic = index.get(row.topicId) ?? {id:row.topicId,title:topics.get(row.topicId)!,pages:[],sources:[],
      count:0,support:'metadata-only',contentCount:0,orderedContentIds:[]};
    if (row.at) {
      item.firstObservedAt ??= row.at;
      item.lastObservedAt = row.at;
    }
    const namedScreenText = row.kind === 'visible-text' && namedExcerptTopics.has(row.topicId);
    if ((topicContentKinds.has(row.kind) || namedScreenText) && (!row.part || row.part === 1)) {
      item.support = 'content';
      item.orderedContentIds.push(row.id);
      item.contentCount++;
    }
    if (item.pages.at(-1) !== page.number) item.pages.push(page.number);
    if (!item.sources.includes(row.source)) item.sources.push(row.source);
    item.count++;
    index.set(item.id,item);
  }
  // Map insertion order is chronological. Stable partition keeps an early
  // window title from outranking a later source-backed topic.
  const topicIndex = [...index.values()].sort((a,b)=>Number(b.support === 'content') - Number(a.support === 'content'));
  return {
    schemaVersion:1,date:review.date,today:review.today,timezone:review.timezone,
    coverage:{partial:review.partial,trackingSince:review.trackingSince,aiUnavailable:Boolean(review.aiUnavailable),
      captureGapCount,unclassifiedPoints:stories.unknownCount,evidenceId:coverageId},
    totals:{evidenceCount:ordered.length,focusTimerSeconds:review.totalSeconds,
      foreground:[...foreground].map(([app,seconds])=>({app,seconds})).sort((a,b)=>b.seconds-a.seconds || a.app.localeCompare(b.app))},
    taskSnapshot:{asOfDate:review.today,appliesToReview,taskEvidenceIds}, topics:topicIndex,pages,
  };
}
