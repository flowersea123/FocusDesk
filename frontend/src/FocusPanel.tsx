import { useEffect, useState, type CSSProperties } from 'react';
import { DEFAULT_FOCUS_MINUTES, isFocusDurationMinutes, MAX_FOCUS_MINUTES, type DailyOverview } from '../../contracts/daily-overview';
import type { FocusUpdateRequest } from '../../contracts/focus-update';
import './focus.css';

export function focusEndLabel(overview: DailyOverview) {
  return overview.focus ? new Intl.DateTimeFormat('en-US', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZone: overview.timezone,
  }).format(new Date(overview.focus.ends_at)) : '';
}

const durationPresets = [15, DEFAULT_FOCUS_MINUTES, 45, 60];

function FocusDial({ endsAt, durationMs }: { endsAt?: string; durationMs: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!endsAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [endsAt]);
  const remaining = endsAt ? Math.max(0, Math.min(durationMs, Date.parse(endsAt) - now)) : durationMs;
  const seconds = Math.ceil(remaining / 1000);
  const long = durationMs >= 3_600_000;
  const minutes = Math.floor(seconds / 60);
  const clock = durationMs ? `${long ? Math.floor(minutes / 60) + ':' : ''}${String(long ? minutes % 60 : minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : '--:--';
  return <div className="focus-dial" style={{ '--time-arc': `${durationMs ? remaining / durationMs * 100 : 0}%` } as CSSProperties}>
    <div className="focus-dial-face">
      <span className="dial-label">{endsAt ? "Time remaining" : "Focus duration"}</span>
      <span className="dial-clock" data-long={long || undefined} role={endsAt ? 'timer' : undefined} aria-live="off">{clock}</span>
    </div>
  </div>;
}

export default function FocusPanel({ overview, saving, preferredTaskId, onTaskSelect, onSave, durationMinutes, onDurationChange }: {
  overview: DailyOverview;
  saving: boolean;
  preferredTaskId?: string;
  onTaskSelect?: (taskId: string) => void;
  onSave?: (input: FocusUpdateRequest) => Promise<DailyOverview>;
  durationMinutes: number;
  onDurationChange: (minutes: number) => void;
}) {
  const [selected, setSelected] = useState(preferredTaskId);
  const [custom, setCustom] = useState(() => !durationPresets.includes(durationMinutes));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => { setSelected(preferredTaskId); }, [preferredTaskId]);
  const tasks = overview.tasks.filter(task => task.status === 'todo');
  const focus = overview.focus;
  const selection = onTaskSelect ? preferredTaskId : selected;
  const selectedTask = tasks.find(task => task.id === (focus?.task_id ?? selection)) ?? tasks[0];
  const taskId = selectedTask?.id ?? '';
  const validDuration = isFocusDurationMinutes(durationMinutes);
  const startDisabled = !taskId || !validDuration;
  const durationMs = focus ? Date.parse(focus.ends_at) - Date.parse(focus.started_at)
    : validDuration ? durationMinutes * 60_000 : 0;

  async function submit() {
    if (!onSave || saving || pending || (!focus && startDisabled)) return;
    setPending(true);
    setError(null);
    try {
      await onSave(focus ? { revision: overview.revision, action: 'stop' } : {
        revision: overview.revision, action: 'start', task_id: taskId,
        ...(durationMinutes === DEFAULT_FOCUS_MINUTES ? {} : { duration_minutes: durationMinutes }),
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '专注状态保存失败，请重试。');
    } finally {
      setPending(false);
    }
  }

  return <section className="focus-panel" aria-labelledby="focus-title">
    <div className="focus-grid">
      <h2 className="focus-label" id="focus-title" lang="en"><i aria-hidden="true" />{focus ? 'Focusing' : 'Focus Timer'}</h2>
      <FocusDial endsAt={focus?.ends_at} durationMs={durationMs} />
      {!focus && onSave && tasks.length > 1 ? <select className="focus-choice" aria-label="Choose focus task"
        title={selectedTask?.title} value={taskId} disabled={saving || pending} onChange={event => {
          const id = event.target.value;
          setSelected(id);
          onTaskSelect?.(id);
          setError(null);
        }}>
        {tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
      </select> : <p className="focus-task">
        {selectedTask?.title ?? (overview.tasks.length ? "All tasks complete" : "No tasks yet")}
      </p>}
      {focus && <p className="focus-time">to {focusEndLabel(overview)} · {overview.timezone}</p>}
      {onSave && <div className="focus-actions">
        {!focus && <div className="focus-duration">
          <label>Focus duration
            <select value={custom ? 'custom' : String(durationMinutes)} disabled={saving || pending || !taskId}
              onChange={event => {
                const customOption = event.target.value === 'custom';
                setCustom(customOption);
                onDurationChange(customOption ? NaN : Number(event.target.value));
                setError(null);
              }}>
              {durationPresets.map(minutes => <option key={minutes} value={minutes}>{minutes} min</option>)}
              <option value="custom">Custom…</option>
            </select>
          </label>
          {custom && <label>Custom minutes
            <input type="number" min={1} max={MAX_FOCUS_MINUTES} step={1} inputMode="numeric"
              value={Number.isNaN(durationMinutes) ? '' : durationMinutes} placeholder={`1–${MAX_FOCUS_MINUTES}`}
              aria-invalid={!Number.isNaN(durationMinutes) && !validDuration} disabled={saving || pending || !taskId}
              onChange={event => { onDurationChange(event.target.valueAsNumber); setError(null); }} />
          </label>}
        </div>}
        <button type="button" className="focus-action" disabled={saving || pending || (!focus && startDisabled)} onClick={() => void submit()}>
          <i className={focus ? 'stop-icon' : 'play-icon'} aria-hidden="true" />
          {pending ? "Updating focus…" : focus ? "End focus" :
            validDuration ? `Start focus · ${durationMinutes} min` : "Start focus"}
        </button>
      </div>}
      {error && <p role="alert" className="focus-error">{error}</p>}
    </div>
  </section>;
}
