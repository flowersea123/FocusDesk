import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { DayAnswer, DayChatMessage, DayContext, DayEvidenceKind, DaySource } from '../../contracts/day-assistant';
import {downloadFile} from './data/download-file';
import focusdeskMark from './assets/focusdesk-mark.svg';
import type { DayModelSettings as ModelSettings } from '../../contracts/day-model-provider';
import DayModelSettings, {modelConversationKey,modelRecipient,validModelSettings} from './DayModelSettings';
import './day-assistant.css';

type Exchange = {question:string; answer:DayAnswer};
const kinds: Record<DayEvidenceKind,string> = {
  'confirmed-note':"Personal note",'confirmed-reading':"Confirmed reading position",'screen-observation':"Screen record",'visible-draft':"Visible draft",
  'visible-text':"Screen text",'window-title':"Window title",'foreground-only':"Foreground session",'ai-question':"User question",
  'ai-reply':"AI response",'ai-run':"Background activity",'focus-timer':"Focus time",'capture-gap':"Recording gap",
  'task-status':"Task status",'project-progress':"Task progress",'calendar-item':"Calendar item",'coverage':"Coverage",
  'experiment-plan':"Experiment plan",'experiment-feedback':"Personal feedback",
};
function SourceRow({item}: {item:DaySource}) {
  const {localTime,localEnd,source,kind,text,id}=item;
  const time=localTime && (localEnd && localEnd !== localTime ? localTime+'–'+localEnd : localTime);
  const origin = kind === 'confirmed-note' && source === '手动记录' ? kinds[kind] : source;
  return <li><strong>{[time,origin,kind && kinds[kind]!==origin ? kinds[kind] : ''].filter(Boolean).join(' · ')}</strong>
    <p>{text}</p><details className="day-chat-source-id"><summary>Record ID</summary><code className="day-chat-id">{id}</code></details></li>;
}
export function ChatIcon() {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 18.5 3.8 21v-5.2A5.6 5.6 0 0 1 2.5 12V9a6 6 0 0 1 6-6h7a6 6 0 0 1 6 6v3a6 6 0 0 1-6 6H9z"/><path d="M8 8.8h8M8 12.5h5"/>
  </svg>;
}

function CitationAnswer({answer}: {answer:DayAnswer}) {
  const sources = new Map(answer.sources.map(s=>[s.id,s]));
  return <div className="day-chat-answer">{answer.paragraphs.map((p,i)=><div key={i}>
    <p>{p.text}</p>
    {p.sourceIds.length > 0 && <details className="day-chat-sources">
      <summary>{p.sourceIds.length} sources</summary>
      <ul>{p.sourceIds.map(id=>{
        const s = sources.get(id);
        return s && <SourceRow key={id} item={s}/>;
      })}</ul>
    </details>}
  </div>)}</div>;
}

function DayMaterials({date}: {date:string}) {
  const [data,setData] = useState<DayContext|null>(null);
  const [error,setError] = useState('');
  const [attempt,retry] = useState(0);
  const [topicId,selectTopic] = useState('');
  const [pageNumber,selectPage] = useState<number|null>(null);
  useEffect(()=>{
    const controller = new AbortController();
    setData(null); setError('');
    async function load() {
      try {
        const res = await fetch('/api/v1/day-assistant?date='+date,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
        const value = await res.json();
        if (!res.ok || value.date !== date || !Array.isArray(value.pages)) throw Error(value.error || '暂时无法读取资料。');
        if (!controller.signal.aborted) setData(value);
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '暂时无法读取资料。'); }
    }
    void load();
    return ()=>controller.abort();
  },[date,attempt]);
  if (error) return <p role="alert">{error} <button type="button" onClick={()=>retry(n=>n+1)}>Retry</button></p>;
  if (!data) return <p role="status">Preparing records…</p>;
  const topics = data.topics.filter(t=>t.support==='content');
  const hints = data.topics.filter(t=>t.support==='metadata-only');
  function topicButton(t:DayContext['topics'][number]) {
    return <button key={t.id} type="button" aria-pressed={t.id===topicId} onClick={()=>{selectTopic(t.id===topicId ? '' : t.id); selectPage(null);}}>{t.title}</button>;
  }
  return <section className="day-chat-materials" aria-label="Day materials">
    <div className="day-chat-material-head"><h3>Day materials</h3>
      <button className="day-chat-all" type="button" onClick={()=>downloadFile(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),'FocusDesk-'+date+'.json')}>Save JSON</button>
    </div>
    <p>{data.date} · {data.timezone}</p>
    {topics.length > 0 && <div className="day-chat-topics" aria-label="Topics with content">{topics.map(topicButton)}</div>}
    {hints.length > 0 && <details className="day-chat-weak-topics"><summary>Topics with window clues only · {hints.length}</summary>
      <div className="day-chat-topics">{hints.map(topicButton)}</div></details>}
    {topicId ? <>
      <button type="button" className="day-chat-all" onClick={()=>selectTopic('')}>Back to timeline</button>
      <ul>{data.pages.flatMap(p=>p.evidence).filter(r=>r.topicId===topicId).map(row=><SourceRow key={row.id} item={row}/>)}</ul>
    </> : data.pages.map(p=><details key={p.number} className="day-chat-page" open={pageNumber===p.number}>
      <summary onClick={e=>{e.preventDefault(); selectPage(n=>n===p.number ? null : p.number);}}>
        {p.evidence[0]?.localTime?.slice(0,5) ?? "Day status"}{p.evidence.at(-1)?.localTime && '–'+p.evidence.at(-1)!.localTime!.slice(0,5)} · {p.evidence.length} records
      </summary>{pageNumber===p.number && <ul>{p.evidence.map(row=><SourceRow key={row.id} item={row}/>)}</ul>}</details>)}
  </section>;
}

