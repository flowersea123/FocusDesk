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
  const panel=screen.getByRole('dialog',{name:'AI 助手'});
  const input=within(panel).getByRole('textbox',{name:'问题'});
  expect(within(panel).getByRole('button',{name:'发送给 GPT'})).toBeDisabled();
  await userEvent.setup().click(within(panel).getByRole('button',{name:'有哪些事情还没有完成？'}));
  expect(input).toHaveValue('有哪些事情还没有完成？');expect(input).toHaveFocus();
  expect(within(panel).getByRole('button',{name:'发送给 GPT'})).toBeEnabled();
  expect(fetch).toHaveBeenCalledTimes(1);expect(fetch.mock.calls[0][0]).toBe('/api/v1/day-assistant/models');
  expect(input).toHaveAccessibleDescription(/GPT.*会收到当前问题/);
});

it('keeps cited source records and submits the confirmed model revision',async()=>{
  const fetch=mockApi();
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  const input=screen.getByRole('textbox',{name:'问题'});
  await waitFor(()=>expect(input).toBeEnabled());
  fireEvent.change(input,{target:{value:'报价进展如何？'}});
  await waitFor(()=>expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeEnabled());
  await userEvent.setup().click(screen.getByRole('button',{name:'发送给 GPT'}));
  expect(await screen.findByText('已核对运输报价。')).toBeVisible();
  await userEvent.setup().click(screen.getByText('1 条依据'));
  expect(screen.getByText('四张运输报价已核对。')).toBeVisible();
  await userEvent.setup().click(screen.getByText('记录编号'));
  expect(screen.getByText('note-1')).toBeVisible();
  const call=fetch.mock.calls.find(([url,init])=>url==='/api/v1/day-assistant'&&init?.method==='POST')!;
  expect(JSON.parse(call[1]!.body as string)).toEqual({date:'2026-12-01',question:'报价进展如何？',history:[],modelRevision:'r1'});
});

