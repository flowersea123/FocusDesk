import {fireEvent,render,screen,within,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach,expect,it,vi} from 'vitest';
import {DEFAULT_DAY_MODEL_PROFILES,type DayModelSettings} from '../../contracts/day-model-provider';
import DayAssistant from './DayAssistant';

const initial:DayModelSettings={revision:'r1',selected:'codex',profiles:DEFAULT_DAY_MODEL_PROFILES.map(p=>({...p}))};
const exampleAnswer={date:'2026-12-01',paragraphs:[{text:'已核对运输报价。',sourceIds:['note-1']}],sources:[{id:'note-1',localTime:'09:20',source:'手动记录',kind:'confirmed-note',text:'四张运输报价已核对。'}]};
function response(value:unknown,status=200) {return {ok:status>=200&&status<300,status,json:async()=>value};}
function mockApi(handler?:(url:string,init?:RequestInit)=>unknown) {
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>{
    if (url==='/api/v1/day-assistant/models'&&!init?.method) return response(initial);
    return handler?.(url,init)??response(exampleAnswer);
  });vi.stubGlobal('fetch',fetch);return fetch;
}
afterEach(()=>vi.unstubAllGlobals());

it('lets a suggestion prepare a question after reading settings without sending local records',async()=>{
  const fetch=mockApi();
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  const panel=screen.getByRole('dialog',{name:"AI Assistant"});
  const input=within(panel).getByRole('textbox',{name:"Question"});
  expect(within(panel).getByRole('button',{name:"Send to GPT"})).toBeDisabled();
  await userEvent.setup().click(within(panel).getByRole('button',{name:"What is still unfinished?"}));
  expect(input).toHaveValue('有哪些事情还没有完成？');expect(input).toHaveFocus();
  expect(within(panel).getByRole('button',{name:"Send to GPT"})).toBeEnabled();
  expect(fetch).toHaveBeenCalledTimes(1);expect(fetch.mock.calls[0][0]).toBe('/api/v1/day-assistant/models');
  expect(input).toHaveAccessibleDescription(/交给 GPT/);
});

it('keeps cited source records and submits the confirmed model revision',async()=>{
  const fetch=mockApi();
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  const input=screen.getByRole('textbox',{name:"Question"});
  fireEvent.change(input,{target:{value:'报价进展如何？'}});
  await waitFor(()=>expect(screen.getByRole('button',{name:"Send to GPT"})).toBeEnabled());
  await userEvent.setup().click(screen.getByRole('button',{name:"Send to GPT"}));
  expect(await screen.findByText('已核对运输报价。')).toBeVisible();
  await userEvent.setup().click(screen.getByText('1 条依据'));
  expect(screen.getByText('四张运输报价已核对。')).toBeVisible();
  await userEvent.setup().click(screen.getByText("Record ID"));
  expect(screen.getByText('note-1')).toBeVisible();
  const call=fetch.mock.calls.find(([url,init])=>url==='/api/v1/day-assistant'&&init?.method==='POST')!;
  expect(JSON.parse(call[1]!.body as string)).toEqual({date:'2026-12-01',question:'报价进展如何？',history:[],modelRevision:'r1'});
});