export default function DayAssistant({date,open,onClose}: {date:string;open:boolean;onClose:()=>void}) {
  const titleId=useId();
  const composerNoteId=useId();
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const latest=useRef<HTMLDivElement>(null);
  const pending=useRef<AbortController|null>(null);
  const settingsLoad=useRef<AbortController|null>(null);
  const [materials,setMaterials]=useState(false);
  const [modelPanel,setModelPanel]=useState(false);
  const [models,setModels]=useState<ModelSettings|null>(null);
  const [modelsLoading,setModelsLoading]=useState(false);
  const [modelError,setModelError]=useState('');
  const [conversations,setConversations]=useState<Record<string,Exchange[]>>({});
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [sending,setSending]=useState('');
  const [error,setError]=useState('');
  const profile=models?.profiles.find(p=>p.id===models.selected);
  const conversationKey=modelConversationKey(date,profile);
  const transcript=conversations[conversationKey]??[];
  const draft=drafts[conversationKey]??'';
  const recipient=profile?modelRecipient(profile):'GPT';
  const sendLabel=profile?.provider==='codex'||!profile?"Send to GPT":`Send to ${profile.label}`;
  function setDraft(value:string|((current:string)=>string)) {setDrafts(previous=>({...previous,[conversationKey]:typeof value==='function'?value(previous[conversationKey]??''):value}));}
  function usePrompt(question:string) { setDraft(question); input.current?.focus(); }
  const reloadModels=useCallback(async()=>{
    settingsLoad.current?.abort();
    const controller=new AbortController();settingsLoad.current=controller;
    setModelsLoading(true);
    try {
      const response=await fetch('/api/v1/day-assistant/models',{credentials:'same-origin',cache:'no-store',signal:controller.signal});
      const value=await response.json();
      if (!response.ok||!validModelSettings(value)) throw Error('暂时无法读取模型设置，请重试。');
      if (!controller.signal.aborted) {
        setModels(value);setModelError('');setError('');
        const unassigned=modelConversationKey(date,undefined);
        const selected=value.profiles.find(p=>p.id===value.selected);
        const key=modelConversationKey(date,selected);
        setDrafts(previous=>{if (!previous[unassigned]) return previous;const next={...previous,[key]:previous[key]||previous[unassigned]};delete next[unassigned];return next;});
        return value;
      }
    } catch(err) {
      if (!controller.signal.aborted) {setModelError(err instanceof Error?err.message:'暂时无法读取模型设置。');throw err;}
    } finally {if (settingsLoad.current===controller) {settingsLoad.current=null;setModelsLoading(false);}}
  },[date]);
  useEffect(()=>{
    const panel=dialog.current;
    if (!panel) return;
    if (open && !panel.open) {
      if (typeof panel.showModal==='function') panel.showModal(); else panel.setAttribute('open','');
      input.current?.focus();
    } else if (!open && panel.open) {
      if (typeof panel.close==='function') panel.close(); else panel.removeAttribute('open');
    }
    if (open) {setModelPanel(false);void reloadModels().catch(()=>{});}
    return ()=>settingsLoad.current?.abort();
  },[open,reloadModels]);
  useEffect(()=>()=>{pending.current?.abort();settingsLoad.current?.abort();},[]);
  useEffect(()=>{
    if (open && !materials && !modelPanel && (transcript.length || sending)) latest.current?.scrollIntoView?.({block:'end'});
  },[open,materials,modelPanel,transcript,sending]);
  async function send(event:FormEvent) {
    event.preventDefault();
    const question=draft.trim();
    if (!question || pending.current || !models || !profile || modelsLoading || modelError || modelPanel) return;
    const controller=new AbortController();
    pending.current=controller;
    setSending(question); setDraft(''); setError(''); setMaterials(false);
    const history:DayChatMessage[]=transcript.slice(-6).flatMap(({question,answer})=>[
      {role:'user',text:question},{role:'assistant',text:answer.paragraphs.map(p=>p.text).join('\n').slice(0,4000)},
    ]);
    try {
      const res=await fetch('/api/v1/day-assistant',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
        body:JSON.stringify({date,question,history,modelRevision:models.revision}),signal:controller.signal});
      const answer=await res.json();
      if (res.status===409) {
        const updated=await reloadModels();
        if (updated) {const selected=updated.profiles.find(p=>p.id===updated.selected);const key=modelConversationKey(date,selected);setDrafts(previous=>({...previous,[key]:question}));}
        throw Error('模型连接已更新，请核对当前接收者后重新发送。');
      }
      if (!res.ok) throw Error(typeof answer?.error==='string' ? answer.error : '暂时无法连接模型服务，请稍后重试。');
      if (answer.date!==date || !Array.isArray(answer.paragraphs) || !answer.paragraphs.length || !Array.isArray(answer.sources)) throw Error('收到的回答不完整，请再试一次。');
      if (!controller.signal.aborted) setConversations(previous=>({...previous,[conversationKey]:[...(previous[conversationKey]??[]),{question,answer}]}));
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(`${recipient}：${err instanceof Error ? err.message : '发送失败，请重试。'}`);
        setDraft(current=>current || question);
      }
    } finally {
      if (pending.current===controller) {pending.current=null;setSending('');}
    }
  }
  function stop() {
    pending.current?.abort();pending.current=null;
    setDraft(current=>current || sending);setSending('');setError(`${recipient}：本次回答已停止。`);input.current?.focus();
  }
  function close() {if (pending.current) stop();onClose();}
  return <dialog className="day-chat" aria-labelledby={titleId} ref={dialog} onCancel={event=>{event.preventDefault();close();}}>
    <header className="day-chat-head"><div className="day-chat-identity"><img src={focusdeskMark} alt=""/><div><h2 id={titleId}>AI Assistant</h2><time dateTime={date}>{new Intl.DateTimeFormat('en-US',{month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'))}</time></div></div>
      <div className="day-chat-head-actions"><button className="day-chat-model-toggle" type="button" aria-pressed={modelPanel} disabled={Boolean(sending)} onClick={()=>{setModelPanel(value=>!value);setMaterials(false);}}>Model</button>
      <button className="day-chat-material-toggle" type="button" disabled={Boolean(sending)} aria-pressed={materials} onClick={()=>{setMaterials(v=>!v);setModelPanel(false);}}>{materials ? "Back to chat" : "View day materials"}</button></div>
      <button className="day-chat-close" type="button" aria-label="Close AI Assistant" onClick={close}>×</button>
    </header>
    <div className={'day-chat-body'+(!modelPanel && !materials && !transcript.length && !sending ? ' is-welcome' : '')}>
      {modelPanel ? models ? <DayModelSettings settings={models} onRefresh={reloadModels} onFailure={setModelError} onBack={()=>setModelPanel(false)}/> : <p role="status">{modelsLoading?"Loading connections…":'暂时无法读取模型连接。'}</p> : materials ? <DayMaterials date={date}/> : <>
        {!transcript.length && !sending && <div className="day-chat-welcome"><img src={focusdeskMark} alt=""/><h3>What would you like to know about this day?</h3>
          <div className="day-chat-prompts" aria-label="Suggested questions">
            {["What did I do today?","What is still unfinished?","Where did I get stuck this morning?"].map(question=><button type="button" key={question} onClick={()=>usePrompt(question)}>{question}<span aria-hidden="true">↗</span></button>)}
          </div></div>}
        {transcript.map((exchange,i)=><div className="day-chat-exchange" key={i}>
          <p className="day-chat-question">{exchange.question}</p><CitationAnswer answer={exchange.answer}/>
        </div>)}
        {sending && <><p className="day-chat-question">{sending}</p><p role="status" className="day-chat-working">{recipient} is reading the day’s records…</p></>}
        <div ref={latest}/>
      </>}
    </div>
    {modelPanel ? <div className="day-chat-model-footer">{modelError && <p role="alert">{modelError}</p>}<button type="button" disabled={modelsLoading} onClick={()=>void reloadModels().catch(()=>{})}>{modelsLoading?"Loading…":"Reload connections"}</button></div> : <form className="day-chat-composer" onSubmit={send}>
      {modelError && <p role="alert">{modelError} <button type="button" disabled={modelsLoading} onClick={()=>void reloadModels().catch(()=>{})}>Reload connections</button></p>}
      {error && <p role="alert">{error}</p>}
      <div className="day-chat-recipient">{modelsLoading?"Checking recipient…":profile?`Recipient: ${recipient}`:"Recipient unknown"}</div>
      <div className="day-chat-input"><textarea aria-label="Question" aria-describedby={composerNoteId} ref={input} placeholder={transcript.length ? "Ask a follow-up…" : "Ask about this day…"} value={draft} maxLength={4000}
        onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode!==229) {
            e.preventDefault();e.currentTarget.form?.requestSubmit();
          }
        }}/>
      <div className="day-chat-composer-actions"><span aria-hidden="true">↵ Send · Shift + ↵ New line</span>
        {sending ? <button key="stop" type="button" onClick={event=>{event.preventDefault();stop();}}>Stop response</button> :
          <button key="send" type="submit" disabled={!draft.trim()||!profile||modelsLoading||Boolean(modelError)}>{sendLabel}</button>}
      </div></div>
      <small id={composerNoteId}>只有点击发送，才会把当天整理的记录、待办和{transcript.length>6 ? '最近六轮对话' : '本连接的对话'}交给 {recipient}。切换连接不会交接其他模型的对话。</small>
    </form>}
  </dialog>;
}
