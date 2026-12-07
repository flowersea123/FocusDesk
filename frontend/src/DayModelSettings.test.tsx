import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {DEFAULT_DAY_MODEL_PROFILES,type DayModelSettings as Settings} from '../../contracts/day-model-provider';
import DayAssistant from './DayAssistant';
import DayModelSettings,{modelConversationKey,modelReady,modelRecipient} from './DayModelSettings';

const initial:Settings={revision:'r1',selected:'codex',profiles:DEFAULT_DAY_MODEL_PROFILES.map(p=>({...p}))};
function response(value:unknown,status=200) {return {ok:status>=200&&status<300,status,json:async()=>value};}
afterEach(()=>vi.unstubAllGlobals());

it('saves another connection with no id and supports a localhost endpoint with no API key',async()=>{
  const fetch=vi.fn(async(_url:string,_init:RequestInit)=>response(initial));vi.stubGlobal('fetch',fetch);
  const refresh=vi.fn(async()=>{});render(<DayModelSettings settings={initial} onRefresh={refresh} onFailure={()=>{}} onBack={()=>{}}/>);
  const user=userEvent.setup();await user.click(screen.getByRole('button',{name:'添加模型连接'}));
  fireEvent.change(screen.getByRole('textbox',{name:'连接名称'}),{target:{value:'本机'}});
  fireEvent.change(screen.getByRole('textbox',{name:'模型名称'}),{target:{value:'local-model'}});
  fireEvent.change(screen.getByRole('textbox',{name:'服务地址'}),{target:{value:'http://localhost:1234/v1'}});
  await user.click(screen.getByRole('button',{name:'保存并选用'}));await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toEqual({revision:'r1',provider:'openai-compatible',label:'本机',model:'local-model',baseUrl:'http://localhost:1234/v1'});
});

it('uses a password field and discards a typed key after saving without browser storage',async()=>{
  const cfg=structuredClone(initial);cfg.selected='gemini';cfg.profiles[1].hasApiKey=true;
  const fetch=vi.fn(async(_url:string,_init:RequestInit)=>response(cfg));vi.stubGlobal('fetch',fetch);
  const storage=vi.spyOn(Storage.prototype,'setItem');
  const refresh=vi.fn(async()=>{});render(<DayModelSettings settings={cfg} onRefresh={refresh} onFailure={()=>{}} onBack={()=>{}}/>);
  const field=screen.getByLabelText('API 密钥');expect(field).toHaveAttribute('type','password');expect(field).toHaveValue('');expect(field).toHaveAttribute('placeholder','••••••••（已保存，留空保留）');
  fireEvent.change(field,{target:{value:'SYNTHETIC_SECRET_ONLY'}});
  await userEvent.setup().click(screen.getByRole('button',{name:'保存并选用'}));await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(JSON.parse(fetch.mock.calls[0][1].body as string).apiKey).toBe('SYNTHETIC_SECRET_ONLY');expect(field).toHaveValue('');expect(storage).not.toHaveBeenCalled();
});

it('keeps a saved key on a blank save, and only clears it through the explicit checkbox',async()=>{
  const cfg=structuredClone(initial);cfg.selected='anthropic';cfg.profiles[2].hasApiKey=true;
  const fetch=vi.fn(async(_url:string,_init:RequestInit)=>response(cfg));vi.stubGlobal('fetch',fetch);
  const refresh=vi.fn(async()=>{});render(<DayModelSettings settings={cfg} onRefresh={refresh} onFailure={()=>{}} onBack={()=>{}}/>);
  const user=userEvent.setup();await user.click(screen.getByRole('button',{name:'保存并选用'}));await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
  expect(JSON.parse(fetch.mock.calls[0][1].body as string)).not.toHaveProperty('apiKey');expect(JSON.parse(fetch.mock.calls[0][1].body as string)).not.toHaveProperty('clearKey');
  await user.click(screen.getByRole('checkbox',{name:'清除已保存的密钥'}));await user.click(screen.getByRole('button',{name:'保存并选用'}));await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetch.mock.calls[1][1].body as string).clearKey).toBe(true);expect(screen.getByLabelText('API 密钥')).toBeDisabled();
});

it('tests and deletes the saved connection using only its id and revision',async()=>{
  const fetch=vi.fn(async(_url:string,_init:RequestInit)=>response({ok:true}));vi.stubGlobal('fetch',fetch);
  const cfg={...initial,selected:'gemini'};const refresh=vi.fn(async()=>{});
  render(<DayModelSettings settings={cfg} onRefresh={refresh} onFailure={()=>{}} onBack={()=>{}}/>);
  const user=userEvent.setup();await user.click(screen.getByRole('button',{name:'测试已保存连接'}));
  expect(await screen.findByRole('status')).toHaveTextContent('Gemini 连接测试通过');
  expect(fetch.mock.calls[0][0]).toBe('/api/v1/day-assistant/models/test');expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toEqual({revision:'r1',id:'gemini'});
  expect(refresh).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button',{name:'删除 / 重置连接'}));await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(fetch.mock.calls[1][1].method).toBe('DELETE');expect(JSON.parse(fetch.mock.calls[1][1].body as string)).toEqual({revision:'r1',id:'gemini'});
});

