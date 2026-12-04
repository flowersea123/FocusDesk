import ActivityAttribution from './ActivityAttribution';
import { workspaceClock } from './data/workspace-clock';
import { checkpointRequest, confirmReadingBookmark } from './data/checkpoints';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DailyOverview } from '../../contracts/daily-overview';
import { checkpointSourceLabel, type ScreenCheckpoint, type CheckpointHistory } from '../../contracts/screen-checkpoint';
import type { RecorderControls } from './ForegroundRecord';
import ScreenObservation from './ScreenObservation';
import { CheckpointCapacity } from './CheckpointCapacity';
import './checkpoint-workspace.css';

type Props = {
  overview: DailyOverview | null;
  recorder: RecorderControls;
  active: boolean;
  refreshKey: number;
  onChange: () => void;
};

export function CheckpointWorkspace({ overview, recorder, active, refreshKey, onChange }: Props) {
  const [history, setHistory] = useState<CheckpointHistory | null>(null);
  const [limit, setLimit] = useState(12);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [removing, setRemoving] = useState('');
  const [working, setWorking] = useState(false);
  const pendingSave = useRef<{ key: string; id: string } | null>(null);
  const sequence = useRef(0);
  const tasks = overview?.tasks ?? [];
  const timezone = overview?.timezone;
  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true);
    try {
      const result = await checkpointRequest<CheckpointHistory>('/api/v1/checkpoints' + (limit > 12 ? '?limit=' + limit : ''));
      if (!Array.isArray(result.records)) throw new Error('本机服务返回的时间线无法读取。');
      if (request === sequence.current) { setHistory(result); setReadError(''); }
    } catch (err) {
      if (request === sequence.current) setReadError((err as Error).message);
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [limit]);
  useEffect(() => { if (active) void load(); return () => { sequence.current++; }; }, [load, active, refreshKey]);

  async function save(record: Omit<ScreenCheckpoint, 'id'>, signal?: AbortSignal) {
    const key = JSON.stringify(record);
    if (pendingSave.current?.key !== key) pendingSave.current = { key, id: crypto.randomUUID() };
    await checkpointRequest('/api/v1/checkpoints', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...record, id: pendingSave.current.id }) });
    onChange();
  }
  async function confirmRead(row: ScreenCheckpoint) {
    if (!row.readingSection || working) return;
    setWorking(true); setActionError('');
    try { await confirmReadingBookmark(row.id, row.readingSection); onChange(); }
    catch (err) { setActionError((err as Error).message); }
    finally { setWorking(false); }
  }
  async function remove(id: string) {
    setWorking(true); setActionError('');
    try {
      await checkpointRequest('/api/v1/checkpoints', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      setRemoving(''); onChange();
    } catch (err) { setActionError((err as Error).message); }
    finally { setWorking(false); }
  }
  const formatTime = workspaceClock(timezone, true);
  function renderRow(row: ScreenCheckpoint) {
    return <li key={row.id}>
        <div className="checkpoint-meta">
          <time dateTime={row.capturedAt}>{formatTime.format(new Date(row.capturedAt))}</time>
          {row.appName && <strong>{row.appName}</strong>}
          <span>{checkpointSourceLabel(row.source)}</span>
          {row.detailSource === 'window-title' && <span>From window title</span>}
        </div>
        {row.pageTitle && <h3 className="checkpoint-page">{row.pageTitle}</h3>}
        {(!row.pageTitle || row.detailSource !== 'window-title') && <p className="checkpoint-summary">{row.summary}</p>}
        <p className="checkpoint-task">{row.taskId ? "Linked task　" + (tasks.find(task => task.id === row.taskId)?.title ?? "Removed task") : "Unassigned"}</p>
        <ActivityAttribution target={{kind:'checkpoint',id:row.id}} tasks={tasks} taskId={row.taskId} attribution={row.attribution} onChange={onChange}/>
        {row.readingPosition && <p>Reading position · page {row.readingPosition.page} / {row.readingPosition.total} page</p>}
        {row.readingSection && <p>Reading bookmark　{row.readingSection}　{row.readingConfirmed ? "Reading confirmed" :
          <button type="button" disabled={working} onClick={() => void confirmRead(row)}>Mark as read {row.readingSection}</button>}</p>}
        {!!row.completedParts?.length && <p>Completed　{row.completedParts.join('、')}</p>}
        {row.nextStep && <p>Next step　{row.nextStep}</p>}
        {row.progress && <p>Progress {row.progress.percent}% · {row.progress.evidence}</p>}
        {removing === row.id ? <div className="checkpoint-delete-confirm">
          <button type="button" disabled={working} onClick={() => remove(row.id)}>Confirm deletion</button>
          <button type="button" disabled={working} onClick={() => setRemoving('')}>Cancel</button></div>
          : <button type="button" className="checkpoint-remove" onClick={() => setRemoving(row.id)}>Delete record</button>}
    </li>;
  }
  const recent = history?.records[0];
  const waitingForCapture = !recorder.readError && recorder.status?.state === 'recording' && recorder.status.mode !== 'ai';
  let emptyLabel = "View and annotate";
  if (readError) emptyLabel = "Unable to load records";
  else if (!history) emptyLabel = "Loading records…";
  else if (waitingForCapture) emptyLabel = "Waiting for records";
  return <details className="checkpoint-workspace" id="record">
    <summary className="checkpoint-disclosure"><strong lang="en">Recording Timeline</strong>
      <span>{history?.capacity && history.capacity.limit-history.capacity.used<=history.capacity.limit/5 && "Remaining capacity "+(history.capacity.limit-history.capacity.used)+" records · "}{recent ? [recent.appName, recent.pageTitle || recent.summary, !recent.taskId && "Unassigned"].filter(Boolean).join(' · ') :
        emptyLabel}</span>
    </summary>
    <section className="checkpoint-history" aria-labelledby="timeline-title">
      <h3 id="timeline-title" className="sr-only" lang="en">Recording Timeline</h3>
      {history?.capacity && <CheckpointCapacity capacity={history.capacity} timezone={timezone} onChange={()=>{onChange();void load();}}/>}
      {readError && <p className="checkpoint-error" role="alert">画面与阅读记录读取失败。{readError} <button type="button" onClick={load}>Retry</button></p>}
      {actionError && <p className="checkpoint-error" role="alert">{actionError}</p>}
      {!history && !readError && <p role="status">Loading records…</p>}
      {history?.records.length === 0 && !readError && <p className="checkpoint-empty">
        {waitingForCapture ? '正在等待第一条画面或阅读记录。' : '这里还没有画面、阅读页码或手工补记。'}
      </p>}
      {!!history?.records.length && <ol className="checkpoint-timeline">{renderRow(history.records[0])}</ol>}
      {history && (history.records.length > 1 || history.hasMore) && <details className="checkpoint-older">
        <summary>View earlier records</summary>
        <ol className="checkpoint-timeline">{history.records.slice(1).map(renderRow)}</ol>
      {history?.hasMore && <button type="button" className="checkpoint-earlier" disabled={loading}
        onClick={() => setLimit(current => current + 12)}>{loading ? "Loading…" : "Show earlier records"}</button>}
      </details>}
    </section>
    <details className="checkpoint-manual"><summary>Add a screenshot</summary><ScreenObservation tasks={tasks} onSave={save} /></details>
  </details>;
}
