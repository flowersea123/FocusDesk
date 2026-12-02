import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { DayAnswer, DayChatMessage, DayContext, DayEvidenceKind, DaySource } from '../../contracts/day-assistant';
import {downloadFile} from './data/download-file';
import focusdeskMark from './assets/focusdesk-mark.svg';
import './day-assistant.css';

type Exchange = {question:string; answer:DayAnswer};
const kinds: Record<DayEvidenceKind,string> = {
  'confirmed-note':'本人记录','confirmed-reading':'已确认的阅读位置','screen-observation':'画面记录','visible-draft':'可见草稿',
  'visible-text':'画面文字','window-title':'窗口标题','foreground-only':'前台时段','ai-question':'用户提问',
  'ai-reply':'AI 答复','ai-run':'后台运行','focus-timer':'专注计时','capture-gap':'采集中断',
  'task-status':'待办状态','project-progress':'任务进度','calendar-item':'日历事项','coverage':'记录范围',
  'experiment-plan':'实验计划','experiment-feedback':'本人反馈',
};
function SourceRow({item}: {item:DaySource}) {
  const {localTime,localEnd,source,kind,text,id}=item;
  const time=localTime && (localEnd && localEnd !== localTime ? localTime+'–'+localEnd : localTime);
  const origin = kind === 'confirmed-note' && source === '手动记录' ? kinds[kind] : source;
  return <li><strong>{[time,origin,kind && kinds[kind]!==origin ? kinds[kind] : ''].filter(Boolean).join(' · ')}</strong>
    <p>{text}</p><details className="day-chat-source-id"><summary>记录编号</summary><code className="day-chat-id">{id}</code></details></li>;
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
      <summary>{p.sourceIds.length} 条依据</summary>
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
  if (error) return <p role="alert">{error} <button type="button" onClick={()=>retry(n=>n+1)}>重试</button></p>;
  if (!data) return <p role="status">正在整理本机记录…</p>;
  const topics = data.topics.filter(t=>t.support==='content');
  const hints = data.topics.filter(t=>t.support==='metadata-only');
  function topicButton(t:DayContext['topics'][number]) {
    return <button key={t.id} type="button" aria-pressed={t.id===topicId} onClick={()=>{selectTopic(t.id===topicId ? '' : t.id); selectPage(null);}}>{t.title}</button>;
  }
  return <section className="day-chat-materials" aria-label="当天资料">
    <div className="day-chat-material-head"><h3>当天资料</h3>
      <button className="day-chat-all" type="button" onClick={()=>downloadFile(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),'FocusDesk-'+date+'.json')}>保存 JSON</button>
    </div>
    <p>{data.date} · {data.timezone}</p>
    {topics.length > 0 && <div className="day-chat-topics" aria-label="有内容记录的主题">{topics.map(topicButton)}</div>}
    {hints.length > 0 && <details className="day-chat-weak-topics"><summary>只有窗口等线索的主题 · {hints.length}</summary>
      <div className="day-chat-topics">{hints.map(topicButton)}</div></details>}
    {topicId ? <>
      <button type="button" className="day-chat-all" onClick={()=>selectTopic('')}>返回全部时间线</button>
      <ul>{data.pages.flatMap(p=>p.evidence).filter(r=>r.topicId===topicId).map(row=><SourceRow key={row.id} item={row}/>)}</ul>
    </> : data.pages.map(p=><details key={p.number} className="day-chat-page" open={pageNumber===p.number}>
      <summary onClick={e=>{e.preventDefault(); selectPage(n=>n===p.number ? null : p.number);}}>
        {p.evidence[0]?.localTime?.slice(0,5) ?? '当日状态'}{p.evidence.at(-1)?.localTime && '–'+p.evidence.at(-1)!.localTime!.slice(0,5)} · {p.evidence.length} 条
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
  const [materials,setMaterials]=useState(false);
  const [transcript,setTranscript]=useState<Exchange[]>([]);
  const [draft,setDraft]=useState('');
  const [sending,setSending]=useState('');
  const [error,setError]=useState('');
  function usePrompt(question:string) { setDraft(question); input.current?.focus(); }
  useEffect(()=>{
    const panel=dialog.current;
    if (!panel) return;
    if (open && !panel.open) {
      if (typeof panel.showModal==='function') panel.showModal(); else panel.setAttribute('open','');
      input.current?.focus();
    } else if (!open && panel.open) {
      if (typeof panel.close==='function') panel.close(); else panel.removeAttribute('open');
    }
  },[open]);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{
    if (open && !materials && (transcript.length || sending)) latest.current?.scrollIntoView?.({block:'end'});
  },[open,materials,transcript,sending]);
  async function send(event:FormEvent) {
    event.preventDefault();
    const question=draft.trim();
    if (!question || pending.current) return;
    const controller=new AbortController();
    pending.current=controller;
    setSending(question); setDraft(''); setError(''); setMaterials(false);
    const history:DayChatMessage[]=transcript.slice(-6).flatMap(({question,answer})=>[
      {role:'user',text:question},{role:'assistant',text:answer.paragraphs.map(p=>p.text).join('\n').slice(0,4000)},
    ]);
    try {
      const res=await fetch('/api/v1/day-assistant',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
        body:JSON.stringify({date,question,history}),signal:controller.signal});
      const answer=await res.json();
      if (!res.ok) throw Error(typeof answer?.error==='string' ? answer.error : '暂时无法连接 GPT，请稍后重试。');
      if (answer.date!==date || !Array.isArray(answer.paragraphs) || !answer.paragraphs.length || !Array.isArray(answer.sources)) throw Error('收到的回答不完整，请再试一次。');
      if (!controller.signal.aborted) setTranscript(t=>[...t,{question,answer}]);
    } catch (err) {
      if (!controller.signal.aborted) { setError(err instanceof Error ? err.message : '发送失败，请重试。'); setDraft(current=>current || question); }
    } finally {
      if (pending.current===controller) { pending.current=null; setSending(''); }
    }
  }
  function stop() {
    pending.current?.abort(); pending.current=null;
    setDraft(current=>current || sending); setSending(''); setError('本次回答已停止。'); input.current?.focus();
  }
  return <dialog className="day-chat" aria-labelledby={titleId} ref={dialog} onCancel={event=>{event.preventDefault(); onClose();}}>
    <header className="day-chat-head"><div className="day-chat-identity"><img src={focusdeskMark} alt=""/><div><h2 id={titleId}>AI 助手</h2><time dateTime={date}>{new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'))}</time></div></div>
      <button className="day-chat-material-toggle" type="button" aria-pressed={materials} onClick={()=>setMaterials(v=>!v)}>{materials ? '返回对话' : '查看当天资料'}</button>
      <button className="day-chat-close" type="button" aria-label="关闭 AI 助手" onClick={onClose}>×</button>
    </header>
    <div className={'day-chat-body'+(!materials && !transcript.length && !sending ? ' is-welcome' : '')}>
      {materials ? <DayMaterials date={date}/> : <>
        {!transcript.length && !sending && <div className="day-chat-welcome"><img src={focusdeskMark} alt=""/><h3>这一天，想聊点什么？</h3>
          <div className="day-chat-prompts" aria-label="提问建议">
            {['这一天主要做了什么？','有哪些事情还没有完成？','上午的工作卡在哪里？'].map(question=><button type="button" key={question} onClick={()=>usePrompt(question)}>{question}<span aria-hidden="true">↗</span></button>)}
          </div></div>}
        {transcript.map((exchange,i)=><div className="day-chat-exchange" key={i}>
          <p className="day-chat-question">{exchange.question}</p><CitationAnswer answer={exchange.answer}/>
        </div>)}
        {sending && <><p className="day-chat-question">{sending}</p><p role="status" className="day-chat-working">GPT 正在读当天的记录…</p></>}
        <div ref={latest}/>
      </>}
    </div>
    <form className="day-chat-composer" onSubmit={send}>
      {error && <p role="alert">{error}</p>}
      <div className="day-chat-input"><textarea aria-label="问题" aria-describedby={composerNoteId} ref={input} placeholder={transcript.length ? '继续追问…' : '问问这一天…'} value={draft} maxLength={4000}
        onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode!==229) {
            e.preventDefault(); e.currentTarget.form?.requestSubmit();
          }
        }}/>
      <div className="day-chat-composer-actions"><span aria-hidden="true">↵ 发送 · Shift + ↵ 换行</span>
        {sending ? <button key="stop" type="button" onClick={event=>{event.preventDefault(); stop();}}>停止回答</button> :
          <button key="send" type="submit" disabled={!draft.trim()}>发送给 GPT</button>}
      </div></div>
      <small id={composerNoteId}>发送时，会把当天整理的记录、待办和{transcript.length>6 ? '最近六轮对话' : '本次对话'}交给 GPT。</small>
    </form>
  </dialog>;
}