it('activates the membership connection without passing API configuration fields',async()=>{
  const fetch=vi.fn(async(_url:string,_init:RequestInit)=>response(initial));vi.stubGlobal('fetch',fetch);
  render(<DayModelSettings settings={initial} onRefresh={async()=>{}} onFailure={()=>{}} onBack={()=>{}}/>);
  expect(screen.queryByRole('button',{name:'重置默认连接'})).not.toBeInTheDocument();expect(screen.queryByLabelText('API 密钥')).not.toBeInTheDocument();expect(screen.getByRole('textbox',{name:'模型名称'})).toBeDisabled();
  await userEvent.setup().click(screen.getByRole('button',{name:'保存并选用'}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledOnce());expect(JSON.parse(fetch.mock.calls[0][1].body as string)).toEqual({revision:'r1',id:'codex'});
});

it('blocks day sends after a settings error until the user reloads configuration',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='PUT'?response({error:'设置失败'},500):response(initial)));
  const user=userEvent.setup();render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByText(/接收者：GPT/)).toBeVisible());
  await user.click(screen.getByRole('button',{name:'模型'}));await user.click(screen.getByRole('button',{name:'保存并选用'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('设置失败');await user.click(screen.getByRole('button',{name:'返回对话'}));
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Do not send'}});expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeDisabled();
  await user.click(screen.getByRole('button',{name:'重新读取连接'}));await waitFor(()=>expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeEnabled());
});

it('isolates history keys by date, provider, connection, endpoint and model',()=>{
  const original=initial.profiles[1];const key=modelConversationKey('2026-12-01',original);
  for (const changes of [{provider:'anthropic' as const},{id:'gemini-2'},{baseUrl:'https://other.example'},{model:'different'}]) expect(modelConversationKey('2026-12-01',{...original,...changes})).not.toBe(key);
  expect(modelConversationKey('2026-12-02',original)).not.toBe(key);
  expect(modelConversationKey('2026-12-01',{...original,label:'Renamed'})).toBe(key);
});

it('preserves unsaved settings until the user explicitly abandons them',async()=>{
  const back=vi.fn();render(<DayModelSettings settings={{...initial,selected:'gemini'}} onRefresh={async()=>{}} onFailure={()=>{}} onBack={back}/>);
  const user=userEvent.setup();fireEvent.change(screen.getByRole('textbox',{name:'连接名称'}),{target:{value:'Work account'}});
  fireEvent.change(screen.getByLabelText('API 密钥'),{target:{value:'synthetic-unsaved'}});
  await user.click(screen.getByRole('button',{name:'返回对话'}));expect(back).not.toHaveBeenCalled();expect(screen.getByRole('alert')).toHaveTextContent('尚未保存');
  await user.click(screen.getByRole('button',{name:'继续编辑'}));expect(screen.getByLabelText('API 密钥')).toHaveValue('synthetic-unsaved');
  await user.click(screen.getByRole('button',{name:'返回对话'}));await user.click(screen.getByRole('button',{name:'放弃修改并返回'}));expect(back).toHaveBeenCalledOnce();
});

it('keeps anonymous loopback connections ready and distinguishes gateway project paths',()=>{
  const profile=initial.profiles[3];
  for (const host of ['localhost','127.0.0.1','127.0.0.2','[::1]']) expect(modelReady({...profile,baseUrl:'http://'+host+':1234/v1'})).toBe(true);
  expect(modelReady({...profile,baseUrl:'https://api.openai.com/v1'})).toBe(false);
  expect(modelRecipient({...profile,baseUrl:'https://gateway.example/project-A/v1'})).toContain('/project-A/v1');
  expect(modelRecipient({...profile,baseUrl:'https://gateway.example/project-B/v1'})).toContain('/project-B/v1');
});

it('allows keyless custom HTTPS services and requires keys only for known official destinations',()=>{
  for (const profile of initial.profiles.filter(p=>p.provider!=='codex')) expect(modelReady(profile)).toBe(false);
  expect(modelReady({...initial.profiles[3],baseUrl:'https://anonymous.fixture.test/v1'})).toBe(true);
  expect(modelReady({...initial.profiles[3],baseUrl:'not-an-address'})).toBe(false);
});

it('keeps unsaved edits on a newer settings read and requires explicit abandonment before editing another connection',async()=>{
  const props={onRefresh:async()=>{},onFailure:()=>{},onBack:()=>{}};
  const {rerender}=render(<DayModelSettings {...props} settings={{...initial,selected:'gemini'}}/>);
  fireEvent.change(screen.getByRole('textbox',{name:'连接名称'}),{target:{value:'Unsaved project'}});fireEvent.change(screen.getByLabelText('API 密钥'),{target:{value:'unsaved-key'}});
  rerender(<DayModelSettings {...props} settings={{...initial,revision:'r2',selected:'anthropic'}}/>);
  expect(screen.getByRole('textbox',{name:'连接名称'})).toHaveValue('Unsaved project');expect(screen.getByLabelText('API 密钥')).toHaveValue('unsaved-key');
  const user=userEvent.setup();await user.click(screen.getByRole('button',{name:'编辑 Claude'}));expect(screen.getByRole('alert')).toHaveTextContent('切换会放弃');expect(screen.getByLabelText('API 密钥')).toHaveValue('unsaved-key');
  await user.click(screen.getByRole('button',{name:'继续编辑当前连接'}));expect(screen.getByRole('textbox',{name:'连接名称'})).toHaveValue('Unsaved project');
  await user.click(screen.getByRole('button',{name:'编辑 Claude'}));await user.click(screen.getByRole('button',{name:'放弃修改并切换'}));expect(screen.getByRole('textbox',{name:'连接名称'})).toHaveValue('Claude');
});
