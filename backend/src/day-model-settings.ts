import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { DEFAULT_DAY_MODEL_PROFILES, type DayModelProfile, type DayModelSettings } from '../../contracts/day-model-provider.ts';
import { askDayModel, DayModelError, type DayModel } from './day-assistant-model.ts';
import { createApiDayModel } from './day-model-api.ts';
import { isLoopback } from './write-policy.ts';
import {createMemberIdentityProbe,type MemberIdentityProbe} from './member-identity.ts';

type Connection = Omit<DayModelProfile,'hasApiKey'> & {apiKey?:string};
type State = {revision:string;selected:string;profiles:Connection[];memberFingerprint?:string|null};
const limit = 32;
const builtins:Connection[] = DEFAULT_DAY_MODEL_PROFILES.map(({hasApiKey:_,...p})=>
  p.provider === 'codex' ? {...p,model:process.env.FOCUSDESK_DAY_MODEL?.trim() || p.model} : p);
const freshState = ():State => ({revision:randomUUID(),selected:'codex',profiles:builtins.map(p=>({...p,conversationScope:randomUUID()}))});
const invalid = (message:string) => new DayModelError(400,message);
const conflict = () => Object.assign(new DayModelError(409,'模型连接或会员账户已变更。请重新读取，核对接收方后再发送。'),{code:'MODEL_CONNECTION_CHANGED'});
function publicSettings(state:State):DayModelSettings {
  return {revision:state.revision,selected:state.selected,profiles:state.profiles.map(({apiKey,...p})=>{
    if(p.provider!=='codex')return {...p,hasApiKey:!!apiKey};
    const {conversationScope,...profile}=p;
    return {...profile,hasApiKey:false,memberIdentity:state.memberFingerprint ? 'verified' as const : 'unverified' as const,
      ...(state.memberFingerprint ? {conversationScope} : {})};
  })};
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
  const unchanged=previous && previous.provider===provider && previous.baseUrl===baseUrl && previous.model===(input.model as string).trim() && previous.apiKey===apiKey;
  return {id:previous?.id ?? randomUUID(),conversationScope:unchanged ? previous.conversationScope ?? randomUUID() : randomUUID(),provider,label:(input.label as string).trim(),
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
    if (row.provider==='codex') { if (row.id!=='codex') throw bad(); return {...builtins[0],conversationScope:plain(row.conversationScope,100) ? row.conversationScope : randomUUID()}; }
    return {...edited(row),id:row.id,conversationScope:plain(row.conversationScope,100) ? row.conversationScope : randomUUID()};
  });
  if (!ids.has(value.selected) || builtins.some(p=>!ids.has(p.id))) throw bad();
  if(value.memberFingerprint!==undefined && value.memberFingerprint!==null && !/^[a-f0-9]{64}$/u.test(value.memberFingerprint))throw bad();
  return {revision:value.revision,selected:value.selected,profiles,...(value.memberFingerprint!==undefined ? {memberFingerprint:value.memberFingerprint} : {})};
}

