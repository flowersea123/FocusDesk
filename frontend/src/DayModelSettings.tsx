import {useEffect,useRef,useState,type FormEvent} from 'react';
import {DEFAULT_DAY_MODEL_PROFILES,type DayModelProfile,type DayModelProvider,type DayModelSettings as ModelSettings} from '../../contracts/day-model-provider';

const endpoint='/api/v1/day-assistant/models';
const providerNames:Record<DayModelProvider,string>={codex:'Codex 会员',gemini:'Gemini',anthropic:'Claude','openai-compatible':'OpenAI 兼容 / 本机'};
export function modelRecipient(profile:DayModelProfile):string {
  if (profile.provider==='codex') return `GPT · Codex 会员 · ${profile.model}`;
  let host=profile.baseUrl;
  try { const url=new URL(profile.baseUrl);host=url.origin+url.pathname.replace(/\/$/,''); } catch { /* Invalid addresses are rejected when saving. */ }
  return `${profile.label} · ${host} · ${profile.model}`;
}
export function modelConversationKey(date:string,profile:DayModelProfile|undefined):string {
  return JSON.stringify([date,profile?.provider,profile?.id,profile?.baseUrl,profile?.model,profile?.conversationScope,profile?.memberIdentity]);
}
export function modelReady(profile:DayModelProfile):boolean {
  if (profile.provider==='codex' || profile.hasApiKey) return true;
  try {
    const address=new URL(profile.baseUrl).href.replace(/\/+$/,'');
    return !DEFAULT_DAY_MODEL_PROFILES.some(p=>p.provider===profile.provider && p.baseUrl && new URL(p.baseUrl).href.replace(/\/+$/,'')===address);
  } catch {return false;}
}
export function validModelSettings(value:unknown):value is ModelSettings {
  if (!value || typeof value!=='object') return false;
  const data=value as ModelSettings;
  return typeof data.revision==='string' && Boolean(data.revision) && typeof data.selected==='string'
    && Array.isArray(data.profiles) && data.profiles.length>0 && data.profiles.every(p=>p && typeof p.id==='string' && Boolean(p.id)
      && Object.hasOwn(providerNames,p.provider) && typeof p.label==='string' && typeof p.model==='string' && typeof p.baseUrl==='string' && typeof p.hasApiKey==='boolean')
    && new Set(data.profiles.map(p=>p.id)).size===data.profiles.length && data.profiles.some(p=>p.id===data.selected);
}
export default function DayModelSettings({settings,onRefresh,onFailure,onBack,onDirtyChange}:{settings:ModelSettings;onRefresh:()=>Promise<unknown>;onFailure:(message:string)=>void;onBack:()=>void;onDirtyChange?:(dirty:boolean)=>void}) {
  const [editing,setEditing]=useState<DayModelProfile>(()=>settings.profiles.find(p=>p.id===settings.selected)!);
  const [isNew,setNew]=useState(false);
  const [apiKey,setApiKey]=useState('');
  const [clearKey,setClearKey]=useState(false);
  const [busy,setBusy]=useState('');
  const [message,setMessage]=useState('');
  const [leaving,setLeaving]=useState(false);
  const [nextEdit,setNextEdit]=useState<{profile:DayModelProfile;newConnection:boolean}|null>(null);
  const resetOnRefresh=useRef(false);
  const original=settings.profiles.find(p=>p.id===editing.id);
  const dirty=isNew || Boolean(apiKey) || clearKey || !original || ['label','model','baseUrl'].some(key=>editing[key as keyof DayModelProfile]!==original[key as keyof DayModelProfile]);
  useEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  function back() {if (dirty) setLeaving(true);else onBack();}
  useEffect(()=>{
    if (dirty && !resetOnRefresh.current) {setMessage('已读取最新连接；本窗口尚未保存的编辑仍保留，请核对后保存。');return;}
    resetOnRefresh.current=false;setEditing(settings.profiles.find(p=>p.id===settings.selected)!);setNew(false);setApiKey('');setClearKey(false);
  },[settings]);
  function edit(profile:DayModelProfile,newConnection=false) {setEditing({...profile});setNew(newConnection);setApiKey('');setClearKey(false);setMessage('');setLeaving(false);}
  function requestEdit(profile:DayModelProfile,newConnection=false) {if (dirty) setNextEdit({profile,newConnection});else edit(profile,newConnection);}
  function changeProvider(provider:DayModelProvider) {
    const defaults=DEFAULT_DAY_MODEL_PROFILES.find(p=>p.provider===provider)!;
    requestEdit({...defaults,label:defaults.label},true);
  }
  async function act(method:string,payload:Record<string,unknown>,success:string,path=endpoint) {
    setBusy(success);setMessage('');
    // A password is held only while editing and is discarded after any attempt.
    setApiKey('');
    try {
      const response=await fetch(path,{method,credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:settings.revision,...payload})});
      if (!response.ok) {
        const value=await response.json().catch(()=>null);
        if (response.status===409) {await onRefresh();throw Error('连接设置已在别处更新，请核对后重新操作。');}
        throw Error(typeof value?.error==='string'?value.error:'连接操作失败，请检查设置后重试。');
      }
      if (method!=='POST') {resetOnRefresh.current=true;await onRefresh();}
      setMessage(success);
    } catch(error) {const text=error instanceof Error?error.message:'连接操作失败，请重试。';setMessage(text);onFailure(`${editing.label}：${text}`);}
    finally {setBusy('');}
  }
  function save(event:FormEvent) {
    event.preventDefault();
    if (editing.provider==='codex') {void act('PUT',{id:editing.id},'已选用 Codex 会员连接。');return;}
    void act('PUT',{...(isNew?{}:{id:editing.id}),provider:editing.provider,label:editing.label.trim(),model:editing.model.trim(),baseUrl:editing.baseUrl.trim(),
      ...(apiKey?{apiKey}:{}),...(clearKey?{clearKey:true}:{})},'已保存并选用此连接。');
  }
  return <section className="day-model-settings" aria-label="模型连接">
    <div className="day-model-heading"><h3>模型</h3><button type="button" onClick={back} disabled={Boolean(busy)}>返回对话</button></div>
    {leaving && <div role="alert" className="day-model-unsaved"><p>连接设置尚未保存。保存后再返回，或明确放弃这些修改。</p><button type="button" onClick={()=>setLeaving(false)}>继续编辑</button><button type="button" onClick={()=>{onDirtyChange?.(false);onBack();}}>放弃修改并返回</button></div>}
    {nextEdit && <div role="alert"><p>当前连接编辑尚未保存。切换会放弃这些修改。</p><button type="button" onClick={()=>setNextEdit(null)}>继续编辑当前连接</button><button type="button" onClick={()=>{edit(nextEdit.profile,nextEdit.newConnection);setNextEdit(null);}}>放弃修改并切换</button></div>}
    <p className="day-model-help">选择或设置接收者。保存、切换不会发送当天记录；只有点击发送才会交接该日资料。</p>
    <div className="day-model-list" aria-label="已保存的模型">
      {settings.profiles.map(profile=><div className="day-model-row" key={profile.id}>
        <button type="button" aria-pressed={settings.selected===profile.id} disabled={Boolean(busy)} onClick={()=>{if (dirty) {setMessage('当前修改尚未保存，请先保存或返回并放弃修改。');return;}if (!modelReady(profile)) {edit(profile);setMessage('请先填写 API 密钥并保存，再使用此连接。');return;}void act('PUT',{id:profile.id},`已选用 ${profile.label}。`);}}>
          <strong>{profile.label}</strong><span>{modelRecipient(profile)}</span><small>{!modelReady(profile)?'待配置密钥':settings.selected===profile.id?'当前接收者':''}</small>
        </button>
        <button type="button" aria-label={`编辑 ${profile.label}`} disabled={Boolean(busy)} onClick={()=>requestEdit(profile)}>编辑</button>
      </div>)}
    </div>
    <button className="day-model-add" type="button" disabled={Boolean(busy)} onClick={()=>changeProvider('openai-compatible')}>添加模型连接</button>
    <form className="day-model-form" onSubmit={save}>
      <h4>{isNew?'添加连接':`编辑 ${editing.label}`}</h4>
      <label>服务协议<select value={editing.provider} disabled={Boolean(busy)||!isNew} onChange={event=>changeProvider(event.target.value as DayModelProvider)}>
        {Object.entries(providerNames).filter(([provider])=>!isNew||provider!=='codex').map(([provider,name])=><option key={provider} value={provider}>{name}</option>)}
      </select></label>
      <label>连接名称<input value={editing.label} required maxLength={80} disabled={Boolean(busy)||editing.provider==='codex'} onChange={event=>setEditing(p=>({...p,label:event.target.value}))}/></label>
      <label>模型名称<input value={editing.model} required maxLength={250} disabled={Boolean(busy)||editing.provider==='codex'} onChange={event=>setEditing(p=>({...p,model:event.target.value}))}/></label>
      {editing.provider==='codex' && <p className="day-model-help">使用本机已登录的 Codex 会员连接；订阅模型由 Codex 自身配置管理。</p>}
      {editing.provider!=='codex' && <>
        <label>服务地址<input value={editing.baseUrl} required type="url" disabled={Boolean(busy)} placeholder={editing.provider==='openai-compatible'?'http://localhost:1234/v1':'https://服务域名'} onChange={event=>setEditing(p=>({...p,baseUrl:event.target.value}))}/></label>
        <p className="day-model-help">{editing.provider==='openai-compatible'?'填写完整 API 根地址，通常包含 /v1。本机服务可以不填密钥。':'只填写服务域名和端口，不加 /v1 或 /v1beta。'}</p>
        <label>API 密钥<input type="password" autoComplete="new-password" value={apiKey} disabled={Boolean(busy)||clearKey} placeholder={editing.hasApiKey?'••••••••（已保存，留空保留）':'未填写'} onChange={event=>setApiKey(event.target.value)}/></label>
        {editing.hasApiKey && <label className="day-model-clear"><input type="checkbox" checked={clearKey} disabled={Boolean(busy)} onChange={event=>{setClearKey(event.target.checked);setApiKey('');}}/>清除已保存的密钥</label>}
        <p className="day-model-help">密钥仅保存在本机服务，不会回显或写入浏览器存储。修改服务地址（包括路径）会清除原密钥，请重新填写。</p>
      </>}
      <div className="day-model-recipient"><span>保存后的接收者</span><strong>{modelRecipient(editing)}</strong></div>
      <div className="day-model-actions"><button type="submit" disabled={Boolean(busy)}>保存并选用</button>
        {!isNew && <><button type="button" disabled={Boolean(busy)} onClick={()=>void act('POST',{id:editing.id},`${editing.label} 连接测试通过。`,endpoint+'/test')}>测试已保存连接</button>
          {editing.provider!=='codex' && <button type="button" disabled={Boolean(busy)} onClick={()=>void act('DELETE',{id:editing.id},'连接已删除或重置。')}>删除 / 重置连接</button>}</>}
      </div>
      <p className="day-model-help">连接测试只发送虚构的短内容，不读取当天记录。新修改需先保存，再测试。</p>
      {(busy||message) && <p role="status" className="day-model-status">{busy?`${editing.label}：正在处理…`:message}</p>}
    </form>
  </section>;
}