it('blocks sends until settings have loaded successfully and permits an explicit retry',async()=>{
  let fail=true;
  const fetch=vi.fn(async()=>fail?response({error:'private'},500):response(initial));vi.stubGlobal('fetch',fetch);
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  fireEvent.change(screen.getByRole('textbox',{name:"Question"}),{target:{value:'Question'}});
  expect(await screen.findByRole('alert')).toHaveTextContent('无法读取模型设置');
  expect(screen.getByRole('button',{name:"Send to GPT"})).toBeDisabled();
  fail=false;await userEvent.setup().click(screen.getByRole('button',{name:"Reload connections"}));
  await waitFor(()=>expect(screen.getByRole('button',{name:"Send to GPT"})).toBeEnabled());
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('isolates conversations and drafts for each actual recipient, and restores them when switching back',async()=>{
  let state=structuredClone(initial);
  state.profiles.push({id:'local-a',provider:'openai-compatible',label:'本机模型',model:'local-synthetic',baseUrl:'http://localhost:1234/v1',hasApiKey:false});
  const posts:Record<string,unknown>[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
    if (url==='/api/v1/day-assistant/models') {
      if (init?.method==='PUT') {state={...state,revision:'r'+(Number(state.revision.slice(1))+1),selected:JSON.parse(init.body as string).id};}
      return response(state);
    }
    posts.push(JSON.parse(init!.body as string));return response(exampleAnswer);
  }));
  const user=userEvent.setup();render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByText(/接收者：GPT/)).toBeVisible());
  fireEvent.change(screen.getByRole('textbox',{name:"Question"}),{target:{value:'Codex original question'}});
  await user.click(screen.getByRole('button',{name:"Send to GPT"}));await screen.findByText('已核对运输报价。');
  fireEvent.change(screen.getByRole('textbox',{name:"Question"}),{target:{value:'Codex draft'}});
  await user.click(screen.getByRole('button',{name:"Model"}));
  await user.click(screen.getByRole('button',{name:/本机模型.*localhost:1234/}));
  await waitFor(()=>expect(screen.getByRole('button',{name:"Back to chat"})).toBeEnabled());
  await user.click(screen.getByRole('button',{name:"Back to chat"}));
  expect(screen.queryByText('已核对运输报价。')).not.toBeInTheDocument();expect(screen.getByRole('textbox',{name:"Question"})).toHaveValue('');
  expect(screen.getByText(/接收者：本机模型 · localhost:1234 · local-synthetic/)).toBeVisible();
  fireEvent.change(screen.getByRole('textbox',{name:"Question"}),{target:{value:'Local question'}});
  await user.click(screen.getByRole('button',{name:'发送给 本机模型'}));await screen.findByText('已核对运输报价。');
  expect(posts[1].history).toEqual([]);
  await user.click(screen.getByRole('button',{name:"Model"}));await user.click(screen.getByRole('button',{name:/GPT 会员（Codex）.*GPT · Codex/}));
  await waitFor(()=>expect(screen.getByRole('button',{name:"Back to chat"})).toBeEnabled());await user.click(screen.getByRole('button',{name:"Back to chat"}));
  expect(screen.getByText('Codex original question')).toBeVisible();expect(screen.getByRole('textbox',{name:"Question"})).toHaveValue('Codex draft');
  await user.click(screen.getByRole('button',{name:"Send to GPT"}));await waitFor(()=>expect(posts).toHaveLength(3));
  expect(posts[2].history).toEqual([{role:'user',text:'Codex original question'},{role:'assistant',text:'已核对运输报价。'}]);
});

it('refreshes the actual recipient after a send conflict without retrying or transferring history',async()=>{
  let reads=0;let posts=0;
  const local={id:'local-a',provider:'openai-compatible' as const,label:'本机模型',model:'local',baseUrl:'http://localhost:1234/v1',hasApiKey:false};
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    if (url==='/api/v1/day-assistant/models') {reads++;return response(reads===1?initial:{...initial,revision:'r2',selected:local.id,profiles:[...initial.profiles,local]});}
    posts++;return response({error:'changed'},409);
  }));
  const user=userEvent.setup();render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByText(/接收者：GPT/)).toBeVisible());
  fireEvent.change(screen.getByRole('textbox',{name:"Question"}),{target:{value:'My original question'}});await user.click(screen.getByRole('button',{name:"Send to GPT"}));
  expect(await screen.findByRole('alert')).toHaveTextContent('核对当前接收者后重新发送');
  expect(screen.getByRole('button',{name:'发送给 本机模型'})).toBeEnabled();expect(screen.getByRole('textbox',{name:"Question"})).toHaveValue('My original question');
  expect(posts).toBe(1);expect(reads).toBe(2);
});

it('reloads settings only when opened and stops a pending answer explicitly',async()=>{
  const fetch=mockApi(async(_url,init)=>new Promise((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')))));
  const {rerender}=render(<DayAssistant date="2026-12-01" open={false} onClose={()=>{}}/>);expect(fetch).not.toHaveBeenCalled();
  rerender(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('textbox',{name:"Question"}),{target:{value:'Synthetic question'}});await userEvent.setup().click(screen.getByRole('button',{name:"Send to GPT"}));
  expect(await screen.findByRole('status')).toHaveTextContent('GPT · Codex');expect(screen.getByRole('button',{name:"Model"})).toBeDisabled();
  await userEvent.setup().click(screen.getByRole('button',{name:"Stop response"}));expect(screen.getByRole('textbox',{name:"Question"})).toHaveValue('Synthetic question');
  expect(fetch).toHaveBeenCalledTimes(2);
});
