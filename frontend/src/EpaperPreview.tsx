import { useEffect, useMemo, useRef, useState } from 'react';
import type { DailyOverview, Task } from '../../contracts/daily-overview';
import { deviceTaskLabel } from '../../contracts/device-task-label';
import type { DisplayMascotId } from '../../contracts/display-mascots';
import type { ProjectStatus } from '../../contracts/project-progress';
import { buildProjectDisplay, DISPLAY_TASK_LIMIT, type DisplaySnapshot } from '../../contracts/display-snapshot';
import { paintDisplaySnapshot } from './simulator/canvas';
import whaleMascotUrl from './assets/focusdesk-mascot.png';
import whalePortraitUrl from './assets/dafeiyu-portrait-53x57.png';
import thinkingMascotUrl from './assets/focusdesk-thinking-mascot.png';
import './epaper-preview.css';

const appearancePreferenceKey = 'focusdesk.preview.showAppearance';
const mascotPreferenceKey = 'focusdesk.preview.mascot';
const mascots = [
  { id: 'whale', label: "Big Fish", url: whaleMascotUrl, width: 1536, height: 1024 },
  { id: 'whale-portrait', label: "Big Fish 2", url: whalePortraitUrl, width: 53, height: 57 },
  { id: 'thinking', label: "Thinking Yellow", url: thinkingMascotUrl, width: 1293, height: 1216 },
] as const;

function readPreviewPreference(key: string) {
  try { return window.localStorage.getItem(key); }
  catch { return null; }
}

function writePreviewPreference(key: string, value: string) {
  try { window.localStorage.setItem(key, value); }
  catch { /* The current preview can still be changed if storage is unavailable. */ }
}

function findMascot(id: string | null) {
  return mascots.find(mascot => mascot.id === id) ?? mascots[0];
}

const overviewDate = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function ProjectCanvas({ snapshot }: { snapshot: DisplaySnapshot }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) paintDisplaySnapshot(canvas.current, snapshot);
  }, [snapshot]);
  return <canvas ref={canvas} width={400} height={300} aria-hidden="true" className="project-device-canvas"/>;
}

const sampleTasks: Task[] = [
  'Finish project proposal', 'Review presentation', 'Read 10 pages',
  'Prepare tomorrow’s outline', 'Organize research notes', 'Reply to project feedback',
].map((title, index) => ({ id: `preview-${index}`, title, status: 'todo', due_at: null }));

