import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarEntry, CalendarSnapshot } from '../../contracts/calendar';
import { isTaskTitle } from '../../contracts/daily-overview';
import { deviceTaskLabel } from '../../contracts/device-task-label';
import { DeskIcon } from './DeskIcon';
import './task-calendar.css';

const endpoint = '/api/v1/calendar';
const dayMs = 86_400_000;
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const statusLabels = { scheduled: '已安排', waiting: '等待今日清单腾出位置', published: '已加入今日任务', done: '已完成', removed: '已移除' };
const sourceLabels = { mail: '邮件', canvas: 'Canvas', manual: '手动安排' };
const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const weekdayLabel = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'UTC' });
const dateOf = (value: string) => new Date(value + 'T00:00:00Z');
const dayOf = (value: Date | number) => {
  const iso = new Date(value).toISOString();
  return iso.startsWith('+') || iso.startsWith('-') || iso.startsWith('0000') ? '' : iso.slice(0, 10);
};
export function validDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') && Number.isFinite(+dateOf(value)) && dayOf(dateOf(value)) === value;
}
function monthDays(day: string) {
  const start = dateOf(day.slice(0, 7) + '-01');
  const first = +start - ((start.getUTCDay() + 6) % 7) * dayMs;
  start.setUTCMonth(start.getUTCMonth() + 1);
  return Array.from({ length: Math.ceil((+start - first) / dayMs / 7) * 7 }, (_, i) => dayOf(first + i * dayMs));
}
function adjacentMonth(day: string, step: number) {
  const date = dateOf(day.slice(0, 7) + '-01');
  date.setUTCMonth(date.getUTCMonth() + step + 1, 0);
  date.setUTCDate(Math.min(date.getUTCDate(), Number(day.slice(-2))));
  return dayOf(date);
}
function deadline(entry: CalendarEntry, timezone: string) {
  if (entry.dueAt) return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone, year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(entry.dueAt));
  return entry.dueDate ? fullDate.format(dateOf(entry.dueDate)) : '未指定';
}

