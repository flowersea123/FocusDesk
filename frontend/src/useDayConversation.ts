import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {DayConversation,DayModelSettings} from '../../contracts/day-model-provider';
import type {DayAnswer} from '../../contracts/day-assistant';
const empty=():DayConversation=>({version:'initial',draft:'',exchanges:[],expanded:[]});
type Entry={value:DayConversation;loaded:boolean;saving:boolean;error:string;errorCode?:string;errorRevision?:string;recovering?:boolean;generation:number};
export function useDayConversation(date:string,key:string,settings:DayModelSettings|null,active:boolean) {
  const entries=useRef<Record<string,Entry>>({});
  const [,render]=useState(0);
  const [attempt,retryLoad]=useState(0);
  const profile=settings?.profiles.find(p=>p.id===settings.selected);
  const ephemeral=profile?.memberIdentity==='unverified';
  const scope=ephemeral?undefined:profile?.conversationScope;
  const selected=entries.current[key] ??= {value:empty(),loaded:!scope,saving:false,error:'',generation:0};
  const queues=useRef<Record<string,Promise<void>>>({});
  useLayoutEffect(()=>{if (ephemeral) {selected.value=empty();selected.error='';selected.loaded=true;render(n=>n+1);}},[ephemeral,active,key]);
  const repaint=()=>render(n=>n+1);
  const save=useCallback((id:string,binding:{date:string;revision?:string;scope?:string},allowRecovery=false)=>{
    const item=entries.current[id];
    if (!binding.scope||!item.loaded||item.error||(item.recovering&&!allowRecovery)) return;
    if (item.saving) return;
    item.saving=true;repaint();
    queues.current[id]=(async()=>{
      try {
        let sent:number;
        do {
          sent=item.generation;
          const response=await fetch('/api/v1/day-assistant/conversation',{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({date:binding.date,modelRevision:binding.revision,conversationScope:binding.scope,conversation:item.value})});
          const value=await response.json();
          if (!response.ok) throw Object.assign(Error(value.error||'本机对话未能保存，请保留此窗口后重试。'),{code:value.code});
          // A late save updates only its own version; it must never replace newer typing.
          item.value={...item.value,version:value.version};
        } while (sent!==item.generation);
      } catch(error) {item.error=error instanceof Error?error.message:'本机对话未能保存。';item.errorCode=(error as {code?:string})?.code;item.errorRevision=binding.revision;}
      finally {item.saving=false;repaint();}
    })();
  },[]);
  useEffect(()=>{
    if (!active||!scope||!settings||selected.loaded) return;
    const controller=new AbortController();
    const revision=settings.revision;
    void (async()=>{
      try {
        const query=new URLSearchParams({date,modelRevision:revision,conversationScope:scope});
        const response=await fetch('/api/v1/day-assistant/conversation?'+query,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
        const value=await response.json();
        if (!response.ok||typeof value.version!=='string'||!Array.isArray(value.exchanges)||!Array.isArray(value.expanded)||typeof value.draft!=='string') throw Object.assign(Error(value.error||'本机对话无法读取，已阻止覆盖。'),{code:value.code});
        if (!controller.signal.aborted) {selected.value=value.pendingQuestion && !value.draft ? {...value,draft:value.pendingQuestion,pendingQuestion:undefined} : value;selected.loaded=true;selected.error='';repaint();}
      } catch(error) {if (!controller.signal.aborted) {selected.error=error instanceof Error?error.message:'本机对话无法读取。';selected.errorCode=(error as {code?:string})?.code;selected.errorRevision=revision;repaint();}}
    })();
    return ()=>controller.abort();
  },[active,date,key,scope,settings,selected,attempt]);
  async function retry() {
    if(selected.errorCode==='MODEL_CONNECTION_CHANGED' && selected.errorRevision===settings?.revision)return true;
    selected.error='';selected.errorCode=undefined;
    if (!selected.loaded) {retryLoad(n=>n+1);return;}
    if (!scope||!settings||selected.recovering) return;
    selected.recovering=true;repaint();
    const generation=selected.generation;
    const payload=JSON.stringify({date,modelRevision:settings.revision,conversationScope:scope,recover:true,conversation:selected.value});
    try {
      // One bound atomic operation preserves the chosen local copy, even if the window closes before the reply.
      const response=await fetch('/api/v1/day-assistant/conversation',{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:payload,keepalive:new TextEncoder().encode(payload).length<=60_000});
      const latest=await response.json();
      if (!response.ok) throw Object.assign(Error(latest.error||'本机对话暂时无法恢复。'),{code:latest.code});
      if(selected.generation===generation)selected.value=latest;
      else {
        const local=selected.value,known=new Set(latest.exchanges.map((item:unknown)=>JSON.stringify(item)));
        selected.value={...latest,draft:local.draft,pendingQuestion:local.pendingQuestion ?? latest.pendingQuestion,exchanges:[...latest.exchanges,...local.exchanges.filter(item=>!known.has(JSON.stringify(item)))].slice(-100)};
        save(key,{date,revision:settings.revision,scope},true);await queues.current[key];
        if(selected.error)throw Error(selected.error);
      }
      selected.error='';
    } catch(error) {selected.error=error instanceof Error?error.message:'本机对话暂时无法恢复。';selected.errorCode=(error as {code?:string})?.code;selected.errorRevision=settings.revision;}
    finally {selected.recovering=false;repaint();}
    return selected.errorCode==='MODEL_CONNECTION_CHANGED';
  }
  useEffect(()=>{
    if(!selected.recovering)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[selected.recovering]);
  function change(update:(value:DayConversation)=>DayConversation) {
    const item=entries.current[key];
    item.value=update(item.value);item.generation++;repaint();save(key,{date,revision:settings?.revision,scope});
  }
  return {conversation:selected.value,loaded:selected.loaded,saving:selected.saving,error:selected.error,recovering:Boolean(selected.recovering),
    setDraft:(value:string|((previous:string)=>string))=>change(previous=>({...previous,draft:typeof value==='function'?value(previous.draft):value})),
    begin:async(question:string)=>{
      change(previous=>({...previous,draft:'',pendingQuestion:question}));
      await queues.current[key];
      if (entries.current[key].error) throw Object.assign(Error('问题尚未发送：'+entries.current[key].error),{code:entries.current[key].errorCode});
    },
    restore:(question:string)=>change(previous=>previous.draft && previous.draft.trim()!==question ? {...previous,pendingQuestion:question} : {...previous,draft:question,pendingQuestion:undefined}),
    append:(question:string,answer:DayAnswer)=>change(previous=>({...previous,pendingQuestion:previous.pendingQuestion===question?undefined:previous.pendingQuestion,exchanges:[...previous.exchanges,{question,answer}].slice(-100)})),
    recover:()=>change(previous=>({...previous,draft:previous.draft ? (previous.draft+'\n\n'+(previous.pendingQuestion ?? '')).slice(0,4000) : previous.pendingQuestion ?? '',pendingQuestion:undefined})),
    discardPending:()=>change(previous=>({...previous,pendingQuestion:undefined})),
    expand:(id:string,open:boolean)=>change(previous=>({...previous,expanded:open?[...new Set([...previous.expanded,id])]:previous.expanded.filter(x=>x!==id)})),
    clearEphemeral:()=>{if(ephemeral){selected.value=empty();selected.error='';repaint();}},
    retry,
  };
}
