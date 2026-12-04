import { workspaceClock } from './data/workspace-clock';
import { useState } from 'react';
import { isFocusDurationMinutes, type DailyOverview, type Task } from '../../contracts/daily-overview';
import { DeskIcon } from './DeskIcon';
import type { FocusReview } from '../../contracts/focus-review';
import type { ProjectStatus } from '../../contracts/project-progress';

interface NextAction {
  task?: Task;
  appName?: string;
  action: string;
  actionKind?: 'next' | 'last';
  reason: string;
}

export function nextAction(overview: DailyOverview, review: FocusReview | null, statuses: ProjectStatus[] = []): NextAction | null {
  const pending = overview.tasks.filter(task => task.status === 'todo');
  const observations = review?.observations ?? [];
  const time = (iso: string) => workspaceClock(review?.timezone ?? overview.timezone).format(new Date(iso));
  const taskHistory = statuses.flatMap(status => {
    const last = status.latestObservation;
    const activity = status.studyActivities?.[0];
    return [
      ...(last ? [{id:status.taskId, at:last.capturedAt, kind:"Activity", observation:undefined}] : []),
      ...(activity ? [{id:status.taskId, at:activity.at, kind:"Activity", observation:undefined}] : []),
    ];
  });
  const recent = [
    ...observations.filter(o => o.taskId || o.nextStep?.trim()).map(o => ({
      id: o.taskId, at: o.at, kind: "Record", observation: o,
    })),
    ...(review?.sessions ?? []).map(s => ({ id: s.taskId, at: s.to, kind: "Timer", observation: undefined })),
    ...(review?.aiSessions ?? []).filter(s => s.taskId && (s.userExcerpt || s.assistantExcerpt))
      .map(s => ({id:s.taskId,at:s.to,kind:"Conversation",observation:undefined})),
    ...taskHistory,
  ].filter(item => item.id ? pending.some(task => task.id === item.id) : pending.length === 0)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))[0];
  const active = pending.find(task => task.id === overview.focus?.task_id);
  if (!pending.length && recent && !recent.id && recent.observation?.nextStep) {
    const latest = recent.observation;
    return { action: latest.nextStep!, reason: time(latest.at) + ' ' + (latest.appName ?? "Screen record") + ' · ' + latest.summary };
  }
  if (!pending.length && !recent && review) {
    const latestSpan = review.appSessions?.at(-1);
    const latestShot = observations.filter(o => o.appName).at(-1);
    const useSpan = latestSpan && (!latestShot || Date.parse(latestSpan.to) > Date.parse(latestShot.at));
    const appName = useSpan ? latestSpan.appName : latestShot?.appName;
    const last = useSpan ? latestSpan.to : latestShot?.at;
    const appEvidence = appName && observations.filter(o => o.appName === appName).at(-1);
    if (appName && last && (!appEvidence || !appEvidence.taskId)) {
      return { appName, action: "Review " + appName + " recent activity",
        reason: time(last) + (useSpan ? ' 记录到该应用在前台。' : ' · ' + latestShot!.summary) };
    }
  }
  if (!pending.length) return null;
  const previous = pending.find(task => task.id === recent?.id);
  const due = pending.filter(task => task.due_at).sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!))[0];
  const task = active ?? previous ?? due ?? pending[0];
  const history = statuses.find(status => status.taskId === task.id);
  const taskRows = observations.filter(o => o.taskId === task.id);
  const checkpoint = taskRows.at(-1);
  const next = history ? history.nextStep?.text : taskRows.filter(o => o.nextStep?.trim()).at(-1)?.nextStep;
  const lastStudy = history?.studyActivities?.[0];
  const lastObservation = history?.latestObservation;
  const latest = lastStudy && (!lastObservation || lastStudy.at >= lastObservation.capturedAt) ?
    lastStudy.text : lastObservation?.summary ?? checkpoint?.summary;
  const deadline = task.due_at && workspaceClock(overview.timezone, true).format(new Date(task.due_at));
  const reason = active ? "Focusing" : previous ? workspaceClock(overview.timezone,true).format(new Date(recent.at)) +
    (recent.kind === "Timer" ? " Previously focused" : recent.kind === "Conversation" ? " Previously discussed" : " Activity recorded") :
    deadline ? deadline + " Earliest due task" : "First task in list";
  return { task, reason, action: next?.trim() || latest || '', actionKind:next?.trim() ? 'next' : 'last' };
}

export default function NextTask({ overview, next, saving, durationMinutes, onStart, onInspect, onHistory, onApp }: {
  overview: DailyOverview; next: NextAction | null; saving: boolean; durationMinutes: number;
  onStart?(task: Task): Promise<void>; onInspect(task: Task): void; onHistory(): void; onApp(app: string): void;
}) {
  const [failure, setFailure] = useState('');
  const task = next?.task;
  const running = !!task && task.id === overview.focus?.task_id;
  const canStart = !!onStart && !running;
  const validDuration = isFocusDurationMinutes(durationMinutes);
  async function start() {
    if (!task || !onStart || saving || !validDuration) return;
    setFailure('');
    try { await onStart(task); } catch (error) { setFailure(error instanceof Error ? error.message : '专注计时暂时无法开始。'); }
  }
  return <section className="next-task-card" aria-labelledby="next-task-title">
    <h2 id="next-task-title" lang="en"><DeskIcon name="clock" size={16}/>Up Next</h2>
    {next ? <>
      <strong className="next-task-name">{task?.title ?? next.action}</strong>
      {task && next.action && <p className="next-task-description"><span>{next.actionKind === 'next' ? "Next step · " : "Last activity · "}</span>{next.action}</p>}
      <small className="next-task-reason">{next.reason}</small>
      {task ? <button type="button" className="next-task-action" disabled={saving || (canStart && !validDuration)}
        onClick={() => canStart ? void start() : onInspect(task)}><DeskIcon name={canStart ? 'play' : 'chevron-right'} size={13}/>{canStart
          ? validDuration ? `Focus on task · ${durationMinutes} min` : "Focus on task"
          : "View task details"}</button> :
        <button type="button" className="next-task-action" onClick={() => next.appName ? onApp(next.appName) : onHistory()}>{next.appName ? "View app activity" : "Open timeline"}</button>}
    </> : <p className="next-task-description">{overview.tasks.length ? '清单里的任务都已完成。' : '可以在下方的「今日任务」添加第一项待办。'}</p>}
    {failure && <p role="alert">{failure}</p>}
  </section>;
}
