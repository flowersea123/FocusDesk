import {projectReviewEcho} from '../../contracts/review-echo.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DailyOverview, Task } from '../../contracts/daily-overview.ts';
import { dayActivityBlocks, dayActivityReading, dayForegroundCoverage, selectExcerptSubjects } from '../../contracts/day-activity.ts';
import { calendarDay } from '../../contracts/calendar.ts';
import { reviewObservationSummary, summarizeReview, type ActivityStorylineEvidence, type ActivityStorylines, type ExcerptSubject, type FocusReview } from '../../contracts/focus-review.ts';
import { projectStatus } from '../../contracts/project-progress.ts';
import { checkpointSourceLabel, isReaderObservation, type ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { resolveCodexConversations } from './codex-conversations.ts';
import { createConversationSummaries } from './conversation-summary.ts';
import { buildDayContext } from './day-context.ts';
import { createDayAssistantHttp, type DayAssistantOptions } from './day-assistant-http.ts';
import { createDailySynthesis } from './daily-synthesis.ts';
import { resolveAiAttributions, resolveCheckpointAttributions, type AttributionStore } from './activity-attribution.ts';
import { attributeStudyDiscussions } from './study-discussions.ts';
import { dailyWork } from './daily-work.ts';
import { buildActivityStorylines, safeStorylineText } from './activity-storylines.ts';
import { createStorylineSemantics } from './storyline-semantics.ts';
import { createExcerptSubjects } from './excerpt-subjects.ts';
import { ReviewInputError, createFocusReview } from './focus-review.ts';
import { privateJson, privateInput, checkPrivateRequest } from './checkpoint-http.ts';
import { CheckpointError, createCheckpointStore } from './checkpoint-store.ts';
import { WriteRequestError } from './write-policy.ts';

function applyNextStep(review: FocusReview, tasks: Task[], records: ScreenCheckpoint[]) {
  const lastActivity = new Map<string, string>();
  function seen(taskId: string | null | undefined, at: string) {
    if (taskId && at > (lastActivity.get(taskId) ?? '')) lastActivity.set(taskId, at);
  }
  for (const row of review.observations) seen(row.taskId, row.at);
  for (const row of review.sessions) seen(row.taskId, row.to);
  for (const row of review.aiSessions ?? []) seen(row.taskId, row.to);

  // Only a task actually seen on the selected day can carry a previous step into its review.
  const steps = tasks.filter(task => task.status !== 'done' && lastActivity.has(task.id)).flatMap(task => {
    const step = projectStatus(task, undefined, records).nextStep;
    return step ? [{ task, step, lastSeen: lastActivity.get(task.id)! }] : [];
  }).sort((a,b) => b.lastSeen.localeCompare(a.lastSeen) || b.step.capturedAt.localeCompare(a.step.capturedAt));
  const currentIds = new Set(steps.map(({step}) => step.checkpointId));
  // Keep the observation itself in history. A superseded action is no longer a suggestion
  // or an instruction for the daily synthesis model.
  review.observations = review.observations.map(row => {
    if (!row.nextStep || (row.detailSource !== 'window-title' && (!row.taskId || currentIds.has(row.id)))) return row;
    const { nextStep, ...observation } = row;
    return observation;
  });
  const candidate = steps[0];
  if (!candidate) {
    review.suggestion = summarizeReview(review.sessions, review.totalSeconds, review.observations, review.appSessions ?? []).suggestion;
    return;
  }
  const { task, step } = candidate;
  const day = calendarDay(Date.parse(step.capturedAt), review.timezone);
  const saved = records.find(row => row.id === step.checkpointId)!;
  const summary = reviewObservationSummary(saved);
  const title = review.date === review.today ? task.title : review.sessions.find(row => row.taskId === task.id)?.title;
  review.suggestion = {
    action: step.text, checkpointId: step.checkpointId,
    evidence: [day, title, checkpointSourceLabel(step.source)].filter(Boolean).join(' · ') + (summary ? '：“' + summary + '”' : ''),
  };
}

function screenExcerpts(stories:ActivityStorylines) {
  return stories.goals.filter(goal => goal.evidenceKind === 'screen-text')
    .flatMap(goal => goal.segments.flatMap(segment => segment.evidence)).filter(row => row.excerptLines?.length);
}

/** The current hour can be read immediately. Keep earlier subjects discoverable
 * in the same day's assistant, using only actual observation instants. */
function dayExcerptSubjects(stories:ActivityStorylines, end:number, named:ExcerptSubject[]) {
  const hour = 3_600_000, buckets = new Map<number, ActivityStorylineEvidence[]>();
  for (const point of screenExcerpts(stories)) {
    const at = Date.parse(point.at);
    if (!Number.isFinite(at) || at > end) continue;
    const slot = at >= end - hour ? Infinity : Math.floor(at / hour);
    const bucket = buckets.get(slot);
    if (bucket) bucket.push(point);
    else buckets.set(slot, [point]);
  }
  return [...buckets.keys()].sort((a,b) => b-a)
    .flatMap(slot => selectExcerptSubjects(buckets.get(slot)!, named));
}

/** The headline and the timeline describe the same observed activities. */
export function activitySummary(review: FocusReview) {
  if (!review.storylines) return review.summary;
  const reading = dayActivityReading(review.storylines,review.sessions,review.captureGaps);
  const sustained = dayActivityBlocks(review.storylines,review.sessions,review.captureGaps);
  const primaryIds = new Set(sustained.flatMap(block=>block.kind === 'goal' ? [block.goal.id] : []));
  const primary = sustained.length ? reading.goals.filter(row=>primaryIds.has(row.goal.id)) : reading.goals;
  const readerIds = new Set(review.observations.filter(isReaderObservation).map(row=>'o:'+row.id));
  const words = (text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu,'');
  const topics = primary.map(row=>{
    const evidence = row.records.flatMap(record=>[record.evidence,...record.copies]).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    const latest = evidence.at(-1)!;
    const description = latest.basis === 'ai-question' ? '' : latest.description.replace(/^对话摘要\s*·\s*/u,'').trim();
    const detail = latest.basis === 'ai-reply' && !/^答复/u.test(description) ? 'AI 答复记录：' + description : description;
    const reader = evidence.findLast(point=>readerIds.has(point.id));
    const material = evidence.findLast(point=>point.basis === 'observed-material');
    const sighting = reader ?? material;
    const parts = sighting && !detail.includes(sighting.description) ? [sighting.description,detail].filter(Boolean).join('；') : detail;
    const shortened = parts.length > 140 ? parts.slice(0,139) + '…' : parts;
    const heading = words(row.goal.title);
    const quotedQuestion = !row.goal.taskId && evidence.find(point=>{
      if (point.basis !== 'ai-question') return false;
      const quoted = /^提问摘录「(.+)」(?:；|$)/u.exec(point.description)?.[1];
      return !!quoted && words(quoted) === heading;
    });
    const title = (reader ? '论文阅读器记录：' : '') + (quotedQuestion ? '向 ' + quotedQuestion.source + ' 提问' : row.goal.title);
    return {text:title + (shortened && !title.includes(shortened) ? '（' + shortened + '）' : ''),
      sources:sighting ? [latest.source,sighting.source] : [latest.source], material:!!sighting, first:Date.parse(evidence[0].at),latest:row.latest};
  });
  const excerptIndex = new Map(screenExcerpts(review.storylines).map(row => [row.id,row]));
  for (const subject of review.excerptSubjects ?? []) {
    const points = subject.evidenceIds.map(id => excerptIndex.get(id));
    if (!points.length || !points.every(point => point !== undefined)) continue;
    const timestamps = points.map(point => Date.parse(point.at));
    topics.push({text:'画面材料「'+subject.title+'」',sources:[...new Set(points.map(point=>point.source))],
      material:true,first:Math.min(...timestamps),latest:Math.max(...timestamps)});
  }
  topics.push(...reading.timers.map(timer=>({text:'专注计时「' + timer.title + '」',sources:['专注计时'],material:false,
    first:Date.parse(timer.from),latest:Date.parse(timer.to)})));
  topics.sort((a,b)=>b.latest-a.latest);
  const selected = new Set<typeof topics[number]>();
  if ((!sustained.length || review.excerptSubjects?.length) && topics.length > 3) {
    const material = topics.find(topic=>topic.material);
    if (material) selected.add(material);
    const sources = new Set(material?.sources);
    for (const topic of topics) {
      if (topic.sources.every(source=>sources.has(source))) continue;
      selected.add(topic);
      for (const source of topic.sources) sources.add(source);
      if (selected.size === 3) break;
    }
  }
  for (const topic of topics) {
    if (selected.size === 3) break;
    selected.add(topic);
  }
  if (selected.size) return '已记录的内容包括' + [...selected].sort((a,b)=>a.first-b.first).map(entry=>entry.text).join('。') + '。';
  const confirmed = review.observations.findLast(row=>row.source === 'manual' || row.readingConfirmed || isReaderObservation(row));
  if (confirmed) {
    const label = isReaderObservation(confirmed) ? '最近的论文阅读器记录' : '最近确认的记录';
    return label + '：“' + safeStorylineText(reviewObservationSummary(confirmed)).slice(0,160) + '”。';
  }
  return review.appSessions?.length || review.observations.length || review.aiSessions?.length || review.sessions.length
    ? '已有活动记录，尚无可核对的具体内容。' : '当天尚无活动记录。';
}

export function createReviewHttp(
  reviews: ReturnType<typeof createFocusReview>,
  checkpoints: ReturnType<typeof createCheckpointStore>,
  load: () => Promise<DailyOverview>,
  attribution?: AttributionStore,
  now: () => number = Date.now,
  summarizeChats = createConversationSummaries(),
  semanticStorylines = createStorylineSemantics(),
  assistantOptions: DayAssistantOptions = {},
  excerptSubjects = createExcerptSubjects(),
) {
  const synthesize = createDailySynthesis();
  async function readDay(overview: DailyOverview, date: string | undefined, include: 'pending-experiments' | 'experiment-feedback' | false, currentSuggestions = true) {
    const cutoff = now();
    const history = (await checkpoints.read()).records.filter(row => {
      const at = Date.parse(row.capturedAt);
      return at <= cutoff && (!date || calendarDay(at, overview.timezone) <= date);
    });
    const records = await resolveCheckpointAttributions(history, overview.tasks, attribution);
    const contentRecords=records.flatMap(row=>{const kept=projectReviewEcho(row);return kept?[kept]:[];});
    const observations = records.map(r => ({ id: r.id, at: r.capturedAt, summary: r.summary, nextStep: r.nextStep,
      source: r.source, attribution:r.attribution, detailSource:r.detailSource, appName: r.appName, pageTitle: r.pageTitle, taskId: r.taskId, activityEvidence:r.activityEvidence, screenVisitId:r.screenVisitId, sourceScope:r.sourceScope,
      ...(r.completedParts?.length ? {completedParts:r.completedParts} : {}), ...(r.progress ? {progress:r.progress} : {}),
      paper:r.paper, readingDocument:r.readingDocument, readingSection:r.readingSection, readingPosition:r.readingPosition, readingConfirmed:r.readingConfirmed }));
    const result = await reviews.read(date, overview.timezone, observations, include);
    if (result.aiSessions?.length) {
      const sessions = await resolveAiAttributions(attributeStudyDiscussions(await resolveCodexConversations(result.aiSessions),overview.tasks,contentRecords),overview.tasks,attribution);
      const projected = summarizeChats(sessions,undefined,result);
      result.aiSessions = projected.sessions;
      result.aiConversationSummaries = projected.summaries;
    }
    result.workActivities = dailyWork(result.observations, result.aiSessions ?? [], overview.tasks, result);
    result.storylines = buildActivityStorylines(result, overview.tasks, semanticStorylines);
    result.foregroundCoverage = dayForegroundCoverage(result);
    const named = excerptSubjects(result);
    const end = result.date === result.today ? cutoff :
      result.observations.reduce((last, row) => Math.max(last, Date.parse(row.at) || 0), 0);
    const subjects = dayExcerptSubjects(result.storylines, end, named);
    if (subjects.length) result.excerptSubjects = subjects;
    result.summary = activitySummary(result);
    if (currentSuggestions) applyNextStep(result, overview.tasks, contentRecords);
    return {result, records:contentRecords};
  }
  const assistant = createDayAssistantHttp(async date => {
    const overview = await load();
    await reviews.observe(overview);
    const {result, records} = await readDay(overview, date, 'experiment-feedback', false);
    const extras = result.date === result.today ? await assistantOptions.taskContext?.(overview, records) : undefined;
    return buildDayContext(result, overview.tasks, extras);
  }, assistantOptions);

  return async (request: IncomingMessage, response: ServerResponse) => {
    try {
      checkPrivateRequest(request);
      const url = new URL(request.url!, 'http://localhost');
      if (url.pathname === '/api/v1/day-assistant' || url.pathname.startsWith('/api/v1/day-assistant/')) return await assistant(request, response);
      const experiment = url.pathname === '/api/v1/focus-review/experiment';
      const synthesis = url.pathname === '/api/v1/focus-review/synthesis';
      const allowed = experiment ? ['PUT', 'DELETE'] : [synthesis ? 'POST' : 'GET'];
      if (!request.method || !allowed.includes(request.method)) {
        response.setHeader('Allow', allowed.join(', '));
        privateJson(response, 405, { error: '不支持此操作。' });
        return;
      }

      const overview = await load();
      await reviews.observe(overview);
      let date = url.searchParams.get('date') ?? undefined;
      if (experiment || synthesis) {
        const input = await privateInput(request);
        if (typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
          throw new CheckpointError(400, '请选择有效日期。');
        }
        date = input.date;
        if (experiment) {
          if (request.method === 'DELETE') {
            await reviews.removeExperiment(date, input.revision);
            privateJson(response, 200, { deleted: true });
          } else {
            await reviews.setExperiment(input);
            privateJson(response, 200, { saved: true });
          }
          return;
        }
      }

      const option = synthesis ? null : url.searchParams.get('include');
      const include = option === 'pending-experiments' || option === 'experiment-feedback' ? option : false;
      const {result} = await readDay(overview, date, include);
      privateJson(response, 200, synthesis ? await synthesize(result) : result);
    } catch (error) {
      if (error instanceof ReviewInputError || error instanceof CheckpointError || error instanceof WriteRequestError) {
        privateJson(response, error.status, { error: error.message });
      } else privateJson(response, 503, { error: '本机每日回顾暂时不可用，请稍后重试。' });
    }
  };
}