export function createDayModelSettings(dataPath:string, member:DayModel=askDayModel, memberIdentity?:MemberIdentityProbe) {
  const fixedMember=member!==askDayModel && !memberIdentity;
  const identity:MemberIdentityProbe=memberIdentity ?? (fixedMember ? async()=> '0'.repeat(64) : createMemberIdentityProbe());
  const filename=dataPath+'.day-models.json';
  let cached:State|undefined;
  let writes=Promise.resolve();
  let loading:Promise<State>|undefined;
  async function load():Promise<State> {
    if (cached) return cached;
    try {
      const raw=await readFile(filename,'utf8'), loaded=loadState(raw);
      // Persist newly allocated scopes before exposing them, including legacy settings.
      if (JSON.stringify(loaded)!==raw) await persist(loaded);
      return cached ??= loaded;
    }
    catch(error) {
      if ((error as NodeJS.ErrnoException).code==='ENOENT') {
        const created=freshState();await persist(created);return cached ??= created;
      }
      throw new DayModelError(503,'本机的模型设置无法读取，请检查配置文件。');
    }
  }

  async function current():Promise<State> {return cached ?? (loading ??= load().catch(error=>{loading=undefined;throw error;}));}

  async function persist(next:State) {
    const temp=filename+'.'+randomUUID()+'.tmp';
    try {await writeFile(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});await rename(temp,filename);}
    catch {throw new DayModelError(503,'模型设置未能保存，请检查本机文件权限后重试。');}
    finally {await rm(temp,{force:true}).catch(()=>{});}
  }

  async function refreshIdentity(state:State):Promise<State> {
    const observed=await identity().catch(()=>null),fingerprint=observed && /^[a-f0-9]{64}$/u.test(observed) ? observed : null;
    if(state.memberFingerprint===fingerprint)return state;
    const next={...state,memberFingerprint:fingerprint,revision:randomUUID(),
      profiles:state.profiles.map(p=>p.provider==='codex' ? {...p,conversationScope:randomUUID()} : p)};
    await persist(next);cached=next;return next;
  }
  function synchronized() {
    const operation=writes.then(async()=>refreshIdentity(await current()));
    writes=operation.then(()=>{},()=>{});return operation;
  }

  function update(input:Record<string,unknown>, remove=false) {
    const operation=writes.then(async()=>{
      const state=await refreshIdentity(await current());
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
          profiles=preset ? profiles.map(p=>p.id===previous.id ? {...preset,conversationScope:randomUUID()} : p) : profiles.filter(p=>p.id!==previous.id);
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
      const next={...state,selected,profiles,revision:randomUUID()};
      await persist(next);
      cached=next;
      return publicSettings(next);
    });
    writes=operation.then(()=>{},()=>{});
    return operation;
  }

  async function resolve(revision:string,id?:string):Promise<DayModel> {
    const state=await synchronized();
    if (state.revision!==revision) throw conflict();
    const connection=state.profiles.find(p=>p.id===(id ?? state.selected));
    if (!connection) throw invalid('找不到这个模型连接。');
    const {provider,baseUrl,model,apiKey}=connection;
    if (provider==='codex') {
      const guard=async()=>{
        const latest=await synchronized(), selected=latest.profiles.find(p=>p.id===connection.id)!;
        if(latest.revision!==state.revision || latest.memberFingerprint!==state.memberFingerprint || selected.conversationScope!==connection.conversationScope)throw conflict();
        if(identity.executionBinding) {
          const binding=await identity.executionBinding();
          if((binding?.fingerprint ?? null)!==state.memberFingerprint) {await synchronized();throw conflict();}
          if(binding)return {workspaceId:binding.workspaceId};
        }
      };
      const bound:DayModel=async input=>{
        await guard();
        if(!state.memberFingerprint && input.history.length)throw conflict();
        const answer=await member({...input,beforeMemberExecute:guard});
        await guard();return answer;
      };
      Object.defineProperty(bound,'requestBudget',{get:()=>member.requestBudget});
      bound.requestSize=member.requestSize?.bind(member);
      if(member.prepareCapacity)bound.prepareCapacity=async signal=>{await guard();await member.prepareCapacity!(signal);await guard();};
      return bound;
    }
    const official=builtins.some(p=>p.provider===provider && p.baseUrl===baseUrl);
    if (official && !apiKey) throw invalid('请在模型设置中填写此服务的 API 密钥，再测试或发送。');
    return createApiDayModel({provider,baseUrl,model,apiKey});
  }
  async function checkBinding(revision:string,scope:string) {
    const state=await synchronized(), profile=state.profiles.find(p=>p.id===state.selected)!;
    if (revision!==state.revision || !scope || scope!==profile.conversationScope || (profile.provider==='codex' && !state.memberFingerprint)) throw conflict();
    return profile;
  }
  return {read:async()=>publicSettings(await synchronized()),update,resolve,checkBinding,fixedMember};
}
