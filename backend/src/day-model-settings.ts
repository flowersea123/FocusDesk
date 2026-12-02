import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { DEFAULT_DAY_MODEL_PROFILES, type DayModelProfile, type DayModelSettings } from '../../contracts/day-model-provider.ts';
import { askDayModel, DayModelError, type DayModel } from './day-assistant-model.ts';
import { createApiDayModel } from './day-model-api.ts';
import { isLoopback } from './write-policy.ts';

type Connection = Omit<DayModelProfile,'hasApiKey'> & {apiKey?:string};
type State = {revision:string;selected:string;profiles:Connection[]};
const limit = 32;
const builtins:Connection[] = DEFAULT_DAY_MODEL_PROFILES.map(({hasApiKey:_,...p})=>
  p.provider === 'codex' ? {...p,model:process.env.FOCUSDESK_DAY_MODEL?.trim() || p.model} : p);
const initial:State = {revision:'initial',selected:'codex',profiles:builtins};
const invalid = (message:string) => new DayModelError(400,message);
const conflict = () => new DayModelError(409,'模型连接已在其他窗口变更。请重新读取，核对接收方后再发送。');
function publicSettings(state:State):DayModelSettings {
  return {revision:state.revision,selected:state.selected,profiles:state.profiles.map(({apiKey,...p})=>({...p,hasApiKey:!!apiKey}))};
}
function plain(value:unknown, max:number) {
  return typeof value === 'string' && !!value.trim() && value.length<=max && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}
function normalizedBase(value:unknown, provider:Connection['provider']) {
  if (!plain(value,2048)) throw invalid('请填写模型服务的 API 地址。');
  let url:URL;
  try { url=new URL((value as string).trim()); } catch { throw invalid('模型地址格式无效。'); }
  const host = url.hostname.replace(/^\[|\]$/g,'');
  if (!(url.protocol==='https:' || (url.protocol==='http:' && (host==='localhost' || isLoopback(host)))) ||
      url.username || url.password || url.hash || url.search)
    throw invalid('请使用 HTTPS 地址。本机模型可使用 localhost 或 127.0.0.1 的 HTTP 地址。请将密钥填入专用栏。');
  if (provider!=='openai-compatible' && url.pathname!=='/') throw invalid('该协议的地址只需填写服务域名，无需附加接口路径。');
  if (provider==='openai-compatible' && /\/(?:chat\/completions|responses)\/?$/u.test(url.pathname)) throw invalid('请填写 API 基础地址，例如以 /v1 结尾的地址。');
  return url.href.replace(/\/+$/u,'');
}

function edited(input:Record<string,unknown>, previous?:Connection):Connection {
  const provider=input.provider;
  if (provider!=='gemini' && provider!=='anthropic' && provider!=='openai-compatible') throw invalid('请选择一种支持的模型协议。');
  if (previous && previous.provider!==provider) throw invalid('连接协议已变更，请另建模型连接。');
  if (!plain(input.label,80) || !plain(input.model,250)) throw invalid('请填写连接名称和服务商提供的模型名称。');
  if ((input.apiKey!==undefined && !plain(input.apiKey,8192)) || (input.clearKey!==undefined && input.clearKey!==true) ||
      (input.apiKey!==undefined && input.clearKey)) throw invalid('密钥格式无效，请重新输入。');
  const baseUrl=normalizedBase(input.baseUrl,provider);
  // Never forward an existing credential to an edited destination, including another gateway path.
  const apiKey=(input.apiKey as string|undefined)?.trim() ||
    ((!input.clearKey && previous?.baseUrl===baseUrl) ? previous.apiKey : undefined);
  return {id:previous?.id ?? randomUUID(),provider,label:(input.label as string).trim(),
    model:(input.model as string).trim(),baseUrl,...(apiKey ? {apiKey} : {})};
}

