import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { DayAnswer, DayChatMessage, DayContext, DayEvidenceKind, DaySource } from '../../contracts/day-assistant';
import {downloadFile} from './data/download-file';
import focusdeskMark from './assets/focusdesk-mark.svg';
import type { DayModelSettings as ModelSettings } from '../../contracts/day-model-provider';
import {useDayConversation} from './useDayConversation';
import DayModelSettings, {modelConversationKey,modelRecipient,modelReady,validModelSettings} from './DayModelSettings';
import './day-assistant.css';

const kinds: Record<DayEvidenceKind,string> = {
  'confirmed-note':'本人记录','confirmed-reading':'已确认的阅读位置','screen-observation':'画面记录','visible-draft':'可见草稿',
  'visible-text':'画面文字','window-title':'窗口标题','foreground-only':'前台时段','ai-question':'用户提问',
  'ai-reply':'AI 答复','ai-run':'后台运行','focus-timer':'专注计时','capture-gap':'采集中断',
  'task-status':'待办状态','project-progress':'任务进度','calendar-item':'日历事项','coverage':'记录范围',
  'experiment-plan':'实验计划','experiment-feedback':'本人反馈',
};
function SourceRow({item,expanded,onExpand,expandId}: {item:DaySource;expanded?:string[];onExpand?:(id:string,open:boolean)=>void;expandId?:string}) {
  const {localTime,localEnd,source,kind,text,id}=item;
  const time=localTime && (localEnd && localEnd !== localTime ? localTime+'–'+localEnd : localTime);
  const origin = kind === 'confirmed-note' && source === '手动记录' ? kinds[kind] : source;
  return <li><strong>{[time,origin,kind && kinds[kind]!==origin ? kinds[kind] : ''].filter(Boolean).join(' · ')}</strong>
    <p>{text}</p><details className="day-chat-source-id" open={expandId?expanded?.includes(expandId):undefined}><summary onClick={expandId?event=>{event.preventDefault();onExpand?.(expandId,!expanded?.includes(expandId));}:undefined}>记录编号</summary><code className="day-chat-id">{id}</code></details></li>;
}
export function ChatIcon() {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 18.5 3.8 21v-5.2A5.6 5.6 0 0 1 2.5 12V9a6 6 0 0 1 6-6h7a6 6 0 0 1 6 6v3a6 6 0 0 1-6 6H9z"/><path d="M8 8.8h8M8 12.5h5"/>
  </svg>;
}

