import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FocusReview } from '../../contracts/focus-review';

const endpoint = '/api/v1/focus-review';

async function responseMessage(response: Response) {
  try {
    const body = await response.json();
    if (typeof body.error === 'string') return body.error;
    if (typeof body.error?.message === 'string') return body.error.message;
    if (typeof body.message === 'string') return body.message;
  } catch { /* Some local proxies respond with text when the Hub is down. */ }
  return 'Hub 请求失败（' + response.status + '）。';
}

export function canEditReviewExperiment(review:FocusReview) {
  return !!review.experiment || !review.earliestNewExperimentDate || review.date >= review.earliestNewExperimentDate;
}

export type ExperimentIntent = {date:string; token:number; target:'plan'|'outcome'; advice?:string};
type ExperimentDraft = {plan:string; outcome:string; revision:string};
const draftKey = 'focusdesk.review.experiment-drafts';
function savedDrafts(): [string, ExperimentDraft][] {
  try {
    const rows = JSON.parse(sessionStorage.getItem(draftKey) || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => Array.isArray(row) && /^\d{4}-\d{2}-\d{2}$/.test(row[0]) &&
      typeof row[1]?.plan === 'string' && typeof row[1]?.outcome === 'string' && typeof row[1]?.revision === 'string').slice(-90);
  } catch { return []; }
}

function experimentStatus(experiment:FocusReview['experiment'], dirty:boolean) {
  if (dirty) return '草稿未保存';
  if (!experiment?.plan) return '还没有保存实验';
  if (!experiment.outcome.trim()) return '计划已保存，待复查';
  return experiment.reviewedOn ? '已在 ' + experiment.reviewedOn + ' 记录感受' : '已记录复查结果';
}