interface Props { active: boolean; date: string; onDate: (day: string) => void; onChange: () => void }
export default function TaskCalendar({ active, date, onDate, onChange }: Props) {
  const [snapshot, setSnapshot] = useState<CalendarSnapshot | null>(null);
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState<{ entry: CalendarEntry; revision: string; day: string; mode: 'create' | 'rename' | 'move' | 'remove' } | null>(null);
  const request = useRef(0);
  const busy = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  const agenda = useRef<HTMLElement>(null);
  const refresh = useCallback(async () => {
    if (busy.current) return;
    const current = ++request.current;
    try {
      const response = await fetch(endpoint, { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error();
      const data: CalendarSnapshot = await response.json();
      if (current === request.current) { setSnapshot(data); setReadError(''); }
    } catch {
      if (current === request.current) setReadError('暂时无法读取任务日历。');
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    return () => { ++request.current; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [active, refresh]);
  const selected = date || snapshot?.today || '';
  const dates = useMemo(() => selected ? monthDays(selected) : [], [selected]);
  const byDate = useMemo(() => {
    const days = new Map<string, CalendarEntry[]>();
    for (const entry of snapshot?.entries ?? []) {
      if (entry.status === 'removed') continue;
      if (!days.has(entry.plannedDate)) days.set(entry.plannedDate, []);
      days.get(entry.plannedDate)!.push(entry);
    }
    return days;
  }, [snapshot]);
  const entries = byDate.get(selected) ?? [];
  const selectedMonth = selected.slice(0, 7);
  const monthCount = dates.reduce((count, day) =>
    day.startsWith(selectedMonth) ? count + (byDate.get(day)?.length ?? 0) : count, 0);
  const dateLabel = selected ? fullDate.format(dateOf(selected)) : '';
  function choose(day: string, keyboard = false) {
    if (busy.current || !validDay(day)) return;
    onDate(day); setEdit(current => current?.mode === 'create' ? { ...current, day } : null); setError(''); setNotice('');
    if (keyboard) requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>('[data-date="' + day + '"]')?.focus());
  }
  function closeEditor() {
    setEdit(null);
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (!agenda.current || agenda.current.closest('[hidden]') ||
          (focused && focused !== document.body && !agenda.current.contains(focused))) return;
      const original = edit && agenda.current?.querySelector<HTMLButtonElement>(
        `[data-entry-id="${edit.entry.id}"] [data-edit-mode="${edit.mode}"]`);
      (original || agenda.current?.querySelector<HTMLButtonElement>('.calendar-add'))?.focus({ preventScroll: true });
    });
  }
  async function save() {
    if (!edit || busy.current) return;
    const plannedDay = edit.mode === 'create' ? selected : edit.day;
    if (((edit.mode === 'create' || edit.mode === 'rename') && !isTaskTitle(edit.entry.title)) ||
        (edit.mode !== 'remove' && !validDay(plannedDay))) return;
    busy.current = true; ++request.current; setSaving(true); setError(''); setNotice('');
    const { status: _status, ...item } = edit.entry;
    const original = snapshot?.entries.find(row => row.id === item.id);
    if (edit.mode === 'create' || edit.mode === 'rename') {
      item.title = item.title.trim();
      if (!original || original.deviceTitle === deviceTaskLabel(original)) item.deviceTitle = deviceTaskLabel(item);
    }
    try {
      const body = edit.mode === 'remove' ? { revision: edit.revision, id: item.id } :
        { revision: edit.mode === 'create' && snapshot ? snapshot.revision : edit.revision, entry: { ...item, plannedDate: plannedDay } };
      const response = await fetch(endpoint, { method: edit.mode === 'remove' ? 'DELETE' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409 && edit.mode !== 'create') closeEditor();
        throw new Error(data.error || '保存失败，请重试。');
      }
      setSnapshot(data); closeEditor(); setReadError('');
      if (edit.mode !== 'remove') onDate(plannedDay);
      setNotice(edit.mode === 'remove' ? '已移除这项安排。' : edit.mode === 'create' ? '已添加到所选日期。' : edit.mode === 'rename' ? '待办名称已更新。' : '计划日期已更新。');
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
    } finally {
      busy.current = false; setSaving(false); void refresh();
    }
  }
  function beginCreation() {
    if (!snapshot) return;
    setError('');
    setNotice('');
    setEdit({
      entry: { id: 'cal-' + crypto.randomUUID(), title: '', deviceTitle: '', plannedDate: selected,
        dueDate: null, dueAt: null, source: 'manual', status: 'scheduled' },
      day: selected, revision: snapshot.revision, mode: 'create',
    });
  }
  const titleField = edit && (edit.mode === 'create' || edit.mode === 'rename') && <label>
    {edit.mode === 'create' ? '新待办名称' : '待办名称'}
    <input autoFocus value={edit.entry.title} disabled={saving}
      aria-invalid={!!edit.entry.title && !isTaskTitle(edit.entry.title)}
      aria-describedby={edit.entry.title && !isTaskTitle(edit.entry.title) ? 'calendar-title-error' : undefined}
      onChange={event => setEdit({ ...edit, entry: { ...edit.entry, title: event.target.value } })}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
      }}/>
    {!!edit.entry.title && !isTaskTitle(edit.entry.title) &&
      <small id="calendar-title-error" role="status">请输入 1–40 个字符的任务名称。</small>}
  </label>;
  return <section className="task-calendar" aria-labelledby="calendar-title">
    <header className="desk-masthead">
      <div>
        <h1 id="calendar-title" lang="en">Task Calendar</h1>
        <p className="desk-date">待办按计划日期同步至今日任务和电子屏。</p>
      </div>
      <a className="calendar-mail" href="/mail/preview" target="_blank" rel="noreferrer">
        <DeskIcon name="mail" size={16}/>从邮件安排<DeskIcon name="arrow-up-right" size={14}/>
      </a>
    </header>
    {readError && <p className="calendar-feedback" role="alert">{readError} <button type="button" onClick={refresh}>重试</button></p>}
    {!snapshot && !readError && <p className="calendar-feedback" role="status">正在读取日历…</p>}
    {snapshot && selected && <div className="calendar-layout">
      <section className="calendar-month" aria-label="按月查看">
        <header className="calendar-toolbar">
          <div>
            <h2 aria-label={selected.slice(0, 4) + '年' + Number(selected.slice(5, 7)) + '月'}>
              <span className="calendar-month-name">{Number(selected.slice(5, 7))}月</span>
              <span className="calendar-year">{selected.slice(0, 4)}年</span>
            </h2>
            <p>本月 {monthCount} 项待办</p>
          </div>
          <div className="calendar-paging">
            <button className="calendar-today" type="button" disabled={saving} onClick={() => choose(snapshot.today)}>今天</button>
            <button type="button" aria-label="上个月" disabled={saving || !adjacentMonth(selected, -1)}
              onClick={() => choose(adjacentMonth(selected, -1))}><DeskIcon name="chevron-left" size={16}/></button>
            <button type="button" aria-label="下个月" disabled={saving || !adjacentMonth(selected, 1)}
              onClick={() => choose(adjacentMonth(selected, 1))}><DeskIcon name="chevron-right" size={16}/></button>
          </div>
        </header>
        <div className="calendar-week" aria-hidden="true">{weekdays.map(label => <span key={label}>周{label}</span>)}</div>
        <div className="calendar-days" ref={grid} role="group" aria-label="选择计划日期">{dates.map((day, index) => {
          if (!day) return <span className="calendar-blank-day" aria-hidden="true" key={'outside-' + index}/>;
          const items = byDate.get(day) ?? [];
          return <button type="button" key={day} data-date={day} aria-label={fullDate.format(dateOf(day)) + '，' + items.length + ' 项待办'}
            aria-pressed={selected === day} aria-current={day === snapshot.today ? 'date' : undefined}
            data-adjacent={!day.startsWith(selectedMonth)} tabIndex={selected === day ? 0 : -1} disabled={saving}
            onClick={() => choose(day)} onKeyDown={event => {
              const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
              if (delta) { event.preventDefault(); choose(dayOf(+dateOf(day) + delta * dayMs), true); }
            }}>
            <span className="calendar-day-top">
              <span className="calendar-day-number">{Number(day.slice(-2))}</span>
              {day === snapshot.today && <span className="calendar-today-label" aria-hidden="true">今天</span>}
            </span>
            {items.length > 0 && <span className="calendar-events" aria-hidden="true" title={items[0].title}>
              <span className="calendar-first">{items[0].title}</span>
              {items.length > 1 && <span className="calendar-more">+{items.length - 1}</span>}
              <span className="calendar-count">{items.length} 项</span>
            </span>}
          </button>;
        })}</div>
      </section>
      <section className="calendar-agenda" aria-label="当日安排" ref={agenda}>
        <header className="calendar-agenda-header">
          <div className="calendar-agenda-caption"><DeskIcon name="list" size={15}/>当日安排</div>
          <div className="calendar-agenda-date">
            <h2 aria-label={dateLabel}>{Number(selected.slice(5, 7))}月{Number(selected.slice(-2))}日</h2>
            <span>{selected === snapshot.today ? '今天 · ' : ''}{weekdayLabel.format(dateOf(selected))}</span>
          </div>
          <div className="calendar-agenda-controls">
            <span>{entries.length} 项待办</span>
            {edit?.mode !== 'create' && <button className="calendar-primary calendar-add" type="button"
              disabled={saving} onClick={beginCreation}><DeskIcon name="plus" size={16}/>添加待办</button>}
          </div>
        </header>
        {edit?.mode === 'create' && <form className="calendar-form calendar-create"
          onSubmit={event => { event.preventDefault(); void save(); }}>
          {titleField}
          <div className="calendar-form-actions">
            <button className="calendar-primary" type="submit" disabled={saving || !isTaskTitle(edit.entry.title)}>保存待办</button>
            <button type="button" disabled={saving} onClick={closeEditor}>取消</button>
          </div>
        </form>}
        {!entries.length && edit?.mode !== 'create' && <div className="calendar-empty">
          <span aria-hidden="true"><DeskIcon name="calendar" size={24}/></span>
          <p>这一天还没有安排。</p>
        </div>}
        {!!entries.length && <ul className="calendar-entries">{entries.map(entry => <li key={entry.id} data-entry-id={entry.id}>
          <div className="calendar-source">
            <span>{sourceLabels[entry.source]}</span>
            <span className="calendar-status" data-status={entry.status}>{statusLabels[entry.status]}</span>
          </div>
          <h3>{entry.title}</h3>
          {(entry.dueDate || entry.dueAt) && <p className="calendar-due">
            <span>原定截止</span> <span>{deadline(entry, snapshot.timezone)}</span>
          </p>}
          <details className="calendar-entry-details">
            <summary>详情</summary>
            <dl>
              {!entry.dueDate && !entry.dueAt && <><dt>原定截止</dt><dd>未指定</dd></>}
              <dt>屏幕标题</dt><dd lang="en">{entry.deviceTitle}</dd>
              {entry.sourceTitle && entry.sourceTitle !== entry.title && <><dt>来源标题</dt><dd>{entry.sourceTitle}</dd></>}
            </dl>
          </details>
          {edit?.entry.id === entry.id ? <form className="calendar-form" onSubmit={event => { event.preventDefault(); void save(); }}>
            {edit.mode === 'remove' ? <p>从日历移除这项待办？</p> : edit.mode === 'rename' ? titleField :
              <label>新的计划日期<input autoFocus type="date" required value={edit.day} disabled={saving}
                onChange={event => setEdit({ ...edit, day: event.target.value })}/></label>}
            <div className="calendar-form-actions">
              <button className={edit.mode === 'remove' ? 'calendar-danger' : 'calendar-primary'} type="submit"
                disabled={saving || (edit.mode === 'rename' && (!isTaskTitle(edit.entry.title) || edit.entry.title === entry.title)) ||
                  (edit.mode !== 'remove' && !validDay(edit.day))}>
                {edit.mode === 'remove' ? '确认移除' : edit.mode === 'rename' ? '保存名称' : '保存日期'}
              </button>
              <button autoFocus={edit.mode === 'remove'} type="button" disabled={saving} onClick={closeEditor}>取消</button>
            </div>
          </form> : entry.status !== 'done' && <div className="calendar-actions">
            {([{ mode: 'rename', label: '改名' }, { mode: 'move', label: '改期' }, { mode: 'remove', label: '移除' }] as const)
              .filter(action => entry.source === 'manual' || action.mode !== 'rename')
              .map(({ mode, label }) => <button type="button" key={mode} data-edit-mode={mode} disabled={saving} onClick={() => {
                setNotice(''); setError('');
                setEdit({ entry, revision: snapshot.revision, day: entry.plannedDate, mode });
              }}>{label}</button>)}
          </div>}
        </li>)}</ul>}
        {error && <p className="calendar-feedback" role="alert">{error}</p>}
        {notice && <p className="calendar-feedback" role="status">{notice}</p>}
      </section>
    </div>}
  </section>;
}