function CitationAnswer({answer,index,expanded,onExpand}: {answer:DayAnswer;index:number;expanded:string[];onExpand:(id:string,open:boolean)=>void}) {
  const sources = new Map(answer.sources.map(s=>[s.id,s]));
  const rows=(ids:string[],paragraph:number)=>ids.map(id=>{
    const source=sources.get(id);
    return source && <SourceRow key={id} item={source} expanded={expanded} onExpand={onExpand} expandId={`${index}:${paragraph}:source:${id}`}/>;
  });
  return <div className="day-chat-answer">{answer.paragraphs.map((p,i)=><div key={i}>
    <p>{p.text}</p>
    {p.sourceIds.length > 0 && <details className="day-chat-sources" open={expanded.includes(`${index}:${i}`)}>
      <summary onClick={event=>{event.preventDefault();onExpand(`${index}:${i}`,!expanded.includes(`${index}:${i}`));}}>{p.sourceIds.length} 条依据</summary>
      <ul>{rows(p.sourceIds.slice(0,3),i)}</ul>
      {p.sourceIds.length>3 && <details className="day-chat-sources day-chat-more-sources" open={expanded.includes(`${index}:${i}:more`)}>
        <summary onClick={event=>{event.preventDefault();onExpand(`${index}:${i}:more`,!expanded.includes(`${index}:${i}:more`));}}>
          {expanded.includes(`${index}:${i}:more`)?'收起':'查看'}其余{p.sourceIds.length-3}条
        </summary>
        <ul>{rows(p.sourceIds.slice(3),i)}</ul>
      </details>}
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
  const restorePending=useRef<(()=>void)|null>(null);
  const settingsLoad=useRef<AbortController|null>(null);
  const [materials,setMaterials]=useState(false);
  const [modelPanel,setModelPanel]=useState(false);
  const [models,setModels]=useState<ModelSettings|null>(null);
  const [modelsLoading,setModelsLoading]=useState(false);
  const [modelError,setModelError]=useState('');
  const [settingsDirty,setSettingsDirty]=useState(false);
  const [confirmClose,setConfirmClose]=useState(false);
  const [sending,setSending]=useState('');
  const [error,setError]=useState('');
  const profile=models?.profiles.find(p=>p.id===models.selected);
  const conversationKey=modelConversationKey(date,profile);
  const session=useDayConversation(date,conversationKey,models,open&&!modelsLoading);
  const {draft,exchanges:transcript,expanded}=session.conversation;
  const setDraft=session.setDraft;
  const recipient=profile?modelRecipient(profile):'GPT';
  const sendLabel=profile?.provider==='codex'||!profile?'发送给 GPT':`发送给 ${profile.label}`;
  function usePrompt(question:string) { if (!models || !session.loaded || modelsLoading) return;setDraft(question); input.current?.focus(); }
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
        return value;
      }
    } catch(err) {
      if (!controller.signal.aborted) {setModelError(err instanceof Error?err.message:'暂时无法读取模型设置。');throw err;}
    } finally {if (settingsLoad.current===controller) {settingsLoad.current=null;setModelsLoading(false);}}
  },[]);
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
  useEffect(()=>()=>{if (pending.current) {pending.current.abort();pending.current=null;restorePending.current?.();setSending('');}},[conversationKey]);
  useEffect(()=>()=>{settingsLoad.current?.abort();},[]);
  useEffect(()=>{
    if (open && !materials && !modelPanel && (transcript.length || sending)) latest.current?.scrollIntoView?.({block:'end'});
  },[open,materials,modelPanel,transcript,sending]);
  async function send(event:FormEvent) {
    event.preventDefault();
    const question=draft.trim();
    if (!question || pending.current || !models || !profile || modelsLoading || modelError || modelPanel || !session.loaded || session.error || !modelReady(profile) || session.conversation.pendingQuestion) return;
    const controller=new AbortController();
    pending.current=controller;restorePending.current=()=>session.restore(question);
    setSending(question); setError(''); setMaterials(false);
    const history:DayChatMessage[]=profile.memberIdentity==='unverified'?[]:transcript.slice(-6).flatMap(({question,answer})=>[
      {role:'user',text:question},{role:'assistant',text:answer.paragraphs.map(p=>p.text).join('\n').slice(0,4000)},
    ]);
    try {
      await session.begin(question);
      if (controller.signal.aborted) return;
      const res=await fetch('/api/v1/day-assistant',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
        body:JSON.stringify({date,question,history,modelRevision:models.revision,...(profile.conversationScope&&profile.memberIdentity!=='unverified'?{conversationScope:profile.conversationScope}:{})}),signal:controller.signal});
      const answer=await res.json();
      if (controller.signal.aborted) return;
      if (res.status===409) {
        session.restore(question);
        await reloadModels();
        throw Error('模型连接已更新。原问题保留在原连接，未移交给新接收者；请核对后重新输入。');
      }
      if (!res.ok) throw Error(typeof answer?.error==='string' ? answer.error : '暂时无法连接模型服务，请稍后重试。');
      if (answer.date!==date || !Array.isArray(answer.paragraphs) || !answer.paragraphs.length || !Array.isArray(answer.sources)) throw Error('收到的回答不完整，请再试一次。');
      if (!controller.signal.aborted) session.append(question,answer);
    } catch (err) {
      if (!controller.signal.aborted) {
        if ((err as {code?:string})?.code==='MODEL_CONNECTION_CHANGED') {
          session.restore(question);await reloadModels();setError(`${recipient}：模型连接已更新。原问题保留在原连接，未移交给新接收者；请核对后重新输入。`);return;
        }
        setError(`${recipient}：${err instanceof Error ? err.message : '发送失败，请重试。'}`);
        if (!(err instanceof Error && err.message.startsWith('模型连接已更新'))) session.restore(question);
      }
    } finally {
      if (pending.current===controller) {pending.current=null;restorePending.current=null;setSending('');}
    }
  }
  function stop() {
    pending.current?.abort();pending.current=null;
    restorePending.current?.();restorePending.current=null;setSending('');setError(`${recipient}：本次回答已停止。`);input.current?.focus();
  }
  function close() {if(session.recovering){setError('正在恢复并保存本机对话，请稍候再关闭。');return;}session.clearEphemeral();if (settingsDirty && modelPanel) {setConfirmClose(true);return;}if (pending.current) stop();onClose();}
  return <dialog className="day-chat" aria-labelledby={titleId} ref={dialog} onCancel={event=>{event.preventDefault();close();}}>
    <header className="day-chat-head"><div className="day-chat-identity"><img src={focusdeskMark} alt=""/><div><h2 id={titleId}>AI 助手</h2><time dateTime={date}>{new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'))}</time></div></div>
      <div className="day-chat-head-actions"><button className="day-chat-model-toggle" type="button" aria-pressed={modelPanel} disabled={Boolean(sending)} onClick={()=>{setModelPanel(true);setMaterials(false);}}>模型</button>
      <button className="day-chat-material-toggle" type="button" disabled={Boolean(sending)||modelPanel} aria-pressed={materials} onClick={()=>{setMaterials(v=>!v);setModelPanel(false);}}>{materials ? '返回对话' : '查看当天资料'}</button></div>
      <button className="day-chat-close" type="button" aria-label="关闭 AI 助手" onClick={close}>×</button>
    </header>
    {confirmClose && <div role="alert"><p>连接设置尚未保存，关闭会放弃这些修改。</p><button type="button" onClick={()=>setConfirmClose(false)}>继续编辑</button><button type="button" onClick={()=>{setSettingsDirty(false);setConfirmClose(false);setModelPanel(false);onClose();}}>放弃修改并关闭</button></div>}
    <div className={'day-chat-body'+(!modelPanel && !materials && !transcript.length && !sending ? ' is-welcome' : '')}>
      {modelPanel ? models ? <DayModelSettings settings={models} onRefresh={reloadModels} onFailure={setModelError} onDirtyChange={setSettingsDirty} onBack={()=>{setSettingsDirty(false);setModelPanel(false);}}/> : <p role="status">{modelsLoading?'正在读取模型连接…':'暂时无法读取模型连接。'}</p> : materials ? <DayMaterials date={date}/> : <>
        {!transcript.length && !sending && <div className="day-chat-welcome"><img src={focusdeskMark} alt=""/><h3>这一天，想聊点什么？</h3>
          <div className="day-chat-prompts" aria-label="提问建议">
            {['这一天主要做了什么？','有哪些事情还没有完成？','上午的工作卡在哪里？'].map(question=><button type="button" key={question} onClick={()=>usePrompt(question)}>{question}<span aria-hidden="true">↗</span></button>)}
          </div></div>}
        {transcript.map((exchange,i)=><div className="day-chat-exchange" key={i}>
          <p className="day-chat-question">{exchange.question}</p><CitationAnswer answer={exchange.answer} index={i} expanded={expanded} onExpand={session.expand}/>
        </div>)}
        {sending && <><p className="day-chat-question">{sending}</p><p role="status" className="day-chat-working">{recipient} 正在读当天的记录…</p></>}
        <div ref={latest}/>
      </>}
    </div>
    {modelPanel ? <div className="day-chat-model-footer">{modelError && <p role="alert">{modelError}</p>}<button type="button" disabled={modelsLoading} onClick={()=>void reloadModels().catch(()=>{})}>{modelsLoading?'正在读取…':'重新读取连接'}</button></div> : <form className="day-chat-composer" onSubmit={send}>
      {modelError && <p role="alert">{modelError} <button type="button" disabled={modelsLoading} onClick={()=>void reloadModels().catch(()=>{})}>重新读取连接</button></p>}
      {error && <p role="alert">{error}</p>}
      {session.error && <p role="alert">{session.error} <button type="button" disabled={session.recovering} onClick={()=>void session.retry().then(changed=>{if(changed)void reloadModels().catch(()=>{});})}>保留草稿并读取最新对话</button></p>}
      {!session.loaded && profile && !modelsLoading && <p role="status">正在恢复本机对话…</p>}
      {session.conversation.pendingQuestion && !sending && <div role="alert"><p>上次待答问题仍保存在本机，没有自动重发：</p><p>{session.conversation.pendingQuestion}</p><button type="button" disabled={draft.length+(session.conversation.pendingQuestion?.length ?? 0)+2>4000} onClick={session.recover}>{draft?'追加到当前草稿':'恢复为草稿'}</button><button type="button" onClick={session.discardPending}>放弃这条待答问题</button></div>}
      {session.recovering && <p role="status">正在恢复并保存本机对话，请稍候…</p>}
      {session.saving && <p role="status">正在保存本机对话…</p>}
      {profile?.memberIdentity==='unverified' && <p className="day-model-help">尚未确认当前会员账号。本次只发送当前问题和当天资料，不附带旧助手问答；关闭或刷新后不保留本次问答与草稿。</p>}
      {profile && !modelReady(profile) && <p role="alert">此连接尚未配置 API 密钥。<button type="button" onClick={()=>setModelPanel(true)}>配置连接</button></p>}
      <div className="day-chat-recipient">{modelsLoading?'正在确认接收者…':profile?`接收者：${recipient}`:'尚未确认接收者'}</div>
      <div className="day-chat-input"><textarea aria-label="问题" aria-describedby={composerNoteId} ref={input} placeholder={transcript.length ? '继续追问…' : '问问这一天…'} value={draft} maxLength={4000}
        disabled={!models || modelsLoading || !session.loaded || session.recovering} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{
          if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode!==229) {
            e.preventDefault();e.currentTarget.form?.requestSubmit();
          }
        }}/>
      <div className="day-chat-composer-actions"><span aria-hidden="true">↵ 发送 · Shift + ↵ 换行</span>
        {sending ? <button key="stop" type="button" onClick={event=>{event.preventDefault();stop();}}>停止回答</button> :
          <button key="send" type="submit" disabled={!draft.trim()||!profile||modelsLoading||Boolean(modelError)||!session.loaded||Boolean(session.error)||!modelReady(profile)||Boolean(session.conversation.pendingQuestion)||session.recovering}>{sendLabel}</button>}
      </div></div>
      <small id={composerNoteId}>点击发送后，{recipient} 会收到当前问题、{date} 整理的全天记录与待办（包含已采集的其他 AI 软件对话），{profile?.memberIdentity==='unverified'?'不会附带旧助手问答。':'还会附带本接收者最近六轮助手问答。'}切换连接不会附带其他连接的助手历史或草稿。{profile?.memberIdentity==='unverified'?'会员身份未确认，本次问答与草稿不保存。':'问答、依据和草稿仅在本机按日期与接收者保存。'}</small>
    </form>}
  </dialog>;
}
