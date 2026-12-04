import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_FOCUS_MINUTES, isFocusDurationMinutes, type Task } from '../../contracts/daily-overview';
import { useWorkspaceDay, workspaceClock } from './data/workspace-clock';
import { createConfiguredSource, type DemoScenario, type OverviewSource } from './data/overview-source';
import { useOverview } from './data/use-overview';
import { CheckpointWorkspace } from './CheckpointWorkspace';
import { currentRecorderAi, hasCurrentObservation, RecorderButton, RecorderFeedback, RecorderIndicator, RecorderStatusLine, useForegroundRecorder } from './ForegroundRecord';
import CapturePreferences from './CapturePreferences';
import DailyReview from './DailyReview';
import DayAssistant, { ChatIcon } from './DayAssistant';
import {DeskIcon} from './DeskIcon';
import brandMark from './assets/focusdesk-mark.svg';
import TaskCalendar, { validDay } from './TaskCalendar';
import DailySynthesis from './DailySynthesis';
import ActivityTimeline, { formatActivityDuration, type RevealAiRecord } from './ActivityTimeline';
import NextTask, { nextAction } from './NextTask';
import { useFocusReview } from './data/use-focus-review';
import ProjectProgress, { updateProject, type ProgressResponse } from './ProjectProgress';
import TaskEditor from './TaskEditor';
import FocusPanel from './FocusPanel';
import EpaperPreview from './EpaperPreview';
import AISuggestionEditor from './AISuggestionEditor';
import './dashboard.css';

const defaultSource = createConfiguredSource();
const scenarios: { value: DemoScenario; label: string }[] = [
  { value: 'today', label: "Sample tasks" }, { value: 'empty', label: "Empty list" },
  { value: 'completed', label: "All complete" }, { value: 'next-day', label: "Next-day sample" },
  { value: 'failure', label: "Load failed" },
];
const dateFormat = new Intl.DateTimeFormat('en-US', {
  weekday: 'long', timeZone: 'UTC',
});

type View = 'today' | 'calendar' | 'review';

function linkedCalendarDate() {
  const day = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('date');
  return day && validDay(day) ? day : '';
}

function linkedView(): View {
  if (window.location.hash.split('?')[0] === '#calendar') return 'calendar';
  return window.location.hash === '#review' ? 'review' : 'today';
}