it('blocks sends until settings have loaded successfully and permits an explicit retry',async()=>{
  let fail=true;
  const fetch=vi.fn(async()=>fail?response({error:'private'},500):response(initial));vi.stubGlobal('fetch',fetch);
  render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  // The unconfirmed receiver keeps the composer disabled.

  expect(await screen.findByRole('alert')).toHaveTextContent('无法读取模型设置');
  expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeDisabled();
  fail=false;await userEvent.setup().click(screen.getByRole('button',{name:'重新读取连接'}));
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'问题'})).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Question'}});
  await waitFor(()=>expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeEnabled());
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
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Codex original question'}});
  await user.click(screen.getByRole('button',{name:'发送给 GPT'}));await screen.findByText('已核对运输报价。');
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Codex draft'}});
  await user.click(screen.getByRole('button',{name:'模型'}));
  await user.click(screen.getByRole('button',{name:/本机模型.*localhost:1234/}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'返回对话'})).toBeEnabled());
  await user.click(screen.getByRole('button',{name:'返回对话'}));
  expect(screen.queryByText('已核对运输报价。')).not.toBeInTheDocument();expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('');
  expect(screen.getByText(/接收者：本机模型 · http:\/\/localhost:1234\/v1 · local-synthetic/)).toBeVisible();
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Local question'}});
  await user.click(screen.getByRole('button',{name:'发送给 本机模型'}));await screen.findByText('已核对运输报价。');
  expect(posts[1].history).toEqual([]);
  await user.click(screen.getByRole('button',{name:'模型'}));await user.click(screen.getByRole('button',{name:/GPT 会员（Codex）.*GPT · Codex/}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'返回对话'})).toBeEnabled());await user.click(screen.getByRole('button',{name:'返回对话'}));
  expect(screen.getByText('Codex original question')).toBeVisible();expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Codex draft');
  await user.click(screen.getByRole('button',{name:'发送给 GPT'}));await waitFor(()=>expect(posts).toHaveLength(3));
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
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'My original question'}});await user.click(screen.getByRole('button',{name:'发送给 GPT'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('原问题保留在原连接');
  expect(screen.getByRole('button',{name:'发送给 本机模型'})).toBeDisabled();expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('');
  expect(posts).toBe(1);expect(reads).toBe(2);
});

it('reloads settings only when opened and stops a pending answer explicitly',async()=>{
  const fetch=mockApi(async(_url,init)=>new Promise((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')))));
  const {rerender}=render(<DayAssistant date="2026-12-01" open={false} onClose={()=>{}}/>);expect(fetch).not.toHaveBeenCalled();
  rerender(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Synthetic question'}});await userEvent.setup().click(screen.getByRole('button',{name:'发送给 GPT'}));
  expect(await screen.findByRole('status')).toHaveTextContent('GPT · Codex');expect(screen.getByRole('button',{name:'模型'})).toBeDisabled();
  await userEvent.setup().click(screen.getByRole('button',{name:'停止回答'}));expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Synthetic question');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('ignores a late answer after changing dates and restores the question only to its original date',async()=>{
  let finish:(value:unknown)=>void=()=>{};
  mockApi(async()=>new Promise(resolve=>{finish=resolve;}));
  const props={open:true,onClose:()=>{}};
  const {rerender}=render(<DayAssistant {...props} date="2026-12-01"/>);
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'问题'})).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Original date only'}});
  await userEvent.setup().click(screen.getByRole('button',{name:'发送给 GPT'}));
  rerender(<DayAssistant {...props} date="2026-11-30"/>);
  await waitFor(()=>expect(screen.queryByRole('button',{name:'停止回答'})).not.toBeInTheDocument());
  finish(response(exampleAnswer));
  expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('');
  expect(screen.queryByText('已核对运输报价。')).not.toBeInTheDocument();
  rerender(<DayAssistant {...props} date="2026-12-01"/>);
  expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Original date only');
});

function scopedApi(seed:Record<string,unknown>={}) {
  const settings={...structuredClone(initial),profiles:initial.profiles.map(p=>({...p,conversationScope:'scope-'+p.id}))};
  let doc:Record<string,unknown>={version:'initial',draft:'',exchanges:[],expanded:[],...seed};
  let finish:(value:unknown)=>void=()=>{};let questions=0;
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>{
    if(url==='/api/v1/day-assistant/models')return response(settings);
    if(url.startsWith('/api/v1/day-assistant/conversation')){
      if(init?.method==='PUT'){doc={...JSON.parse(init.body as string).conversation,version:'v'+Math.random()};}
      return response(structuredClone(doc));
    }
    questions++;return new Promise(resolve=>{finish=resolve;});
  });vi.stubGlobal('fetch',fetch);return {fetch,doc:()=>doc,questions:()=>questions,finish:()=>finish(response(exampleAnswer))};
}

it('restores an interrupted locally saved question as an editable draft without automatically resending',async()=>{
  const api=scopedApi({pendingQuestion:'Interrupted question'});render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Interrupted question'));
  expect(api.questions()).toBe(0);expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeEnabled();
});

it('saves the pending question before sending and clears only that pending question on success while preserving new typing',async()=>{
  const api=scopedApi();render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'问题'})).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Pending original'}});await userEvent.setup().click(screen.getByRole('button',{name:'发送给 GPT'}));
  await waitFor(()=>expect(api.questions()).toBe(1));expect(api.doc().pendingQuestion).toBe('Pending original');expect(api.doc().draft).toBe('');
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Next unsent draft'}});await waitFor(()=>expect(api.doc().draft).toBe('Next unsent draft'));
  api.finish();await screen.findByText('已核对运输报价。');await waitFor(()=>expect(api.doc().pendingQuestion).toBeUndefined());
  expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Next unsent draft');expect(api.doc().draft).toBe('Next unsent draft');expect(api.questions()).toBe(1);
});

it('preserves both an interrupted question and a different next draft until the user chooses how to recover',async()=>{
  const api=scopedApi({pendingQuestion:'Interrupted original',draft:'Newer draft'});render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);
  await screen.findByText('Interrupted original');expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Newer draft');expect(screen.getByRole('button',{name:'发送给 GPT'})).toBeDisabled();
  await userEvent.setup().click(screen.getByRole('button',{name:'追加到当前草稿'}));expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue('Newer draft\n\nInterrupted original');expect(api.questions()).toBe(0);
});

