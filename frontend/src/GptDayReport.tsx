import { useCallback, useState } from 'react';
import type { DayPacket } from './data/review-packet';
import { reviewEvidenceTime, workspaceClock } from './data/workspace-clock';
import CodexHandoff from './CodexHandoff';
import { parseCodexReport, type ReviewClaim } from '../../contracts/codex-report';
import { parseKeptToolLookup, type ToolLookupResult } from '../../contracts/tool-lookup';
import ReviewToolSuggestion from './ReviewToolSuggestion';
import { downloadFile } from './data/download-file';
import { offlineDayReport, reportScope, type DayReportForReading } from './data/offline-day-report';

type Saved = DayReportForReading & { created: string; handoff?: string };
const storageKey = (date: string) => 'focusdesk.gpt-review.v1.' + date;

function savedFor(date: string): Saved | null {
  try {
    const value: Saved = JSON.parse(localStorage.getItem(storageKey(date)) || 'null');
    if (value?.date === date && typeof value.timezone === 'string' &&
        Number.isFinite(Date.parse(value.created)) && Number.isInteger(value.count) && value.count > 0 && Array.isArray(value.cited) &&
        value.cited.every(r => typeof r?.id === 'string' && typeof r.text === 'string' && typeof r.source === 'string' && Number.isFinite(Date.parse(r.at)))) {
      const report = parseCodexReport(value.report, new Set(value.cited.map(row => row.id)));
      if (!report) return null;
      workspaceClock(value.timezone);
      return {...value, report, lookup:report.toolNeed ? parseKeptToolLookup(value.lookup) : undefined};
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
  return null;
}

function ClaimView({ claim, saved }: { claim: ReviewClaim; saved: Saved }) {
  const sources = claim.ids.map(id => saved.cited.find(row => row.id === id)!);
  return <div className="gpt-claim"><p>{claim.text}</p>
    {sources.length > 0 && <details><summary>View {sources.length} sources</summary>
      <ul>{sources.map(row => <li key={row.id}>
        <small>{reviewEvidenceTime(row, saved.timezone)} · {row.source}</small><span>{row.text}</span>
      </li>)}</ul></details>}
  </div>;
}

export default function GptDayReport({ date, packet, onBusy, editing, onGenerated, onUseAdvice, adviceActionLabel }: {
  date: string; packet?: DayPacket; onBusy: (value: boolean) => void; editing:boolean; onGenerated:()=>void; onUseAdvice?:(date:string,text:string)=>void; adviceActionLabel?:string;
}) {
  const [stored, setStored] = useState(() => savedFor(date));
  const [fresh, setFresh] = useState<Saved | null>(null);
  const [saveError, setSaveError] = useState('');
  const view = fresh ?? stored;
  const currentSaved = !!view && stored?.created === view.created && JSON.stringify(view.lookup) === JSON.stringify(stored.lookup);
  const acceptHandoff = useCallback((value: unknown, id: string) => {
    if (!value || typeof value !== 'object') return false;
    const data = value as Saved;
    if (data.date !== date || !Number.isInteger(data.count) || data.count < 1 || !Array.isArray(data.cited) ||
        typeof data.timezone !== 'string' || !data.cited.every(row => typeof row?.text === 'string' &&
          typeof row.source === 'string' && typeof row.id === 'string' && Number.isFinite(Date.parse(row.at)))) return false;
    const report = parseCodexReport(data.report, new Set(data.cited.map(row => row.id)));
    if (!report) return false;
    try { workspaceClock(data.timezone); } catch { return false; }
    const saved = savedFor(date);
    setFresh(saved?.handoff === id ? saved : {date, created:new Date().toISOString(), count:data.count, timezone:data.timezone,
      ...(typeof data.available === 'number' && Number.isSafeInteger(data.available) && data.available >= data.count ? {available:data.available} : {}),
      report, cited:data.cited, handoff:id});
    setSaveError(''); onGenerated(); return true;
  }, [date, onGenerated]);
  function writeReport(candidate:Saved) {
    try {
      localStorage.setItem(storageKey(date), JSON.stringify(candidate));
      setStored(candidate); setSaveError('');
    } catch { setSaveError('此浏览器无法保存总结。你仍可在此处查看本次结果。'); }
  }
  function save() {
    if (!fresh) return;
    const current=savedFor(date);
    if (current?.created !== stored?.created || JSON.stringify(current?.lookup) !== JSON.stringify(stored?.lookup)) {
      setStored(current);setSaveError('另一页面刚更新了保存的总结。请核对后再决定是否替换。');return;
    }
    writeReport(fresh);
  }
  function keepLookup(query:string,result:ToolLookupResult) {
    const lookup=parseKeptToolLookup({query,result});
    if (!view?.report.toolNeed || !lookup) return;
    const candidate={...view,lookup};
    setFresh(candidate);
    const current=savedFor(date);
    if (current && (current.created !== view.created || (current.lookup && JSON.stringify(current.lookup)!==JSON.stringify(lookup)))) {
      setStored(current);setSaveError('这天已经保存了另一份总结或工具查询。当前结果可先下载，核对后也可以替换已存版本。');return;
    }
    writeReport(candidate);
  }
  return <div className="gpt-day-report">
    <CodexHandoff date={date} packet={editing ? packet : undefined} onReady={acceptHandoff} onPending={onBusy}/>
    {view && <article className="gpt-result" aria-label="GPT day summary">
      <header><h3>{view.date} · GPT day summary</h3>
        <small>{reportScope(view)} · {currentSaved ? "Saved in this browser" : "This result"}</small>
        <div><button type="button" className="review-link" onClick={() => downloadFile(
          new Blob([offlineDayReport(view)], {type:'text/html;charset=utf-8'}), 'FocusDesk-GPT-' + view.date + '.html'
        )}>Download summary and sources</button> <small>可在其他浏览器离线阅读</small></div></header>
      {view.report.facts.length > 0 && <section><h4>Today's progress</h4>
        {view.report.facts.map((claim, i) => <ClaimView key={i} claim={claim} saved={view}/>)}</section>}
      {view.report.advice && <section className="gpt-next"><h4>Try next time</h4><ClaimView claim={view.report.advice} saved={view}/>
        {onUseAdvice && <button type="button" className="review-link" onClick={() => onUseAdvice(view.date, view.report.advice!.text)}>
          {adviceActionLabel ?? "Use suggestion in experiment"}</button>}
      </section>}
      {view.report.limits && <section><h4>Unconfirmed</h4><ClaimView claim={view.report.limits} saved={view}/></section>}
      {view.report.toolNeed && <ReviewToolSuggestion key={view.created} reportKey={view.created} need={view.report.toolNeed} sources={view.cited} timezone={view.timezone} date={view.date}
        onUseAdvice={onUseAdvice} onKeepLookup={keepLookup} keptLookup={stored?.created === view.created ? stored.lookup : undefined}/>}
      {fresh && !currentSaved && <button type="button" className="review-link" onClick={save}>
        {stored ? "Replace saved summary" : "Save summary and sources"}</button>}
      {saveError && <p role="alert">{saveError}</p>}
    </article>}
  </div>;
}