export default function EpaperPreview({ overview, displayDate, draft, project, onUnpin, onApplyAppearance }: {
  overview: DailyOverview | null;
  displayDate?: string;
  draft: boolean;
  project?: ProjectStatus | null;
  onUnpin?: () => Promise<void>;
  onApplyAppearance?: (mascot: DisplayMascotId | null) => Promise<void>;
}) {
  const [sample, setSample] = useState(false);
  const [showAppearance, setShowAppearance] = useState(() => readPreviewPreference(appearancePreferenceKey) !== 'false');
  const [mascot, setMascot] = useState(() => findMascot(readPreviewPreference(mascotPreferenceKey)));
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState('');
  const [applyingAppearance, setApplyingAppearance] = useState(false);
  const [appearanceResult, setAppearanceResult] = useState('');

  async function applyAppearance() {
    if (!onApplyAppearance || applyingAppearance) return;
    setApplyingAppearance(true);
    setAppearanceResult('');
    try {
      await onApplyAppearance(showAppearance ? mascot.id : null);
      setAppearanceResult(showAppearance ? `已应用「${mascot.label}」，等待电子纸刷新。` : '已关闭电子纸外观，等待刷新。');
    } catch {
      setAppearanceResult('电子纸外观保存失败，请重试。');
    } finally {
      setApplyingAppearance(false);
    }
  }

  function toggleAppearance() {
    const next = !showAppearance;
    setShowAppearance(next);
    writePreviewPreference(appearancePreferenceKey, String(next));
  }

  function changeMascot(id: string) {
    const next = findMascot(id);
    setMascot(next);
    writePreviewPreference(mascotPreferenceKey, next.id);
  }

  async function unpin() {
    if (restoring || !onUnpin) return;
    setRestoring(true); setError('');
    try { await onUnpin(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '恢复总览失败，请重试。'); }
    finally { setRestoring(false); }
  }
  const tasks = sample ? sampleTasks : overview?.tasks ?? [];
  const pending = tasks.filter(task => task.status === 'todo');
  const focus = sample ? null : overview?.focus;
  const priority = pending.find(task => task.id === focus?.task_id) ?? pending[0];
  const ordered = priority ? [priority, ...pending.filter(task => task.id !== priority.id)] : [];
  const visible = ordered.slice(0, DISPLAY_TASK_LIMIT).map(task => ({ ...task, title:deviceTaskLabel(task) }));
  const hidden = Math.max(0, ordered.length - visible.length);
  const date = displayDate ?? overview?.date ?? '2026-11-12';
  const dateLabel = overviewDate
    .format(new Date(`${date}T12:00:00Z`)).toUpperCase();
  const progress = `${tasks.filter(task => task.status === 'done').length} / ${tasks.length} DONE`;
  const focusTime = useMemo(() => new Intl.DateTimeFormat('en-GB', {hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:overview?.timezone}), [overview?.timezone]);
  const focusLabel = focus && priority?.id === focus.task_id
    ? `FOCUS - UNTIL ${focusTime.format(new Date(focus.ends_at))}`
    : '';
  const emptyLabel = tasks.length ? 'All tasks done' : 'No tasks for today';
  const recommendation = (overview?.ai_suggestion ?? (sample ? 'Draft the outline, then focus for 25 min.' : '')).trim() || 'No suggestion yet.';
  const available = Boolean(overview || sample);
  const pinned = !sample && project;
  const snapshot = useMemo(() => pinned ? buildProjectDisplay(pinned, 'preview') : null, [pinned]);
  const transcript = snapshot ? snapshot.commands.flatMap(command => command[0] === 1 ? [command[5]] : []).join(' ') : available ? ['FOCUSDESK', dateLabel, 'Tasks', progress, focusLabel,
    ...visible.map(task => task.title), !visible.length && emptyLabel, hidden && `+${hidden} more`,
    'AI RECOMMENDATION', recommendation].filter(Boolean).join(' ') : '';
  return <section className="preview-card" aria-labelledby="preview-title">
    <div className="section-heading"><h2 id="preview-title" lang="en">E-Paper Preview</h2><span className="dimension-label">400 × 300</span></div>
    <div className="preview-controls">
      <div className="preview-source-options" role="group" aria-label="Preview content">
        <button type="button" aria-pressed={!sample} onClick={() => setSample(false)}>Current tasks</button>
        <button type="button" aria-pressed={sample} onClick={() => setSample(true)}>Multi-task example</button>
      </div>
      <div className="preview-appearance-controls" role="group" aria-label="Preview appearance">
        <button type="button" className="preview-appearance-toggle" aria-pressed={showAppearance}
          disabled={Boolean(snapshot)} onClick={toggleAppearance}>Display appearance</button>
        <select className="preview-mascot-picker" aria-label="Choose appearance" value={mascot.id}
          disabled={Boolean(snapshot) || !showAppearance} onChange={event => changeMascot(event.currentTarget.value)}>
          {mascots.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
        {onApplyAppearance && <button type="button" className="preview-appearance-toggle"
          disabled={sample || Boolean(snapshot) || applyingAppearance} onClick={() => void applyAppearance()}>
          {applyingAppearance ? "Applying…" : "Apply to e-paper"}
        </button>}
      </div>
    </div>
    <a className="device-stage" href="/simulator" target="_blank" rel="noreferrer"
      aria-label="Open the saved device image in a new tab" title="Open device simulator">
      <div className="device-frame">
      <div className="paper-design" role="img" aria-label="400 × 300 e-paper preview" aria-describedby="preview-transcript"
        data-width="400" data-height="300" data-source-revision={overview?.revision ?? ''} data-preview-mode={sample ? 'sample' : 'workspace'}>
        {snapshot ? <ProjectCanvas snapshot={snapshot} /> : available ? <div className="paper-layout" aria-hidden="true">
          <div className="paper-heading"><strong>FOCUSDESK</strong><span>{dateLabel}</span></div>
          <div className="paper-summary"><strong>Tasks</strong><span>{progress}</span></div>
          {showAppearance && <img className={mascot.id === 'whale-portrait' ? 'paper-mascot is-pixel-art' : 'paper-mascot'} src={mascot.url} alt="" width={mascot.width} height={mascot.height} />}
          {focusLabel && <div className="paper-focus-caption">{focusLabel}</div>}
          <div className="paper-tasks">{visible.map((task, index) => <div className={`paper-task${index === 0 ? ' is-current' : ''}`} key={task.id}>
            <span className="paper-task-check" /><span className="preview-task-title" title={task.title}>{task.title}</span>
          </div>)}{!visible.length && <p className="paper-empty">{emptyLabel}</p>}</div>
          {hidden > 0 && <div className="paper-more">+{hidden} more</div>}
          <div className="paper-recommendation"><strong>AI RECOMMENDATION</strong><p>{recommendation}</p></div>
        </div> : <div className="paper-waiting">Waiting for work state</div>}
      </div>
      </div>
    </a>
    {appearanceResult && <p className="preview-note" role="status">{appearanceResult}</p>}
    <div id="preview-transcript" className="sr-only">{transcript}</div>
    <div className="preview-status"><span className={draft ? 'draft-dot' : 'saved-dot'} /><strong>{pinned ? "Pinned to display:" + pinned.title + '」' : draft ? "Unsaved draft" : sample ? "Sample preview" : "Current task preview"}</strong></div>
    {project && onUnpin && <div className="preview-pin-actions">
      {sample && <span>Pinned to display:{project.title}」</span>}
      <button type="button" disabled={restoring} onClick={() => void unpin()}>{restoring ? "Restoring…" : "Restore overview"}</button>
    </div>}
    {error && project && <p role="alert">{error}</p>}
    <p className="preview-note">{pinned ? '模拟屏与设备读取同一份任务进度。' : sample ? '合成任务仅用于查看排版。' : '浏览器内随编辑更新，设备下次读取时使用已保存的任务内容。'}</p>
    <div className="display-colors" aria-label="E-paper colors"><span><i className="color-black" />Black</span><span><i className="color-white" />White</span><span><i className="color-yellow" />Yellow</span><span><i className="color-red" />Red</span></div>
    <a className="connection-link" href="/connect"><span lang="en">Devices</span> <span aria-hidden="true">↗</span></a>
  </section>;
}