function loadState(raw:string):State {
  const value=JSON.parse(raw) as State;
  const bad=()=>new Error('模型配置文件无法读取。');
  if (!value || !Array.isArray(value.profiles) || value.profiles.length>limit || !plain(value.revision,100)) throw bad();
  const ids=new Set<string>();
  const profiles=value.profiles.map(row=>{
    if (!row || !plain(row.id,80) || ids.has(row.id)) throw bad();
    ids.add(row.id);
    const preset=builtins.find(p=>p.id===row.id);
    if (preset && preset.provider!==row.provider) throw bad();
    if (row.provider==='codex') { if (row.id!=='codex') throw bad(); return builtins[0]; }
    return {...edited(row),id:row.id};
  });
  if (!ids.has(value.selected) || builtins.some(p=>!ids.has(p.id))) throw bad();
  return {revision:value.revision,selected:value.selected,profiles};
}

export function createDayModelSettings(dataPath:string, member:DayModel=askDayModel) {
  const filename=dataPath+'.day-models.json';
  let cached:State|undefined;
  let writes=Promise.resolve();
  async function current():Promise<State> {
    if (cached) return cached;
    try { const loaded=loadState(await readFile(filename,'utf8')); return cached ??= loaded; }
    catch(error) {
      if ((error as NodeJS.ErrnoException).code==='ENOENT') return cached ??= initial;
      throw new DayModelError(503,'本机的模型设置无法读取，请检查配置文件。');
    }
  }

  function update(input:Record<string,unknown>, remove=false) {
    const operation=writes.then(async()=>{
      const state=await current();
      if (input.revision!==state.revision) throw conflict();
      const previous=state.profiles.find(p=>p.id===input.id);
      if (input.id!==undefined && !previous) throw invalid('找不到这个模型连接。');
      let selected=state.selected, profiles=state.profiles;
      const selecting=Object.keys(input).every(k=>['id','revision'].includes(k));
      if (remove || selecting) {
        if (!selecting || !previous) throw invalid('请选择一个已有连接。');
        if (!remove) selected=previous.id;
        else {
          if (previous.provider==='codex') throw invalid('会员登录是内置连接。');
          const preset=builtins.find(p=>p.id===previous.id);
          profiles=preset ? profiles.map(p=>p.id===previous.id ? preset : p) : profiles.filter(p=>p.id!==previous.id);
          if (previous.id===selected) selected='codex';
        }
      } else {
        if (Object.keys(input).some(k=>!['id','revision','provider','label','model','baseUrl','apiKey','clearKey'].includes(k))) throw invalid('模型设置包含未知字段。');
        if (!previous && profiles.length>=limit) throw invalid('已保存的模型连接已满。');
        const result=edited(input,previous);
        profiles=previous ? profiles.map(p=>p.id===previous.id ? result : p) : [...profiles,result];
        selected=result.id;
      }
      if (selected===state.selected && profiles===state.profiles) return publicSettings(state);
      const next={selected,profiles,revision:randomUUID()};
      const temp=filename+'.'+next.revision+'.tmp';
      try {
        await writeFile(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});
        await rename(temp,filename);
      } catch { throw new DayModelError(503,'模型设置未能保存，请检查本机文件权限后重试。'); }
      finally { await rm(temp,{force:true}).catch(()=>{}); }
      cached=next;
      return publicSettings(next);
    });
    writes=operation.then(()=>{},()=>{});
    return operation;
  }

  async function resolve(revision:string,id?:string):Promise<DayModel> {
    const state=await current();
    if (state.revision!==revision) throw conflict();
    const connection=state.profiles.find(p=>p.id===(id ?? state.selected));
    if (!connection) throw invalid('找不到这个模型连接。');
    const {provider,baseUrl,model,apiKey}=connection;
    if (provider==='codex') return member;
    const official=builtins.some(p=>p.provider===provider && p.baseUrl===baseUrl);
    if (official && !apiKey) throw invalid('请在模型设置中填写此服务的 API 密钥，再测试或发送。');
    return createApiDayModel({provider,baseUrl,model,apiKey});
  }
  return {read:async()=>publicSettings(await current()),update,resolve};
}
