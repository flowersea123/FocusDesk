import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { reviewSnapshot, selectPacket } from './data/review-packet';
import { reviewEvidenceTime } from './data/workspace-clock';
import GptDayReport from './GptDayReport';
import {downloadFile as download} from './data/download-file';
import {readableReviewDay, reviewMaterials} from '../../contracts/review-material';

const categories = [
  ['all', "All sources"], ['observations', "Screen and manual records"], ['aiSessions', "AI conversation"],
  ['sessions', "Focus time"], ['appSessions', "Foreground windows"], ['captureGaps', "Recording gaps"],
] as const;
const pageSize = 20;
const isExperiment = (row: { id: string }) => row.id.startsWith('/experiments/');

export default function ReviewExport({ date, onUseAdvice, adviceActionLabel, feedbackPlanDate }: {
  date: string; onUseAdvice?:(date:string,text:string)=>void; adviceActionLabel?:string; feedbackPlanDate?:string
}) {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof reviewSnapshot>>>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const [showOriginals, setShowOriginals] = useState(false);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [picking, setPicking] = useState(true);
  const showResult = useCallback(() => setPicking(false), []);
  const pending = useCallback((value: boolean) => { setGenerating(value); if (value) setPicking(false); }, []);
  const [error, setError] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const request = useRef<AbortController | null>(null);
  const linkedInput = useRef<HTMLInputElement>(null);
  const focusLinkedFeedback = useRef(false);
  const heading = useId();
  useEffect(() => () => request.current?.abort(), []);

  const open = useCallback(async (planDate?:string) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setError('');
    try {
      const data = await reviewSnapshot(date, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
      if (!controller.signal.aborted) {
        const rows = data.packet.days[0].records;
        const linkedIndex = planDate ? rows.filter(isExperiment).findIndex(row=>row.id === '/experiments/'+planDate+'/outcome') : -1;
        setFilter(linkedIndex >= 0 || (rows.length > 0 && rows.every(isExperiment)) ? 'experiments' : 'all');
        setPage(linkedIndex >= 0 ? Math.floor(linkedIndex / pageSize) : 0);
        focusLinkedFeedback.current = linkedIndex >= 0;
        if (planDate && linkedIndex < 0) setError('这天的材料里没有找到所选的反馈。');
        setSnapshot(data);
        setPicking(true);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error && e.message.startsWith("Returned records") ? e.message : '没有取到当日记录。请确认本机工作台在线后重试。');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
      request.current = null;
    }
  }, [date]);
  useEffect(() => {
    if (!feedbackPlanDate) return;
    const frame = requestAnimationFrame(() => { void open(feedbackPlanDate); });
    return () => cancelAnimationFrame(frame);
  }, [feedbackPlanDate, open]);
  useEffect(() => {
    if (snapshot && focusLinkedFeedback.current) {
      linkedInput.current?.focus({preventScroll:true});
      linkedInput.current?.closest('label')?.scrollIntoView?.({block:'center'});
      focusLinkedFeedback.current = false;
    }
  }, [snapshot]);
  function close() {
    setSnapshot(undefined); setSelected(new Set()); setFilter('all'); setSearch(''); setOnlySelected(false); setShowOriginals(false); setPage(0); setDownloaded(false); setError('');
  }
  const day = snapshot?.packet.days[0];
  const packet = useMemo(() => snapshot ? selectPacket(snapshot.packet, selected) : undefined, [snapshot, selected]);
  const activities = useMemo(() => (day?.records ?? []).filter(row => !isExperiment(row)), [day]);
  const experimentCount = (day?.records.length ?? 0) - activities.length;
  const materials = useMemo(() => reviewMaterials(activities), [activities]);
  const filtering = filter !== 'all' || !!search.trim() || onlySelected;
  const compact = materials.repeatedIds.size > 0 && !filtering && !showOriginals;
  const visible = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return (day?.records ?? []).filter(row => (!onlySelected || selected.has(row.id)) &&
      (!compact || materials.contentIds.has(row.id)) &&
      (filter === 'all' ? onlySelected || !isExperiment(row) : row.id.startsWith('/' + filter + '/')) &&
      (!term || (row.text + '\n' + row.source + '\n' + row.id).toLocaleLowerCase().includes(term)));
  }, [day, filter, search, onlySelected, selected, compact, materials]);
  const actualPage = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1));
  const rows = visible.slice(actualPage * pageSize, (actualPage + 1) * pageSize);
  function change(ids: string[], checked: boolean) {
    setSelected(before => {
      const next = new Set(before);
      for (const id of ids) { if (checked) next.add(id); else next.delete(id); }
      return next;
    });
    setDownloaded(false);
  }
  function exportSelected() {
    if (!packet || !selected.size) return;
    const json = JSON.stringify({...packet, days: [readableReviewDay(packet.days[0])]}, null, 2);
    download(new Blob([json], { type: 'application/json' }), 'FocusDesk-Codex-' + date + '.json');
    setDownloaded(true);
  }
  return <section className="review-export" aria-labelledby={heading}>
    <h2 id={heading}>Review this day with GPT</h2>
    {!snapshot && !generating && <>
      <p>看看今天推进了哪几件事、还差哪一步，以及下次怎样少一次返工。</p>
      <button type="button" className="review-link" disabled={loading} onClick={() => void open(error ? feedbackPlanDate : undefined)}>
        {loading ? "Reading daily records…" : error ? "Retry loading materials" : "Select review materials"}</button>
      {error && <p role="alert">{error}</p>}
    </>}
    {snapshot && day && picking && <>
      <p><strong>Selected {selected.size} / {day.records.length} records</strong> · 选材只在本机，需在 Codex 点击发送才提交。</p>
      {error && <p role="status">{error}</p>}
      {day.coverage.aiUnavailable && <p>这次未能取得 AI 对话记录。</p>}
      <fieldset disabled={generating} className="review-export-picker">
      <legend className="sr-only">Select records for GPT</legend>
      {experimentCount > 0 && <p className="review-experiment-choice">
        {filter !== 'experiments' ? <button type="button" className="review-link" onClick={() => {
          setFilter('experiments'); setSearch(''); setOnlySelected(false); setPage(0);
        }}>Select experiment plans and feedback · {experimentCount} records</button> : <strong>Experiment plans and feedback</strong>}
        {' '}勾选本人反馈时，会一并附上它对应的计划。
      </p>}
      {((!filtering && activities.length > 0) || selected.size > 0) && <div className="review-export-actions">
      {!filtering && !!materials.contentIds.size && <button type="button" className="review-link" onClick={() => change([...materials.contentIds], true)}>Select records with content {materials.contentIds.size} records</button>}
      {!filtering && activities.length > 0 && <button type="button" className="review-link" disabled={activities.every(row=>selected.has(row.id))}
        onClick={() => change(activities.map(row => row.id), true)}>{experimentCount ? "Select all activity" : "Select entire day"} {activities.length} records</button>}
      {selected.size > 0 && <button type="button" className="review-link" onClick={() => { setSelected(new Set()); setPage(0); setOnlySelected(false); setDownloaded(false); }}>Clear selection</button>}
      </div>}
      {!filtering && materials.repeatedIds.size > 0 && <p>
        {compact ? '这里先列有具体内容的记录，已收起 ' + materials.repeatedIds.size + ' 条同轮重复摘录。' : '当前列出全部原始记录。'}
        {' '}<button type="button" className="review-link" onClick={() => { setShowOriginals(!showOriginals); setPage(0); }}>
          {compact ? "View all original records" : "Only records with content"}</button></p>}
      <div className="review-export-filters">
        <label>Record source <select value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
          {categories.map(([value, label]) => <option key={value} value={value}>{value === 'all' && experimentCount ? "All activity records" : label}</option>)}
          {experimentCount > 0 && <option value="experiments">Experiment plans and feedback</option>}
        </select></label>
        <label>Find content <input type="search" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }}/></label>
        <label><span>Filter</span><span><input type="checkbox" checked={onlySelected} onChange={e => { setOnlySelected(e.target.checked); setPage(0); }}/>Selected only</span></label>
      </div>
      {(filter !== 'all' || !!search.trim()) && !onlySelected && visible.length > 0 && <button type="button" className="review-link"
        onClick={() => change(visible.map(row => row.id), true)}>Select all {visible.length} matching records</button>}
      {!!rows.length && <label className="review-export-select"><input type="checkbox"
        checked={rows.every(row => selected.has(row.id))}
        onChange={e => change(rows.map(row => row.id), e.target.checked)}/>Select page {rows.length} records</label>}
      <ul className="review-export-rows">{rows.map(row => {
        const preview = compact && materials.previews.get(row.id);
        return <li key={row.id}>
        <label><input type="checkbox" checked={selected.has(row.id)} onChange={e => change([row.id], e.target.checked)}
          ref={feedbackPlanDate && row.id === '/experiments/'+feedbackPlanDate+'/outcome' ? linkedInput : undefined}/>
          <span><small>{reviewEvidenceTime(row, day.timezone, preview ? preview.at : row.at)} · {row.source}</small>
            <span>{preview ? preview.text : row.text}</span></span>
        </label>
        {preview && <details className="review-row-original"><summary>Verify source record</summary><p>{row.text}</p></details>}
      </li>})}</ul>
      {!rows.length && <p>{day.records.length ? '没有符合条件的记录。' : '这一天没有可用于复盘的活动记录。'}</p>}
      {visible.length > pageSize && <div className="review-export-actions">
        <button type="button" disabled={!actualPage} onClick={() => setPage(actualPage - 1)}>Previous page</button>
        <span>{actualPage + 1} / {Math.ceil(visible.length / pageSize)}</span>
        <button type="button" disabled={(actualPage + 1) * pageSize >= visible.length} onClick={() => setPage(actualPage + 1)}>Next page</button>
      </div>}
      </fieldset>
    </>}
    <GptDayReport date={date} packet={packet} onBusy={pending} editing={picking} onGenerated={showResult} onUseAdvice={onUseAdvice} adviceActionLabel={adviceActionLabel}/>
    {snapshot && day && <>
      {!picking && !generating && <button type="button" className="review-link" onClick={() => setPicking(true)}>Adjust selection</button>}
      {!generating && <button type="button" className="review-link" onClick={close}>Close selection</button>}
      <details className="review-export-backup"><summary>Download materials and plugin</summary>
        <p>下载勾选的材料，添加到 Codex 后输入“帮我复盘这一天”。也可以安装 FocusDesk 日复盘插件。</p>
        <button type="button" className="review-link" disabled={!selected.size} onClick={exportSelected}>Download selected {selected.size} records</button>
        {' · '}<a href="/focusdesk-codex-review.zip" download>Download Codex plugin</a>
      {downloaded && <p role="status">请将 FocusDesk-Codex-{date}.json 添加到你的 Codex 对话，输入“请按附件里的复盘要求总结这一天”。</p>}
      </details>
      <details className="review-export-backup"><summary>Save full day review locally</summary>
        <p>备份包含本次读取的全部原始字段和未勾选的私人内容。{experimentCount > 0 && '当天填写的反馈及对应计划也在其中。'}已漏采的画面和未保存的对话原文无法恢复。</p>
        <button type="button" className="review-link" onClick={() => download(snapshot.raw, 'FocusDesk-private-' + date + '.json')}>Download private backup</button>
      </details>
    </>}
  </section>;
}
