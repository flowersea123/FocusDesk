import {useEffect, useMemo, useRef, useState} from 'react';
import {parseToolLookupResult, type ToolLookupResult} from '../../contracts/tool-lookup';

const endpoint = '/api/v1/focus-review/tool-lookup';
type Ticket = {id:string; query:string; url?:string; expiresAt?:string};
export type KeptToolLookup = {query:string; result:ToolLookupResult};
type LookupProps = {
  binding:string;
  date:string;
  query:string;
  localCheck?:string;
  checkIsOld?:boolean;
  onRestoreQuery:(query:string)=>void;
  onUseAdvice?:(date:string,text:string)=>void;
  onKeepLookup?:(query:string,result:ToolLookupResult)=>void;
  keptLookup?:KeptToolLookup;
};
function chatLink(value:unknown):value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'codex:' && url.hostname === 'new' && !url.username && !url.password && !url.port;
  } catch { return false; }
}
function remembered(key:string):Ticket|null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (value && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 200 &&
        typeof value.query === 'string' && !!value.query.trim() && value.query.length <= 100) {
      return {id:value.id,query:value.query,...(chatLink(value.url) ? {url:value.url} : {}),
        ...(typeof value.expiresAt === 'string' ? {expiresAt:value.expiresAt} : {})};
    }
  } catch { /* An in-memory lookup still works when tab storage is unavailable. */ }
  return null;
}
async function serverError(response:Response,fallback:string) {
  try {const body=await response.json();if(typeof body?.error==='string')return body.error;} catch { /* Readable fallback below. */ }
  return fallback;
}
function trialText(result:ToolLookupResult,check?:string,checkIsOld=false) {
  if (result.status !== 'found' || !result.name || !result.steps) return '';
  let text = result.name + '：\n' + (result.trial || result.steps.join('\n'));
  if (check) text += '\n' + (checkIsOld ? "Original checks:" : "Items to verify:") + check;
  const source = result.sources[0]?.url;
  if (source && (text + '\n来源：' + source).length <= 240) text += '\n来源：' + source;
  return text;
}
function LookupAnswer({result,date,localCheck,checkIsOld,onUseAdvice}:Pick<LookupProps,'date'|'localCheck'|'checkIsOld'|'onUseAdvice'> & {result:ToolLookupResult}) {
  const initial = trialText(result,localCheck,checkIsOld);
  const [plan,setPlan] = useState(initial);
  const [editing,setEditing] = useState(initial.length > 240);
  const usable = result.status === 'found' && !!result.name && !!result.steps && result.sources.length > 0;
  return <article className="tool-lookup-answer" aria-label="Public tool search results">
    <h5>{result.status === 'found' ? result.name : "Suitability unconfirmed"}</h5>
    <p>{result.summary}</p>
    {usable && <>
      {result.conditions && <p><strong>Requirements:</strong>{result.conditions}</p>}
      {result.trial && <p className="tool-lookup-trial">{result.trial}</p>}
      <details open={result.trial ? undefined : true}><summary>View both steps</summary>
        <ol aria-label="Two-step trial">{result.steps!.map((step,index)=><li key={index}>{step}</li>)}</ol>
      </details>
    </>}
    {result.sources.length > 0 && <ul className="tool-lookup-sources" aria-label="Sources found">
      {result.sources.map(source=><li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{source.title} ↗</a></li>)}
    </ul>}
    {usable && onUseAdvice && <>
      {localCheck && <p className="review-tool-local-check">{checkIsOld ? "Original checks:" : "Items to verify:"}{localCheck}</p>}
      <button type="button" className="review-link" onClick={()=>setEditing(value=>!value)}>{editing ? "Hide editor" : "Edit trial steps"}</button>
      {editing && <label>Text for plan<textarea value={plan} rows={4} onChange={event=>setPlan(event.target.value)}/></label>}
      {plan.length > 240 && <p role="alert">Full instructions retained ({plan.length} 字）。请先精简到 240 字以内，再放进计划。</p>}
      <button type="button" disabled={!plan.trim() || plan.length > 240} onClick={()=>onUseAdvice(date,plan)}>Add instructions to plan</button>
      <small>只填写可编辑草稿，点击“保存实验”后才保存。</small>
    </>}
  </article>;
}

export default function ToolLookup(props:LookupProps) {
  return <LookupSession key={props.binding} {...props}/>;
}
function LookupSession({binding,date,query,localCheck,checkIsOld,onRestoreQuery,onUseAdvice,onKeepLookup,keptLookup}:LookupProps) {
  const storageKey = 'focusdesk.tool-lookup.v1.' + binding;
  const [ticket,setTicket] = useState<Ticket|null>(()=>remembered(storageKey));
  const [result,setResult] = useState<ToolLookupResult|null>(null);
  const [working,setWorking] = useState(false);
  const [issue,setIssue] = useState('');
  const [refresh,setRefresh] = useState(0);
  const mutation = useRef<AbortController|null>(null);
  const validQuery = !!query.trim() && query.length <= 100;
  const matches = ticket?.query === query;
  const keptResult = useMemo(()=>validQuery && keptLookup?.query===query ? parseToolLookupResult(keptLookup.result) : null,[keptLookup,query]);
  const answer = (matches ? result : null) ?? keptResult;
  const answerKey = useMemo(()=>answer ? JSON.stringify(answer) : '',[answer]);
  const alreadyKept = !!keptResult && answerKey === JSON.stringify(keptResult);
  function remember(value:Ticket|null) {
    try {if(value)sessionStorage.setItem(storageKey,JSON.stringify(value));else sessionStorage.removeItem(storageKey);} catch { /* The current page remains usable. */ }
  }
  function forget() {remember(null);setTicket(null);setResult(null);}
  useEffect(()=>()=>mutation.current?.abort(),[]);
  useEffect(()=>{
    if (!ticket || !matches || result || working) return;
    const stop = new AbortController();
    let timer = 0;
    let reading = false;
    async function check() {
      if (reading || stop.signal.aborted || document.hidden) return;
      reading = true; window.clearTimeout(timer);
      try {
        const response = await fetch(endpoint+'?id='+encodeURIComponent(ticket!.id),{
          credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([stop.signal,AbortSignal.timeout(8000)]),
        });
        if (stop.signal.aborted) return;
        if (response.status === 404 || response.status === 410) {forget();setIssue(keptResult ? '临时查询已结束，留在总结里的结果仍可查看。' : '这份查询已结束或过期，可以重新准备。');return;}
        if (!response.ok) throw new Error(await serverError(response,'暂时没能取回查询结果，请重试。'));
        const data = await response.json();
        if (stop.signal.aborted) return;
        if (data.state === 'ready') {
          const parsed = parseToolLookupResult(data.result);
          if (!parsed) throw new Error('返回的工具资料还不完整，暂不采用。可以重试读取，或在 Codex 查看。');
          setResult(parsed);setIssue('');return;
        }
        if (data.state !== 'pending' || (data.url !== undefined && !chatLink(data.url))) throw new Error('查询状态暂时无法识别，请重试读取。');
        if (chatLink(data.url)) {
          const updated = {...ticket!,url:data.url,expiresAt:data.expiresAt};
          setTicket(updated);remember(updated);
        }
        setIssue('');
      } catch(error) {
        if (!stop.signal.aborted) setIssue(error instanceof Error ? error.message : '暂时没能取回查询结果，请重试。');
      } finally {reading=false;}
      if (!stop.signal.aborted) timer=window.setTimeout(check,5000);
    }
    void check();
    window.addEventListener('focus',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{stop.abort();window.clearTimeout(timer);window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check);};
  },[ticket?.id,ticket?.query,matches,result,working,refresh,storageKey,keptResult]);

  async function remove(value:Ticket,signal:AbortSignal) {
    const response=await fetch(endpoint+'?id='+encodeURIComponent(value.id),{
      method:'DELETE',credentials:'same-origin',headers:{'Content-Type':'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),
    });
    if(!response.ok && response.status!==404 && response.status!==410)
      throw new Error(await serverError(response,'没能撤销旧查询，请重试。'));
  }
  async function prepare() {
    if(!validQuery || mutation.current)return;
    const submittedQuery=query;
    const controller=new AbortController();mutation.current=controller;setWorking(true);setIssue('');
    try {
      if(ticket) {await remove(ticket,controller.signal);if(controller.signal.aborted)return;forget();}
      const response=await fetch(endpoint,{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({consent:true,query:submittedQuery}),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),
      });
      if(!response.ok)throw new Error(await serverError(response,'没能准备查询，搜索词仍保留，请重试。'));
      const data=await response.json();
      if(controller.signal.aborted)return;
      if(typeof data.id!=='string' || !data.id || !chatLink(data.url))throw new Error('没能取得可打开的 Codex 对话，请重试。');
      const next={id:data.id,query:submittedQuery,url:data.url,expiresAt:data.expiresAt};
      remember(next);setTicket(next);setResult(null);
    } catch(error) {
      if(!controller.signal.aborted)setIssue(error instanceof Error?error.message:'没能准备查询，请重试。');
    } finally {mutation.current=null;if(!controller.signal.aborted)setWorking(false);}
  }
  async function revoke() {
    if(!ticket || mutation.current)return;
    const controller=new AbortController();mutation.current=controller;setWorking(true);setIssue('');
    try {await remove(ticket,controller.signal);if(!controller.signal.aborted){forget();setIssue(keptResult ? '临时查询已清除，留在总结里的结果仍可查看。' : '查询已撤销，本页不会再采用它的结果。');}}
    catch(error){if(!controller.signal.aborted)setIssue(error instanceof Error?error.message:'没能撤销查询，请重试。');}
    finally{mutation.current=null;if(!controller.signal.aborted)setWorking(false);}
  }
  return <div className="tool-lookup" aria-label="Look up in Codex and return here">
    {!ticket && !keptResult && <>
      <button type="button" disabled={!validQuery || working} onClick={()=>void prepare()}>{working?"Preparing query…":"Look up with Codex"}</button>
      <small>只准备上方搜索词。打开新对话后，先确认内容，再点击发送。</small>
    </>}
    {!ticket && keptResult && <button type="button" className="review-link" disabled={!validQuery || working} onClick={()=>void prepare()}>Search these terms again</button>}
    {ticket && !matches && <>
      <p>搜索词已改，旧查询“{ticket.query}”的结果不会用于当前搜索词。</p>
      <button type="button" disabled={!validQuery || working} onClick={()=>void prepare()}>Prepare with current terms</button>
      <button type="button" className="review-link" disabled={working} onClick={()=>onRestoreQuery(ticket.query)}>Restore last query</button>
      <small>重新准备会撤销旧查询，再只使用当前框内的词。</small>
    </>}
    {ticket && matches && <>
      {ticket.url && <a href={ticket.url} rel="noopener noreferrer" referrerPolicy="no-referrer">打开 Codex，确认后发送 ↗</a>}
      {!result && <p>在新对话里点击发送。回到本页会自动读取结果和来源。</p>}
      {!result && <button type="button" className="review-link" disabled={working} onClick={()=>setRefresh(value=>value+1)}>Reload results</button>}
    </>}
    {answer && <>
      <LookupAnswer key={answerKey} result={answer} date={date} localCheck={localCheck} checkIsOld={checkIsOld} onUseAdvice={onUseAdvice}/>
      {alreadyKept ? <small role="status">Saved in this summary</small> : onKeepLookup && <button type="button" className="review-link" onClick={()=>onKeepLookup(query,answer)}>Save results in summary</button>}
    </>}
    {ticket && <button type="button" className="review-link" disabled={working} onClick={()=>void revoke()}>{keptResult ? "Clear temporary query files" : "Undo this query"}</button>}
    {issue && <p role="status">{issue}</p>}
  </div>;
}