it('uses unverified membership only for one-shot questions without restoring, saving or attaching previous history',async()=>{
  const settings={...structuredClone(initial),profiles:initial.profiles.map(p=>({...p,...(p.id==='codex'?{conversationScope:'old-private-scope',memberIdentity:'unverified' as const}:{})}))};
  const posts:Record<string,unknown>[]=[];const fetch=vi.fn(async(url:string,init?:RequestInit)=>{
    if(url==='/api/v1/day-assistant/models')return response(settings);
    if(url==='/api/v1/day-assistant'){posts.push(JSON.parse(init!.body as string));return response(exampleAnswer);}
    throw Error('unverified membership must not access stored conversations');
  });vi.stubGlobal('fetch',fetch);
  const props={date:'2026-12-01',onClose:()=>{}};const {rerender}=render(<DayAssistant {...props} open/>);
  await screen.findByText(/尚未确认当前会员账号/);expect(screen.getByRole('textbox',{name:'问题'})).toHaveAccessibleDescription(/不会附带旧助手问答/);expect(screen.getByRole('textbox',{name:'问题'})).not.toHaveAccessibleDescription(/最近六轮/);const user=userEvent.setup();
  for(const question of ['One-shot first','One-shot second']){fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:question}});await user.click(screen.getByRole('button',{name:'发送给 GPT'}));await waitFor(()=>expect(posts).toHaveLength(question.endsWith('first')?1:2));await waitFor(()=>expect(screen.queryByRole('button',{name:'停止回答'})).not.toBeInTheDocument());}
  expect(posts.every(post=>Array.isArray(post.history)&&post.history.length===0&&post.conversationScope===undefined)).toBe(true);
  fireEvent.change(screen.getByRole('textbox',{name:'问题'}),{target:{value:'Do not restore this'}});rerender(<DayAssistant {...props} open={false}/>);rerender(<DayAssistant {...props} open/>);
  await waitFor(()=>expect(screen.getByRole('textbox',{name:'问题'})).toHaveValue(''));expect(screen.queryByText('已核对运输报价。')).not.toBeInTheDocument();expect(fetch.mock.calls.every(([url])=>!url.includes('/conversation'))).toBe(true);
});


it('shows three of 24 original sources first and restores both disclosure levels plus the final record number',async()=>{
  const sources=Array.from({length:24},(_,i)=>({id:'fiction-source-'+(i+1),kind:'confirmed-note' as const,source:'虚构记录',localTime:'09:'+String(i).padStart(2,'0'),text:'第'+(i+1)+'条虚构依据原文。'}));
  const answer={date:'2026-12-01',paragraphs:[{text:'这份虚构概述保留24条不同原始依据。',sourceIds:sources.map(source=>source.id)}],sources};
  const api=scopedApi({exchanges:[{question:'核对虚构长日',answer}]});const props={date:'2026-12-01',open:true,onClose:()=>{}};
  const first=render(<DayAssistant {...props}/>);const user=userEvent.setup();await screen.findByText('这份虚构概述保留24条不同原始依据。');
  await user.click(screen.getByText('24 条依据'));expect(screen.getByText('第1条虚构依据原文。')).toBeVisible();expect(screen.getByText('第3条虚构依据原文。')).toBeVisible();expect(screen.getByText('第4条虚构依据原文。')).not.toBeVisible();expect(screen.getByText('第24条虚构依据原文。')).not.toBeVisible();
  await user.click(screen.getByText('查看其余21条'));expect(screen.getByText('第24条虚构依据原文。')).toBeVisible();
  const finalRow=screen.getByText('第24条虚构依据原文。').closest('li')!;await user.click(within(finalRow).getByText('记录编号'));expect(within(finalRow).getByText('fiction-source-24')).toBeVisible();
  await waitFor(()=>expect(api.doc().expanded).toEqual(expect.arrayContaining(['0:0','0:0:more','0:0:source:fiction-source-24'])));
  first.unmount();render(<DayAssistant {...props}/>);await screen.findByText('这份虚构概述保留24条不同原始依据。');expect(screen.getByText('收起其余21条')).toBeVisible();expect(screen.getByText('第24条虚构依据原文。')).toBeVisible();expect(screen.getByText('fiction-source-24')).toBeVisible();
  await user.click(screen.getByText('收起其余21条'));expect(screen.getByText('第24条虚构依据原文。')).not.toBeVisible();await user.click(screen.getByText('查看其余21条'));expect(screen.getByText('fiction-source-24')).toBeVisible();
});

it('keeps three or fewer sources in the existing single disclosure',async()=>{
  const answer={...exampleAnswer,paragraphs:[{text:'三条虚构依据。',sourceIds:['first','second','last']}],sources:['first','second','last'].map(id=>({id,source:'虚构记录',text:id+'原文。'}))};
  scopedApi({exchanges:[{question:'简短引用',answer}]});render(<DayAssistant date="2026-12-01" open onClose={()=>{}}/>);await screen.findByText('三条虚构依据。');await userEvent.setup().click(screen.getByText('3 条依据'));for(const source of answer.sources)expect(screen.getByText(source.text)).toBeVisible();expect(screen.queryByText(/查看其余|收起其余/)).not.toBeInTheDocument();
});
