import { workspaceClock } from './data/workspace-clock';
import { useCallback, useEffect, useRef, useState } from 'react';
import { checkpointSourceLabel, isReaderObservation } from '../../contracts/screen-checkpoint';
import type { FocusSession, Task } from '../../contracts/daily-overview';
import type { FocusReview } from '../../contracts/focus-review';
import ActivityTimeline from './ActivityTimeline';
import DailySynthesis, { useSynthesisKey } from './DailySynthesis';
import ReviewExport from './ReviewExport';
import { canEditReviewExperiment, ReviewExperimentEditor, ReviewExperimentEntry, type ExperimentIntent } from './ReviewExperiment';
import { useFocusReview } from './data/use-focus-review';
import './daily-review.css';

const endLabel = { running: "Timing", stopped: "Ended early", expired: "Expired", unobserved: "Last confirmed time only", continued: "Continued the next day" };

function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return seconds + " sec";
  const hours = Math.floor(minutes / 60);
  if (hours) return hours + " hours " + (minutes % 60) + " min";
  return minutes + " min" + (seconds % 60 ? ' ' + seconds % 60 + " sec" : '');
}

const dateKey = 'focusdesk.review.selected-date';

export default function DailyReview({ active = true, refreshKey, focus, tasks, onAttributionChange, onDayChange, onAsk }: { tasks?: readonly Pick<Task,'id'|'title'>[]; onAttributionChange?:()=>void; active?: boolean; refreshKey?: string | number; focus?: FocusSession | null; onDayChange?:(date:string)=>void; onAsk?:()=>void }) {
  const [date, selectDate] = useState(() => {
    try { return sessionStorage.getItem(dateKey) || ''; } catch { return ''; }
  });
  const [experimentIntent, setExperimentIntent] = useState<ExperimentIntent|null>(null);
  const [feedbackLink, setFeedbackLink] = useState<{date:string; planDate:string} | null>(null);
  const intentSequence = useRef(0);
  function setDate(value: string) {
    setExperimentIntent(null);
    setFeedbackLink(null);
    const day = value === review?.today ? '' : value;
    selectDate(day);
    try { if (day) sessionStorage.setItem(dateKey,day); else sessionStorage.removeItem(dateKey); } catch { /* Optional in private tabs. */ }
  }
  const { review, error, refresh } = useFocusReview({ date, active, refreshKey, focus, includePendingExperiments:true });
  const [ai, setAI] = useState<{ key: string; value: FocusReview['suggestion'] } | null>(null);
  const onSuggestion = useCallback((value: FocusReview['suggestion'], key: string) => setAI(value ? { key, value } : null), []);
  const current = review && review.date === (date || review.today) ? review : null;
  useEffect(()=>{ if (active) onDayChange?.(date || ''); },[date,active,onDayChange]);
  const canCreateExperiment = current ? canEditReviewExperiment(current) : false;
  function openExperiment(day:string, target:'plan'|'outcome', advice?:string) {
    if (day !== current?.date) setDate(day);
    setExperimentIntent({date:day,target,advice,token:++intentSequence.current});
  }
  const useGptAdvice = (day:string, text:string) => {
    if (day === current?.date) openExperiment(canCreateExperiment ? day : current.today,'plan',text);
  };
  const evidenceName = current?.observations.some(isReaderObservation) ? "Page records" : "Screen observation";
  const key = useSynthesisKey(current);
  const suggestion = current?.suggestion?.checkpointId ? current.suggestion : (ai?.key === key ? ai.value : null) ?? current?.suggestion ?? null;
  const clock = workspaceClock(current?.timezone);
  return <section className="daily-review" aria-labelledby="daily-review-title">
    <header className="review-heading">
      <h1 id="daily-review-title" lang="en">Daily Review</h1>
      <div className="review-date">
        <label>Review date <input aria-label="Review date" type="date" value={date || review?.date || ''}
          max={review?.today} onChange={e => setDate(e.target.value)} /></label>
        {date && date !== review?.today && <button type="button" className="review-link" onClick={() => setDate('')}>Today</button>}
        {onAsk && <button type="button" className="day-chat-review-open" onClick={onAsk}>Ask about this day</button>}
      </div>
    </header>
    {error && <p className="review-error" role="alert">回顾读取失败。{error} <button className="review-link" onClick={refresh}>Retry</button></p>}
    {!current && !error && <p role="status">Loading review…</p>}
    {current && <>
      <ReviewExperimentEntry review={current} onOpen={openExperiment}/>
      <div className="review-metrics">
        <div><span>Focus time</span><strong>{duration(current.totalSeconds)}</strong></div>
        <div><span>Focus sessions</span><strong>{current.sessions.length}</strong></div>
        <div><span>{evidenceName}</span><strong>{current.observations.length}</strong></div>
      </div>
      <ActivityTimeline review={current} tasks={tasks} onAttributionChange={onAttributionChange} historical/>
      <DailySynthesis active={active} review={current} onSuggestion={onSuggestion}/>
      {current.partial && <p className="review-note">Focus history since {workspaceClock(current.timezone, true).format(new Date(current.trackingSince))}（{current.timezone}）。</p>}
      {current.sessions.length > 0 && <details className="review-evidence"><summary>View focus sessions</summary>
        <ul>{current.sessions.map(s => <li key={s.taskId + s.from}>
          <span className="review-time">{clock!.format(new Date(s.from))}–{clock!.format(new Date(s.to))}</span>
          <span><strong>{s.title}</strong><small>{duration(s.seconds)} · {endLabel[s.end]}</small></span>
        </li>)}</ul></details>}
      {current.observations.length > 0 && <details className="review-evidence"><summary>View{evidenceName}</summary>
        <ul>{current.observations.map(o => <li key={o.id}><span className="review-time">{clock!.format(new Date(o.at))}</span>
          <span>{o.summary}<small>{isReaderObservation(o) ? "Paper reader" : checkpointSourceLabel(o.source)}</small></span></li>)}</ul></details>}
      {suggestion && <aside className="review-suggestion"><h3 lang={suggestion.checkpointId ? undefined : 'en'}>{suggestion.checkpointId ? "Resume previous work" : 'Try Next Time'}</h3><p>{suggestion.action}</p>
        <small>{suggestion.evidence}</small></aside>}
      <ReviewExperimentEditor key={current.date} review={{ ...current, suggestion }} refresh={refresh} intent={experimentIntent}
        onChooseFeedback={(day, planDate) => {setDate(day); setFeedbackLink({date:day,planDate});}}/>
      <details className="day-export-options" open={feedbackLink?.date === current.date || !onAsk ? true : undefined}>
        <summary>Exports, backups and past reviews</summary>
        <ReviewExport key={'export-' + current.date} date={current.date} onUseAdvice={useGptAdvice} adviceActionLabel={canCreateExperiment ? undefined : "Plans for today"}
          feedbackPlanDate={feedbackLink?.date === current.date ? feedbackLink.planDate : undefined}/>
      </details>
    </>}
  </section>;
}