export function ReviewExperimentEditor({ review, refresh, intent, onChooseFeedback }: { review: FocusReview; refresh: () => void; intent:ExperimentIntent|null;
  onChooseFeedback?:(reviewedOn:string, planDate:string)=>void }) {
  const canCreate = canEditReviewExperiment(review);
  const base:ExperimentDraft = {plan:review.experiment?.plan ?? '', outcome:review.experiment?.outcome ?? '', revision:review.experiment?.revision ?? 'none'};
  const [draft, updateDraft] = useState<ExperimentDraft | null>(() => savedDrafts().find(([day]) => day === review.date)?.[1] ?? null);
  function setDraft(value: ExperimentDraft | null) {
    updateDraft(value);
    try {
      const rows = savedDrafts().filter(([day]) => day !== review.date);
      if (value) rows.push([review.date,value]);
      if (rows.length) sessionStorage.setItem(draftKey,JSON.stringify(rows.slice(-90)));
      else sessionStorage.removeItem(draftKey);
    } catch { /* A restricted tab can still edit and save to the Hub. */ }
  }
  const [pendingWrite, setPendingWrite] = useState<'save'|'delete'|null>(null);
  const busy = pendingWrite !== null;
  const feedbackDate = !draft && !busy && review.experiment?.outcome.trim() ? review.experiment.reviewedOn : undefined;
  const deleting = pendingWrite === 'delete';
  const [deleteRevision, setDeleteRevision] = useState<string|null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const section = useRef<HTMLElement>(null);
  const planInput = useRef<HTMLTextAreaElement>(null);
  const outcomeInput = useRef<HTMLTextAreaElement>(null);
  const handledIntent = useRef<number|null>(null);
  const [pendingAdvice, setPendingAdvice] = useState<string|null>(null);
  const current = draft ?? base;
  const conflict = draft !== null && draft.revision !== base.revision;
  const deleteChanged = deleteRevision !== null && deleteRevision !== base.revision;
  const hasResult = !!(current.outcome.trim() || base.outcome.trim());
  useEffect(() => () => request.current?.abort(), []);
  function focusEditor(target:'plan'|'outcome') {
    section.current?.scrollIntoView?.({behavior:'smooth',block:'start'});
    (target === 'plan' ? planInput : outcomeInput).current?.focus({preventScroll:true});
  }
  useLayoutEffect(() => {
    if (!canCreate || !intent || intent.date !== review.date || handledIntent.current === intent.token) return;
    handledIntent.current = intent.token;
    if (intent.advice !== undefined) {
      if (draft !== null || base.plan.trim() || base.outcome.trim() || request.current) {
        setPendingAdvice(intent.advice);
      } else {
        setDraft({...current, plan:intent.advice});
        setFailed(false);
        setMessage('建议已填入草稿。可以修改，点击“保存实验”后才会保存。');
      }
    }
    focusEditor(intent.target);
  }, [intent, review.date]);

  function edit(change: Partial<Pick<typeof current, 'plan' | 'outcome'>>) {
    setMessage('');
    setDraft({ ...current, ...change });
  }

  async function writeExperiment(action: 'save' | 'delete') {
    if (request.current || conflict) return;
    const remove = action === 'delete';
    let payload;
    if (remove) {
      if (!review.experiment || deleteRevision === null || deleteChanged) return;
      payload = { date: review.date, revision: deleteRevision };
    } else {
      if (!canCreate || !draft || !draft.plan.trim() || draft.plan.length > 240 || draft.outcome.length > 480) return;
      payload = { date: review.date, plan: draft.plan, outcome: draft.outcome, revision: draft.revision };
    }
    const controller = new AbortController();
    request.current = controller;
    setPendingWrite(action); setMessage('');
    try {
      const response = await fetch(endpoint + '/experiment', {
        method: remove ? 'DELETE' : 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 409) { setDeleteRevision(null); refresh(); }
        throw new Error(await responseMessage(response));
      }
      if (!controller.signal.aborted) {
        setDraft(null); setDeleteRevision(null); setFailed(false);
        if (remove) setPendingAdvice(null);
        setMessage(remove ? '已删除这一天的计划、结果和本标签页草稿。' : '实验已保存。');
        refresh();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailed(true); setMessage(error instanceof Error ? error.message : '更改未能保存，草稿仍可重试。');
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPendingWrite(null);
    }
  }

  if (!canCreate) return <section className="review-experiment" aria-labelledby="review-experiment-title">
    <h3 id="review-experiment-title" lang="en">Improvement Experiment</h3>
    <p>这一天已超出新建实验的日期范围。可以把 GPT 建议带到今天，再编辑和保存。</p>
    {message && <p role={failed ? 'alert' : 'status'}>{message}</p>}
    {draft && <div className="review-advice-choice">
      <p>此前未保存的草稿仍保留在此标签页，可手动复制到今天。</p>
      <label>此前未保存的计划<textarea readOnly value={draft.plan}/></label>
      {draft.outcome && <label>此前未保存的结果<textarea readOnly value={draft.outcome}/></label>}
    </div>}
  </section>;

  return <section ref={section} className="review-experiment" aria-labelledby="review-experiment-title">
    <h3 id="review-experiment-title" lang="en">Improvement Experiment</h3>
    <p className="experiment-state">{experimentStatus(review.experiment, draft !== null)}</p>
    {pendingAdvice !== null && <div className="review-advice-choice" role="region" aria-label="确认如何采用 GPT 建议">
      <p role="status">{hasResult ? '已有复查结果，原计划和结果都保留。建议放在这里供对照，请手动调整。' : '已有计划或未保存的草稿，暂未改动。'}</p>
      <p className="review-advice-text">{pendingAdvice}</p>
      {!hasResult && <button type="button" disabled={busy} onClick={() => {
        edit({plan:pendingAdvice}); setPendingAdvice(null); setFailed(false);
        setMessage('建议已填入草稿，尚未保存。'); focusEditor('plan');
      }}>用这条建议替换计划</button>}
      <button type="button" onClick={() => setPendingAdvice(null)}>不采用，保留现有内容</button>
    </div>}
    <form onSubmit={e => { e.preventDefault(); void writeExperiment('save'); }}>
      {!current.plan && !current.outcome && !draft && review.suggestion && review.suggestion.action.length <= 240 &&
        <button type="button" className="review-link" onClick={() => edit({ plan: review.suggestion!.action })}>采用本机回顾的建议</button>}
      <label>下一次尝试
        <textarea ref={planInput} value={current.plan} disabled={busy} rows={3} aria-describedby="experiment-plan-count" aria-invalid={current.plan.length > 240}
          placeholder="例如：写报告前先列三条结论，计时结束时检查写完了几条。"
          onChange={e => edit({ plan: e.target.value })} />
      </label>
      <p id="experiment-plan-count" className={current.plan.length > 240 ? 'review-error' : 'experiment-count'}>
        {current.plan.length} / 240 字{current.plan.length > 240 ? '。建议已完整保留，请先自行精简到 240 字以内再保存。' : ''}</p>
      <label>复查结果 <span>（可稍后填写）</span>
        <textarea ref={outcomeInput} value={current.outcome} disabled={busy} maxLength={480} rows={2} aria-describedby="experiment-outcome-help"
          placeholder="实际做到了什么？下次保留或调整什么？" onChange={e => edit({ outcome: e.target.value })} />
      </label>
      <p id="experiment-outcome-help" className="experiment-count">还没试过，可以先留空，之后仍可复查。</p>
      {conflict && <div className="review-conflict" role="alert">
        <p>这项实验刚在其他窗口更新。最新计划为“{base.plan}”。</p>
        {base.outcome && <p>最新复查结果为“{base.outcome}”。</p>}
        <button type="button" onClick={() => { setDraft(null); setMessage(''); }}>读取最新记录</button>
        <button type="button" onClick={() => { setDraft({ ...current, revision: base.revision }); setMessage(''); }}>保留我的草稿</button>
      </div>}
      <div className="review-save">
        <button type="submit" disabled={!draft || !draft.plan.trim() || current.plan.length > 240 || current.outcome.length > 480 || busy || conflict}>{busy && !deleting ? '正在保存…' : '保存实验'}</button>
        {draft && !busy && !conflict && <button type="button" className="review-link" onClick={() => { setDraft(null); setMessage(''); }}>放弃草稿</button>}
        {message && <span role={failed ? 'alert' : 'status'}>{message}</span>}
      </div>
    </form>
    {onChooseFeedback && feedbackDate && feedbackDate !== review.date && <p><button type="button" className="review-link review-feedback-link"
      onClick={() => onChooseFeedback(feedbackDate, review.date)}>去 {feedbackDate} 的 GPT 复盘选择这条反馈</button></p>}
    {review.experiment?.plan && <div>
      {deleteRevision === null ? <>
        <button type="button" className="review-link" disabled={busy || conflict} onClick={() => { setDeleteRevision(base.revision); setMessage(''); }}>
          删除已存计划</button>
        {conflict && <p className="experiment-count">请先核对上方版本冲突，再删除已存计划。</p>}
      </> : <div className="review-conflict" role="region" aria-label="确认删除已存计划">
        <p>将删除 {review.date} 的已存计划：“{base.plan}”。</p>
        {base.outcome && <p>已有复查结果：“{base.outcome}”。</p>}
        <p>这一天的已存计划、已有结果和本标签页未保存的草稿都会移除，不能撤销。</p>
        {deleteChanged && <p role="alert">计划刚在其他窗口更新，请取消删除，先核对最新内容。</p>}
        <button type="button" disabled={busy || conflict || deleteChanged} onClick={() => void writeExperiment('delete')}>
          {deleting ? '正在删除…' : '确认删除计划和结果'}</button>
        <button type="button" disabled={busy} onClick={() => { setDeleteRevision(null); setMessage(''); focusEditor('plan'); }}>取消删除</button>
      </div>}
    </div>}
  </section>;
}

export function ReviewExperimentEntry({review,onOpen}: {
  review:FocusReview;
  onOpen:(date:string,target:'plan'|'outcome')=>void;
}) {
  const canCreate = canEditReviewExperiment(review);
  const experiment = review.experiment;
  const pending = review.pendingExperiments ?? (review.previousExperimentDate ? [{date:review.previousExperimentDate,plan:''}] : []);
  let action = '编辑这一天的实验';
  if (!canCreate) action = '到今天编辑实验';
  else if (experiment?.plan) action = experiment.outcome.trim() ? '查看这一天的复查结果' : '填写这一天的复查结果';
  const openCurrent = () => onOpen(canCreate ? review.date : review.today, experiment?.plan ? 'outcome' : 'plan');
  const pendingList = !!pending.length && <div className="review-pending-experiments">
    <strong>之前的计划待复查</strong>
    {pending[0].plan && <p>{pending[0].plan}</p>}
    <button type="button" className="review-link" onClick={() => onOpen(pending[0].date,'outcome')}>
      复查 {pending[0].date} 的实验 ↗</button>
    {pending.length > 1 && <details><summary>还有 {pending.length - 1} 个待复查实验</summary>
      <ul>{pending.slice(1).map(item => <li key={item.date}>
        <p>{item.plan}</p><button type="button" className="review-link" onClick={() => onOpen(item.date,'outcome')}>
          复查 {item.date} 的实验 ↗</button>
      </li>)}</ul>
    </details>}
  </div>;
  const pendingFirst = !!pending.length && !experiment?.plan;
  const lightweight = !pending.length && !experiment?.plan;
  const shortcut = <div className="review-experiment-shortcut">
    {experiment?.plan && <><strong>改进实验</strong><small>{review.date} · {experimentStatus(experiment,false)}</small></>}
    <button type="button" className="review-link" onClick={openCurrent}>{action}</button>
  </div>;
  return <nav className={'review-experiment-entry' + (lightweight ? ' is-empty' : '') + (pendingFirst ? ' pending-first' : '')} aria-label="改进实验入口">
    {pendingFirst ? <>
      {pendingList}
      <button type="button" className="review-link" onClick={openCurrent}>
        {review.date === review.today ? '今天新建一个实验' : action}</button>
    </> : <>{shortcut}{pendingList}</>}
  </nav>;
}