export default function App({ source = defaultSource }: { source?: OverviewSource }) {
  const [view, setView] = useState<View>(() => source.localWorkspace ? linkedView() : 'today');
  const [navOpen, setNavOpen] = useState(false);
  const navButton = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  const [calendarDate, setCalendarDate] = useState(linkedCalendarDate);
  const [calendarOpened, setCalendarOpened] = useState(view === 'calendar');
  const [reviewOpened, setReviewOpened] = useState(view === 'review');
  const [assistantOpen, setAssistantOpen] = useState(()=>source.localWorkspace && window.location.hash === '#assistant' ? true : false);
  const [reviewDay, setReviewDay] = useState('');
  const [checkpointVersion, setCheckpointVersion] = useState(0);
  const checkpointsChanged = useCallback(() => setCheckpointVersion(value => value + 1), []);
  const recorder = useForegroundRecorder(!!source.localWorkspace, checkpointsChanged);
  const recording = recorder.status?.state === 'recording' && !recorder.readError;
  const [progress, setProgress] = useState<ProgressResponse | null>(null);
  const pinned = progress?.statuses.find(status => status.taskId === progress.config.pinned);
  async function saveAccomplishment(taskId: string, action: 'add-accomplishment' | 'remove-accomplishment', text: string) {
    if (!progress) throw new Error('正在读取任务记录，请稍后重试。');
    try {
      setProgress(await updateProject({ revision:progress.config.revision, taskId, action, text }));
    } finally {
      checkpointsChanged();
    }
  }
  async function restoreOverview() {
    if (!pinned || !progress) return;
    try {
      setProgress(await updateProject({action:'unpin', taskId:pinned.taskId, revision:progress.config.revision}));
    } finally {
      checkpointsChanged();
    }
  }
  const [scenario, setScenario] = useState<DemoScenario>('today');
  const [taskDraft, setTaskDraft] = useState<Task[] | null>(null);
  const [suggestionDraft, setSuggestionDraft] = useState<string | null>(null);
  const { overview, loading, error, lastRead, saving, reload, saveTasks, saveFocus, saveAISuggestion } = useOverview(source, scenario);
  const [focusMinutes, setFocusMinutes] = useState(DEFAULT_FOCUS_MINUTES);
  const [digestOpen, setDigestOpen] = useState(false);
  const [chosenTask, chooseTask] = useState('');
  const tasks = overview?.tasks ?? [];
  const manual = tasks.find(task => task.id === chosenTask);
  const session = recorder.status;
  const hasObservation = !recorder.readError && hasCurrentObservation(session);
  const observed = hasObservation ? tasks.find(task => task.id === session?.observedTaskId) : undefined;
  const showRecorderDetails = session?.state !== 'idle' || !!session.observedAt || !!session.savedCount ||
    !!session.message || !!recorder.readError || !!recorder.actionError;
  const target = recording ? tasks.find(task => task.id === session?.targetTaskId) : undefined;
  const completed = overview?.tasks.filter(task => task.status === 'done').length ?? 0;
  const count = overview?.tasks.length ?? 0;
  const mock = source.kind === 'mock';
  const local = !mock && Boolean(source.updateTasks);
  const reviewKey = (overview?.revision ?? '') + ':' + checkpointVersion;
  const activity = useFocusReview({ active: !!overview && !!source.localWorkspace && view === 'today', focus:overview?.focus, refreshKey: reviewKey });
  const [waitingAtRecorder, setWaitingAtRecorder] = useState(false);
  useEffect(() => {
    if (!waitingAtRecorder || view !== 'today') return;
    const target = document.getElementById('recorder-details') ?? document.getElementById('recorder-controls');
    if (!target) return;
    const cancel = () => setWaitingAtRecorder(false);
    // Activity cards and task details finish laying out independently. Keep the
    // requested control in view until the user scrolls, interacts, or moves focus.
    function keepVisible() {
      if (!target || document.activeElement !== target) return;
      const bounds = target.getBoundingClientRect();
      if (bounds.height > window.innerHeight) {
        if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) target.scrollIntoView?.({block:'start'});
      } else if (bounds.top < -1 || bounds.bottom > window.innerHeight + 1) {
        target.scrollIntoView?.({block:'center'});
      }
    }
    const controller = new AbortController();
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      window.addEventListener(event, cancel, {passive:true, signal:controller.signal});
    }
    target.addEventListener('blur', cancel, {signal:controller.signal});
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(keepVisible, {threshold:[0,1]}) : null;
    observer?.observe(target);
    return () => { controller.abort(); observer?.disconnect(); };
  }, [waitingAtRecorder, view]);
  // New answers can arrive while only AI activity is recorded, without a new screen checkpoint.
  const aiSessions = activity.review?.aiSessions;
  const recorderAi = !loading && !error && !recorder.readError && !activity.error && source.localWorkspace
    ? currentRecorderAi(activity.review, session) : null;
  const [revealAi, setRevealAi] = useState<(RevealAiRecord & {date:string}) | null>(null);
  function inspectRecorderAi(opener:HTMLButtonElement, signal = false) {
    if (!recorderAi || !activity.review) return;
    const session = signal ? recorderAi.recent : recorderAi.session;
    if (!session) return;
    const date = activity.review.date;
    setRevealAi(previous => ({appName:session.appName, runId:session.runId, from:session.from, opener, date, request:(previous?.request ?? 0) + 1}));
  }
  const studyRevision = useMemo(() => {
    const turns = new Set(aiSessions?.filter(s => s.taskId).map(s => JSON.stringify([
      s.conversationId, s.conversationTurnId || s.runId, s.taskId, s.userExcerpt, s.assistantExcerpt,
    ])));
    return [...turns].sort().join('\n');
  },[aiSessions]);
  const localDay = useWorkspaceDay(mock ? undefined : activity.review?.timezone ?? overview?.timezone);
  const currentReviewDate = activity.review && activity.review.date === activity.review.today && activity.review.date === localDay
    ? activity.review.date : undefined;
  const activityDate = mock ? overview?.date : currentReviewDate ?? localDay;
  const selectedDay = view === 'review' ? reviewDay : view === 'calendar' ? calendarDate : undefined;
  const assistantDate = selectedDay && localDay && selectedDay <= localDay ? selectedDay : localDay;
  const next = useMemo(() => overview && source.localWorkspace ? nextAction(overview, activity.review, progress?.statuses) : null,
    [overview, source.localWorkspace, activity.review, progress]);
  const [revealApp, setRevealApp] = useState<{ name: string; request: number; date: string } | null>(null);
  const suggested = !hasObservation ? tasks.find(task => task.id === overview?.focus?.task_id) ??
    next?.task ?? tasks.find(task => task.status === 'todo') ?? tasks[0] : undefined;
  const selected = manual ?? observed ?? target ?? suggested;
  function inspectApp(name: string) {
    const date = activity.review?.date;
    if (date) setRevealApp(previous => ({ name, date, request: (previous?.request ?? 0) + 1 }));
  }
  function inspectHistory() {
    const history = document.querySelector<HTMLDetailsElement>('details#record');
    if (history) { history.open = true; history.querySelector('summary')?.focus(); }
  }
  function inspectTask(taskId: string) {
    chooseTask(taskId);
    requestAnimationFrame(() => document.getElementById('project-progress')?.focus());
  }
  async function startRecommended(task: Task) {
    if (!overview || !isFocusDurationMinutes(focusMinutes)) return;
    await saveFocus({ action: 'start', revision: overview.revision, task_id: task.id,
      ...(focusMinutes === DEFAULT_FOCUS_MINUTES ? {} : {duration_minutes:focusMinutes}) });
    chooseTask(task.id);
  }
  const showView = useCallback((next: View) => {
    setNavOpen(false);
    setAssistantOpen(false);
    if (next === 'review') setReviewOpened(true);
    if (next === 'calendar') setCalendarOpened(true);
    setView(next);
  }, []);
  useEffect(() => {
    if (!source.localWorkspace) return;
    const followLink = () => {
      const hash = window.location.hash;
      if (hash === '#assistant') { showView('today'); setAssistantOpen(true); return; }
      if (hash.split('?')[0] === '#calendar') { setCalendarDate(linkedCalendarDate()); showView('calendar'); }
      else if (!hash || hash === '#workspace' || hash === '#record' || hash === '#review') showView(linkedView());
      if (hash === '#record') {
        const details = document.getElementById('record') as HTMLDetailsElement | null;
        if (details) {
          details.open = true;
          requestAnimationFrame(() => details.querySelector('summary')?.focus());
        }
      }
    };
    followLink();
    window.addEventListener('hashchange', followLink);
    window.addEventListener('popstate', followLink);
    return () => {
      window.removeEventListener('hashchange', followLink);
      window.removeEventListener('popstate', followLink);
    };
  }, [source.localWorkspace, showView]);
  useEffect(() => {
    if (!navOpen) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !header.current?.contains(event.target)) setNavOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNavOpen(false);
        navButton.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [navOpen]);
  function navigate(next: View) {
    showView(next);
    const hash = next === 'today' ? '' : next === 'calendar' && calendarDate ? '#calendar?date=' + calendarDate : '#' + next;
    if (window.location.hash !== hash) window.history.pushState(window.history.state, '', window.location.pathname + window.location.search + hash);
    document.getElementById('workspace')?.focus({ preventScroll: true });
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }

  function chooseCalendarDay(day: string) {
    setCalendarDate(day);
    if (window.location.hash.split('?')[0] !== '#calendar') return;
    const hash = '#calendar' + (day ? '?date=' + day : '');
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + hash);
  }

  const previewOverview = useMemo(() => {
    if (!overview) return null;
    const tasks = taskDraft ?? overview.tasks;
    const focus = tasks.some(task => task.id === overview.focus?.task_id && task.status === 'todo') ? overview.focus : null;
    return { ...overview, tasks, focus, ...(suggestionDraft === null ? {} : { ai_suggestion: suggestionDraft }) };
  }, [overview, taskDraft, suggestionDraft]);

  const focusPanel = overview && <FocusPanel overview={overview} saving={saving} preferredTaskId={selected?.status === 'todo' ? selected.id : next?.task?.id} onTaskSelect={chooseTask} onSave={source.updateFocus ? saveFocus : undefined} durationMinutes={focusMinutes} onDurationChange={setFocusMinutes} />;
  return <div className="dashboard">
    <a className="desk-skip" href="#workspace">Skip to workspace</a>
    <header className="desk-header" ref={header} data-open={navOpen}>
      <div className="desk-header-inner">
        <a className="desk-brand" href="#workspace" aria-label="FocusDesk home"
          onClick={event => { event.preventDefault(); navigate('today'); }}>
          <img className="desk-brand-mark" src={brandMark} alt="" width="32" height="32"/>FocusDesk
        </a>
        <button type="button" className="desk-menu" ref={navButton} aria-expanded={navOpen}
          aria-controls="desk-navigation" aria-label={navOpen ? "Close navigation" : "Open navigation"} onClick={() => setNavOpen(open => !open)}>
          <DeskIcon name={navOpen ? 'close' : 'menu'} />
        </button>
        <nav id="desk-navigation" className="desk-nav" aria-label="Main navigation">
          <span className="desk-nav-label">Workspace</span>
          <a href="#workspace" aria-current={view === 'today' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('today'); }}><DeskIcon name="today" /><span lang="en">Workspace</span></a>
          {source.localWorkspace && <a href="#calendar" aria-current={view === 'calendar' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('calendar'); }}><DeskIcon name="calendar" /><span lang="en">Task Calendar</span></a>}
          {source.localWorkspace && <a href="#review" aria-current={view === 'review' ? 'page' : undefined}
            onClick={event => { event.preventDefault(); navigate('review'); }}><DeskIcon name="review" /><span lang="en">Daily Review</span></a>}
          {local && <a href={import.meta.env.VITE_MAIL_PAGE_URL || '/mail'} target="_blank" rel="noreferrer" onClick={() => setNavOpen(false)}>
            <DeskIcon name="mail" />Mail & To-Dos <span className="desk-external"><DeskIcon name="arrow-up-right" size={13}/></span></a>}
          <span className="desk-nav-label desk-nav-tools">Devices</span>
          <a href="/simulator" target="_blank" rel="noreferrer" onClick={() => setNavOpen(false)}>
            <DeskIcon name="screen" />Simulator <span className="desk-external"><DeskIcon name="arrow-up-right" size={13}/></span></a>
          <a href="/connect"><DeskIcon name="connect" />Connect device</a>
        </nav>
        {source.localWorkspace && assistantDate && <button className="desk-assistant-link" type="button" aria-label="AI Assistant" aria-haspopup="dialog" title={"Ask about "+assistantDate+" records"}
          onClick={()=>{ setNavOpen(false); setAssistantOpen(true); }}>
          <ChatIcon/><span>AI Assistant</span><span className="desk-assistant-arrow"><DeskIcon name="chevron-right" size={15}/></span>
        </button>}
        {source.localWorkspace ? <RecorderIndicator recorder={recorder} onInspect={() => {
          if (view !== 'today') navigate('today');
          setWaitingAtRecorder(true);
          requestAnimationFrame(() => {
            const target = document.getElementById('recorder-details') ?? document.getElementById('recorder-controls');
            target?.focus({ preventScroll: true });
            target?.scrollIntoView?.({ block: 'center' });
          });
        }}/> : <span className="desk-source"><i aria-hidden="true"/>{mock ? "Local demo" : local ? "Local Hub" : "Read-only Hub"}</span>}
      </div>
    </header>

    <main id="workspace" className="desk-main" tabIndex={-1}>
      {view === 'today' && <div className="desk-masthead">
        <div className="desk-title-group">
          {activityDate && <p className="desk-date"><time dateTime={activityDate}>{activityDate}</time><span>{dateFormat.format(new Date(activityDate + 'T12:00:00Z'))}</span></p>}
          <h1 lang="en">Today’s Workspace</h1>
        </div>
        <div className="desk-workspace-actions">
          {source.localWorkspace && <a href="/?paper=" target="_blank" rel="noopener" className="desk-paper-link"><DeskIcon name="paper" size={16}/>Open paper</a>}
          <button type="button" className="desk-reload" disabled={loading || saving} onClick={() => { reload(); activity.refresh(); }} title="Refresh" aria-label="Refresh">
            <DeskIcon name="refresh" />
          </button>
        </div>
      </div>}
      <div className="status-region" aria-live="polite">
        {error && <div className="error-banner" role="alert">
          <div><strong>Load failed{overview ? " · Showing last available data" : " · No data available"}</strong><p>{error}</p></div>
          <button className="secondary-button" onClick={reload} disabled={loading || saving}>Retry</button>
        </div>}
        {loading && <p className={overview ? 'sr-only' : 'loading-line'} role="status">{overview ? '正在读取，暂时保留上次内容…' : "Loading overview…"}</p>}
      </div>
      <div hidden={view !== 'today'}>
      {source.localWorkspace && overview && <div className="today-insights">
        <div className="today-brief">
          <NextTask overview={overview} next={next} saving={saving} durationMinutes={focusMinutes} onStart={source.updateFocus ? startRecommended : undefined} onInspect={task => inspectTask(task.id)} onApp={inspectApp} onHistory={inspectHistory}/>
          {activity.review && <section className="desk-day-summary" aria-label="Today at a glance">
            <h2>Today at a glance</h2>
            <dl className="today-totals">
              <div><dt>Foreground time</dt><dd>{formatActivityDuration((activity.review.appSessions ?? []).reduce((sum, item) => sum + item.seconds, 0))}</dd></div>
              <div><dt>Focus time</dt><dd>{formatActivityDuration(activity.review.totalSeconds)}</dd></div>
            </dl>
            <div className="desk-task-meter"><span>Task progress</span><span>{completed} / {count} complete</span></div>
            <progress className="desk-task-meter-bar" max={Math.max(1,count)} value={completed} aria-label="Today's task progress"/>
          </section>}
        </div>
        <ActivityTimeline onAttributionChange={checkpointsChanged} recorder={recorder} review={activity.review} tasks={tasks} revealAi={revealAi?.date === activity.review?.date ? revealAi : null} revealApp={revealApp?.date === activity.review?.date ? revealApp : null} error={activity.error} onRetry={activity.refresh}/>
        {activity.review && (activity.review.observations.length > 0 || activity.review.sessions.length > 0 || !!activity.review.appSessions?.length || !!activity.review.aiSessions?.length || !!activity.review.workActivities?.length) &&
          <details className="today-digest" onToggle={event => setDigestOpen(event.currentTarget.open)}>
            <summary>Daily summary</summary>
            {digestOpen && <DailySynthesis active={view === 'today'} review={activity.review}/>}
          </details>}
      </div>}
      <div className="desk-grid">
        <div className="desk-work">
          <section className="desk-task-panel" aria-labelledby="overview-title" aria-busy={loading}>
            <div className="desk-section-head" id="recorder-controls" tabIndex={-1}>
              <h2 id="overview-title" lang="en">Today’s Tasks</h2>
              {overview && <div className="desk-completion" role="meter" aria-label={`${completed} of ${count} complete`}
                aria-valuemin={0} aria-valuemax={Math.max(1, count)} aria-valuenow={completed}
                aria-valuetext={`${completed} of ${count} complete`}>
                <span aria-hidden="true">{completed} / {count} complete</span>
              </div>}
              {source.localWorkspace && <RecorderButton recorder={recorder} />}
            </div>
            {overview && <TaskEditor overview={overview} saving={saving} onSave={source.updateTasks ? saveTasks : undefined}
              onDraftChange={setTaskDraft} active={view === 'today' && !navOpen}
              selectedId={selected?.id} observedId={observed?.id} observedVia={session?.observedVia} targetId={target?.id} manual={!!manual} statuses={source.localWorkspace ? progress?.statuses : undefined}
              onAccomplishment={source.localWorkspace ? saveAccomplishment : undefined}
              onSelect={source.localWorkspace ? inspectTask : source.updateFocus ? chooseTask : undefined} />}
            {source.localWorkspace && showRecorderDetails && <div className="task-recorder-state" id="recorder-details"
              role="region" aria-label="Recording details" tabIndex={-1}>
              <RecorderStatusLine recorder={recorder} timezone={overview?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} />
              <RecorderFeedback recorder={recorder} />
              {recorderAi && <p className="recorder-note">
                {recorderAi.recent && <>Latest AI signal · <time dateTime={recorderAi.recent.to}>{workspaceClock(activity.review?.timezone).format(Date.parse(recorderAi.recent.to))}</time>。 </>}
                {recorderAi.readable ? '本次录制已有可回看的 AI 对话摘录。' : '本次录制已有 AI 运行记录。'}{' '}
                <button type="button" className="activity-more recorder-ai-entry" onClick={event => inspectRecorderAi(event.currentTarget)}>
                  {recorderAi.readable ? "View today's AI excerpts" : "View today's AI runs"}
                </button>
                {recorderAi.recent && recorderAi.recent !== recorderAi.session && <>{' '}<button type="button" className="activity-more"
                  onClick={event=>inspectRecorderAi(event.currentTarget,true)}>View latest run</button></>}
              </p>}
              {(hasObservation || (recording && session?.mode !== 'ai' && (!session?.captureHealth || session.captureHealth.kind === 'content'))) && <p className="project-recognition" aria-live="polite">{hasObservation ?
                observed ? <>Last detected task　<strong>{observed.title}</strong></> : <strong>{session?.observedVia === 'paper-reader' ? "No matching task for the last paper" : "No matching task for the last screen"}</strong> :
                session?.captureHealth?.kind === 'content' ? '已取得画面，等待识别任务' : "Identifying screen…"}</p>}
            </div>}
            {source.localWorkspace && <>
              <CapturePreferences recorder={recorder} />
              <ProjectProgress overview={overview} selected={selected} manual={!!manual} onFollow={() => chooseTask('')}
                recorder={recorder} refreshKey={checkpointVersion + studyRevision} data={progress} onData={setProgress} onChange={checkpointsChanged} />
              <CheckpointWorkspace overview={overview} recorder={recorder} active={view === 'today'} refreshKey={checkpointVersion} onChange={checkpointsChanged} />
            </>}
            {!mock && !source.updateTasks && <p className="readonly-note">请在本机打开 FocusDesk 编辑任务。</p>}
          </section>
          {overview && <AISuggestionEditor overview={overview} saving={saving} writable={Boolean(source.updateAISuggestion)}
            onSave={saveAISuggestion} onDraftChange={setSuggestionDraft} onReload={reload} />}
        </div>
        <aside className="desk-side" aria-label="Focus and device">
          {focusPanel}
          <EpaperPreview overview={previewOverview} displayDate={activityDate} project={pinned} onUnpin={restoreOverview} onApplyAppearance={source.applyDisplayAppearance} draft={taskDraft !== null || suggestionDraft !== null} />
        </aside>
      </div>
      <details className="desk-details" open={mock}>
        <summary>Data source and version</summary>
        <div className="desk-metadata">
          <div><span>{error ? "Last successful revision" : "Data revision"}</span><code>{overview?.revision ?? "Awaiting data"}</code></div>
          <div><span>Last read</span>{lastRead ? lastRead.toLocaleTimeString('zh-CN', { hour12: false }) : "No records yet"}</div>
        </div>
        <p>{mock ? '合成任务使用固定演示日期。' : '工作台日期按 Hub 时区显示。'}{activityDate && ` ${activityDate} · ${overview?.timezone}`} {!mock && overview && `任务清单日期：${overview.date} · ${overview.timezone}`}</p>
        {mock && <div className="scenario-options" role="group" aria-label="Switch demo scenario">{scenarios.map(item =>
          <button type="button" key={item.value} onClick={() => setScenario(item.value)} aria-pressed={scenario === item.value}>{item.label}</button>)}</div>}
      </details>
      </div>
      {source.localWorkspace && calendarOpened && <div hidden={view !== 'calendar'}>
        <TaskCalendar active={view === 'calendar'} date={calendarDate} onDate={chooseCalendarDay} onChange={reload}/>
      </div>}
      {source.localWorkspace && overview && reviewOpened && <div hidden={view !== 'review'}>
        <DailyReview tasks={tasks} onAttributionChange={checkpointsChanged} focus={overview?.focus} refreshKey={reviewKey} active={view === 'review'}
          onDayChange={setReviewDay} onAsk={()=>setAssistantOpen(true)} />
      </div>}
    </main>
    {source.localWorkspace && assistantDate &&
      <DayAssistant key={assistantDate} date={assistantDate} open={assistantOpen} onClose={()=>{
        setAssistantOpen(false);
        if (window.location.hash === '#assistant') window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
      }}/>}
  </div>;
}
