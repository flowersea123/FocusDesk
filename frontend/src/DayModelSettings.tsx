import {useEffect,useState,type FormEvent} from 'react';
import {DEFAULT_DAY_MODEL_PROFILES,type DayModelProfile,type DayModelProvider,type DayModelSettings as ModelSettings} from '../../contracts/day-model-provider';

const endpoint='/api/v1/day-assistant/models';
const providerNames:Record<DayModelProvider,string>={codex:"Codex membership",gemini:'Gemini',anthropic:'Claude','openai-compatible':"OpenAI-compatible / local"};
export function modelRecipient(profile:DayModelProfile):string {
  if (profile.provider==='codex') return `GPT · Codex membership · ${profile.model}`;
  let host=profile.baseUrl;
  try { host=new URL(profile.baseUrl).host; } catch { /* Invalid addresses are rejected when saving. */ }
  return `${profile.label} · ${host} · ${profile.model}`;
}
export function modelConversationKey(date:string,profile:DayModelProfile|undefined):string {
  return JSON.stringify([date,profile?.provider,profile?.id,profile?.baseUrl,profile?.model]);
}
export function validModelSettings(value:unknown):value is ModelSettings {
  if (!value || typeof value!=='object') return false;
  const data=value as ModelSettings;
  return typeof data.revision==='string' && Boolean(data.revision) && typeof data.selected==='string'
    && Array.isArray(data.profiles) && data.profiles.length>0 && data.profiles.every(p=>p && typeof p.id==='string' && Boolean(p.id)
      && Object.hasOwn(providerNames,p.provider) && typeof p.label==='string' && typeof p.model==='string' && typeof p.baseUrl==='string' && typeof p.hasApiKey==='boolean')
    && new Set(data.profiles.map(p=>p.id)).size===data.profiles.length && data.profiles.some(p=>p.id===data.selected);
}
export default function DayModelSettings({settings,onRefresh,onFailure,onBack}:{settings:ModelSettings;onRefresh:()=>Promise<unknown>;onFailure:(message:string)=>void;onBack:()=>void}) {
  const [editing,setEditing]=useState<DayModelProfile>(()=>settings.profiles.find(p=>p.id===settings.selected)!);
  const [isNew,setNew]=useState(false);
  const [apiKey,setApiKey]=useState('');
  const [clearKey,setClearKey]=useState(false);
  const [busy,setBusy]=useState('');
  const [message,setMessage]=useState('');
  useEffect(()=>{ setEditing(settings.profiles.find(p=>p.id===settings.selected)!);setNew(false);setApiKey('');setClearKey(false); },[settings]);
  function edit(profile:DayModelProfile,newConnection=false) {setEditing({...profile});setNew(newConnection);setApiKey('');setClearKey(false);setMessage('');}
  function changeProvider(provider:DayModelProvider) {
    const defaults=DEFAULT_DAY_MODEL_PROFILES.find(p=>p.provider===provider)!;
    edit({...defaults,label:defaults.label},true);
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
      if (method!=='POST') await onRefresh();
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
  return <section className="day-model-settings" aria-label="Model connections">
    <div className="day-model-heading"><h3>Model</h3><button type="button" onClick={onBack} disabled={Boolean(busy)}>Back to chat</button></div>
    <p className="day-model-help">选择或设置接收者。保存、切换不会发送当天记录；只有点击发送才会交接该日资料。</p>
    <div className="day-model-list" aria-label="Saved models">
      {settings.profiles.map(profile=><div className="day-model-row" key={profile.id}>
        <button type="button" aria-pressed={settings.selected===profile.id} disabled={Boolean(busy)} onClick={()=>void act('PUT',{id:profile.id},`已选用 ${profile.label}。`)}>
          <strong>{profile.label}</strong><span>{modelRecipient(profile)}</span>{settings.selected===profile.id && <small>Current recipient</small>}
        </button>
        <button type="button" aria-label={`Edit ${profile.label}`} disabled={Boolean(busy)} onClick={()=>edit(profile)}>Edit</button>
      </div>)}
    </div>
    <button className="day-model-add" type="button" disabled={Boolean(busy)} onClick={()=>changeProvider('openai-compatible')}>Add model connection</button>
    <form className="day-model-form" onSubmit={save}>
      <h4>{isNew?"Add connection":`Edit ${editing.label}`}</h4>
      <label>Provider<select value={editing.provider} disabled={Boolean(busy)||!isNew} onChange={event=>changeProvider(event.target.value as DayModelProvider)}>
        {Object.entries(providerNames).filter(([provider])=>!isNew||provider!=='codex').map(([provider,name])=><option key={provider} value={provider}>{name}</option>)}
      </select></label>
      <label>Connection name<input value={editing.label} required maxLength={80} disabled={Boolean(busy)||editing.provider==='codex'} onChange={event=>setEditing(p=>({...p,label:event.target.value}))}/></label>
      <label>Model name<input value={editing.model} required maxLength={250} disabled={Boolean(busy)||editing.provider==='codex'} onChange={event=>setEditing(p=>({...p,model:event.target.value}))}/></label>
      {editing.provider==='codex' && <p className="day-model-help">使用本机已登录的 Codex 会员连接；订阅模型由 Codex 自身配置管理。</p>}
      {editing.provider!=='codex' && <>
        <label>Service URL<input value={editing.baseUrl} required type="url" disabled={Boolean(busy)} placeholder={editing.provider==='openai-compatible'?'http://localhost:1234/v1':"https://example.com"} onChange={event=>setEditing(p=>({...p,baseUrl:event.target.value}))}/></label>
        <p className="day-model-help">{editing.provider==='openai-compatible'?'填写完整 API 根地址，通常包含 /v1。本机服务可以不填密钥。':'只填写服务域名和端口，不加 /v1 或 /v1beta。'}</p>
        <label>API key<input type="password" autoComplete="new-password" value={apiKey} disabled={Boolean(busy)||clearKey} placeholder={editing.hasApiKey?'••••••••（已保存，留空保留）':"Not set"} onChange={event=>setApiKey(event.target.value)}/></label>
        {editing.hasApiKey && <label className="day-model-clear"><input type="checkbox" checked={clearKey} disabled={Boolean(busy)} onChange={event=>{setClearKey(event.target.checked);setApiKey('');}}/>Clear saved key</label>}
        <p className="day-model-help">密钥仅保存在本机服务，不会回显或写入浏览器存储。修改服务地址（包括路径）会清除原密钥，请重新填写。</p>
      </>}
      <div className="day-model-recipient"><span>Recipient after saving</span><strong>{modelRecipient(editing)}</strong></div>
      <div className="day-model-actions"><button type="submit" disabled={Boolean(busy)}>Save and select</button>
        {!isNew && <><button type="button" disabled={Boolean(busy)} onClick={()=>void act('POST',{id:editing.id},`${editing.label} 连接测试通过。`,endpoint+'/test')}>Test saved connection</button>
          {editing.provider!=='codex' && <button type="button" disabled={Boolean(busy)} onClick={()=>void act('DELETE',{id:editing.id},'连接已删除或重置。')}>Delete / reset connection</button>}</>}
      </div>
      <p className="day-model-help">连接测试只发送虚构的短内容，不读取当天记录。新修改需先保存，再测试。</p>
      {(busy||message) && <p role="status" className="day-model-status">{busy?`${editing.label}: working…`:message}</p>}
    </form>
  </section>;
}
