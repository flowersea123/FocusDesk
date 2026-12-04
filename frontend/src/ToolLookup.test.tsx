import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,fireEvent,render,screen,waitFor} from '@testing-library/react';
import ToolLookup from './ToolLookup';
import type {ToolLookupResult} from '../../contracts/tool-lookup';

const endpoint='/api/v1/focus-review/tool-lookup';
const query='保留编号 批量补零';
const date='2026-11-29';
const props={binding:'PRIVATE_REPORT_ONE',date,query,localCheck:'PRIVATE_CHECK：按清单保留原编号。',onRestoreQuery:vi.fn()};
const ticket=(id='lookup-one')=>({id,url:'codex://new?prompt=public-only',expiresAt:'2030-01-01T00:00:00Z'});
const found:Extract<ToolLookupResult,{status:'found'}>={status:'found',name:'合成公开工具',summary:'官方说明支持保留已有编号。',conditions:'先复制文件，再核对清单。',
  steps:['给两个副本补零，保留原编号。','对照清单确认编号和扩展名没有改变。'],sources:[{title:'合成官方说明',url:'https://docs.example.com/rename'}]};
beforeEach(()=>{sessionStorage.clear();vi.clearAllMocks();});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it('makes no request or navigation before explicit preparation and sends only the visible query',async()=>{
  const open=vi.spyOn(window,'open').mockImplementation(()=>null);const adopt=vi.fn();let ready=false;
  const fetcher=vi.fn(async(url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json(ready?{state:'ready',result:found}:{state:'pending',...ticket()}));
  vi.stubGlobal('fetch',fetcher);render(<ToolLookup {...props} onUseAdvice={adopt}/>);
  expect(fetcher).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));
  const link=await screen.findByRole('link',{name:'打开 Codex，确认后发送 ↗'});
  expect(link).toHaveAttribute('href','codex://new?prompt=public-only');expect(link).toHaveAttribute('referrerpolicy','no-referrer');
  const post=fetcher.mock.calls.find(([,init])=>init?.method==='POST')!;
  expect(post[0]).toBe(endpoint);expect(JSON.parse(String(post[1]?.body))).toEqual({consent:true,query});
  expect(String(post[1]?.body)).not.toContain('PRIVATE');expect(String(post[1]?.body)).not.toContain(date);
  expect(adopt).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
  ready=true;fireEvent(window,new Event('focus'));
  expect(await screen.findByRole('heading',{name:'合成公开工具'})).toBeVisible();
  expect(screen.getByRole('link',{name:'合成官方说明 ↗'})).toHaveAttribute('rel','noopener noreferrer');
  expect(screen.getByRole('link',{name:'合成官方说明 ↗'})).toHaveAttribute('referrerpolicy','no-referrer');
  expect(adopt).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:"Add instructions to plan"}));
  expect(adopt).toHaveBeenCalledOnce();expect(adopt.mock.lastCall?.[0]).toBe(date);
  expect(adopt.mock.lastCall?.[1]).toContain('PRIVATE_CHECK');expect(adopt.mock.lastCall?.[1]).toContain(found.sources[0].url);
  expect(adopt.mock.lastCall?.[1].length).toBeLessThanOrEqual(240);
  expect(fetcher.mock.calls.filter(([,init])=>init?.method && init.method!=='GET')).toHaveLength(1);
});

it('does not bind a late old answer to edited words and explicitly revokes before preparing the new query',async()=>{
  let resolveOld!:(response:Response)=>void;let posts=0;
  const fetcher=vi.fn(async(url:string,init?:RequestInit)=>{
    if(init?.method==='DELETE')return Response.json({deleted:true});
    if(init?.method==='POST')return Response.json(ticket(++posts===1?'old':'new'));
    if(url.endsWith('id=old'))return new Promise<Response>(resolve=>resolveOld=resolve);
    return Response.json({state:'ready',result:{...found,name:'新问题的工具'}});
  });vi.stubGlobal('fetch',fetcher);const adopt=vi.fn();
  const view=render(<ToolLookup {...props} onUseAdvice={adopt}/>);
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await waitFor(()=>expect(resolveOld).toBeTypeOf('function'));
  view.rerender(<ToolLookup {...props} query="当前新问题" onUseAdvice={adopt}/>);
  await act(async()=>resolveOld(Response.json({state:'ready',result:found})));
  expect(screen.queryByRole('heading',{name:'合成公开工具'})).toBeNull();expect(screen.queryByRole('button',{name:"Add instructions to plan"})).toBeNull();
  expect(screen.getByText(/搜索词已改/)).toBeVisible();expect(posts).toBe(1);
  fireEvent.click(screen.getByRole('button',{name:"Prepare with current terms"}));
  expect(await screen.findByRole('heading',{name:'新问题的工具'})).toBeVisible();
  const mutations=fetcher.mock.calls.filter(([,init])=>init?.method);
  expect(mutations.map(([,init])=>init?.method)).toEqual(['POST','DELETE','POST']);
  expect(JSON.parse(String(mutations[2][1]?.body))).toEqual({consent:true,query:'当前新问题'});expect(adopt).not.toHaveBeenCalled();
});

it('resumes after refresh only for the same report binding, even on the same date and identical words',async()=>{
  let ready=false;const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json(ready?{state:'ready',result:found}:{state:'pending',...ticket()}));
  vi.stubGlobal('fetch',fetcher);const first=render(<ToolLookup {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByRole('link',{name:'打开 Codex，确认后发送 ↗'});first.unmount();
  ready=true;fetcher.mockClear();const reopened=render(<ToolLookup {...props}/>);
  expect(await screen.findByRole('heading',{name:'合成公开工具'})).toBeVisible();expect(fetcher.mock.calls.every(([,init])=>!init?.method)).toBe(true);reopened.unmount();
  fetcher.mockClear();render(<ToolLookup {...props} binding="PRIVATE_REPORT_TWO"/>);
  expect(screen.queryByRole('article',{name:"Public tool search results"})).toBeNull();expect(fetcher).not.toHaveBeenCalled();
});

it('can restore prepared words after a reload without silently applying an answer to current edited words',async()=>{
  const restore=vi.fn();const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json({state:'pending',...ticket()}));
  vi.stubGlobal('fetch',fetcher);const first=render(<ToolLookup {...props}/>);fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByRole('link');first.unmount();
  fetcher.mockClear();render(<ToolLookup {...props} query="不同公开词" onRestoreQuery={restore}/>);
  expect(fetcher).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:"Restore last query"}));expect(restore).toHaveBeenCalledWith(query);
});

it('shows uncertainty and citations without offering adoption',async()=>{
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json({state:'ready',result:{status:'uncertain',summary:'没有足够官方资料确认适用。',sources:found.sources}})));
  render(<ToolLookup {...props} onUseAdvice={vi.fn()}/>);fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));
  expect(await screen.findByText('没有足够官方资料确认适用。')).toBeVisible();expect(screen.getByRole('link',{name:'合成官方说明 ↗'})).toBeVisible();
  expect(screen.queryByRole('button',{name:"Add instructions to plan"})).toBeNull();
});

it('preserves words after preparation failure and retries only when clicked',async()=>{
  let tries=0;const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return ++tries===1?Response.json({error:'本机查询暂不可用，请重试。'},{status:503}):Response.json(ticket());
    return Response.json({state:'pending',...ticket()});
  });vi.stubGlobal('fetch',fetcher);render(<ToolLookup {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));expect(await screen.findByText('本机查询暂不可用，请重试。')).toBeVisible();expect(tries).toBe(1);
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByRole('link');expect(tries).toBe(2);
});

it('rejects malformed returned sources, retries reads and cleans up only after a successful revoke',async()=>{
  let valid=false,canDelete=false;const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>{
    if(init?.method==='POST')return Response.json(ticket());
    if(init?.method==='DELETE')return canDelete?Response.json({deleted:true}):Response.json({error:'暂时无法撤销。'},{status:503});
    return Response.json({state:'ready',result:valid?found:{...found,sources:[{title:'坏地址',url:'http://127.0.0.1/private'}]}});
  });vi.stubGlobal('fetch',fetcher);render(<ToolLookup {...props} onUseAdvice={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));expect(await screen.findByText(/返回的工具资料还不完整/)).toBeVisible();expect(screen.queryByRole('link',{name:'坏地址 ↗'})).toBeNull();
  valid=true;fireEvent.click(screen.getByRole('button',{name:"Reload results"}));await screen.findByRole('heading',{name:'合成公开工具'});
  fireEvent.click(screen.getByRole('button',{name:"Undo this query"}));expect(await screen.findByText('暂时无法撤销。')).toBeVisible();expect(screen.getByRole('heading',{name:'合成公开工具'})).toBeVisible();
  canDelete=true;fireEvent.click(screen.getByRole('button',{name:"Undo this query"}));await screen.findByText('查询已撤销，本页不会再采用它的结果。');
  expect(screen.queryByRole('article',{name:"Public tool search results"})).toBeNull();expect(sessionStorage.length).toBe(0);
});

it('does not create a replacement if revoking the old query fails',async()=>{
  let posts=0;vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{
    if(init?.method==='POST'){posts++;return Response.json(ticket());}
    if(init?.method==='DELETE')return Response.json({error:'旧查询暂时无法撤销。'},{status:503});
    return Response.json({state:'pending',...ticket()});
  }));const view=render(<ToolLookup {...props}/>);fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByRole('link');
  view.rerender(<ToolLookup {...props} query="新词"/>);fireEvent.click(screen.getByRole('button',{name:"Prepare with current terms"}));
  expect(await screen.findByText('旧查询暂时无法撤销。')).toBeVisible();expect(posts).toBe(1);expect(screen.getByRole('button',{name:"Restore last query"})).toBeEnabled();
});

it('keeps a long trial intact and requires legal plan length before explicit adoption',async()=>{
  const long={...found,steps:['保留原编号，'.repeat(30),'核对文件扩展名，'.repeat(25)]};
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json({state:'ready',result:long})));
  const adopt=vi.fn();render(<ToolLookup {...props} onUseAdvice={adopt}/>);fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));
  const editor=await screen.findByLabelText("Text for plan");expect((editor as HTMLTextAreaElement).value).toContain(long.steps[0]);
  expect(screen.getByRole('button',{name:"Add instructions to plan"})).toBeDisabled();expect(adopt).not.toHaveBeenCalled();
  fireEvent.change(editor,{target:{value:'先对两份副本试用，再核对原编号。'}});fireEvent.click(screen.getByRole('button',{name:"Add instructions to plan"}));
  expect(adopt).toHaveBeenCalledExactlyOnceWith(date,'先对两份副本试用，再核对原编号。');
});

it('prefers the compact actionable trial so normal results fit the existing plan without rewriting long steps',async()=>{
  const compact={...found,trial:'先在两份副本上补零，再按清单核对原编号。',steps:['详细解释准备。'.repeat(25),'详细解释核对。'.repeat(25)]};
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json({state:'ready',result:compact})));
  const adopt=vi.fn();render(<ToolLookup {...props} onUseAdvice={adopt}/>);fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));
  expect(await screen.findByText(compact.trial)).toBeVisible();expect(screen.queryByLabelText("Text for plan")).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Add instructions to plan"}));
  expect(adopt.mock.lastCall?.[1]).toContain(compact.trial);expect(adopt.mock.lastCall?.[1]).not.toContain(compact.steps[0]);expect(adopt.mock.lastCall?.[1].length).toBeLessThanOrEqual(240);
});

it('keeps results only on an explicit click and shows one saved answer after clearing temporary files',async()=>{
  const keep=vi.fn(),adopt=vi.fn();
  const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):init?.method==='DELETE'?Response.json({deleted:true}):Response.json({state:'ready',result:found}));
  vi.stubGlobal('fetch',fetcher);const view=render(<ToolLookup {...props} onKeepLookup={keep} onUseAdvice={adopt}/>);
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByRole('heading',{name:'合成公开工具'});
  expect(keep).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:"Save results in summary"}));expect(keep).toHaveBeenCalledExactlyOnceWith(query,found);
  expect(screen.queryByText("Saved in this summary")).toBeNull();
  view.rerender(<ToolLookup {...props} onKeepLookup={keep} onUseAdvice={adopt} keptLookup={{query,result:found}}/>);
  expect(screen.getByText("Saved in this summary")).toBeVisible();expect(screen.getAllByRole('article',{name:"Public tool search results"})).toHaveLength(1);
  fireEvent.click(screen.getByRole('button',{name:"Clear temporary query files"}));await screen.findByText('临时查询已清除，留在总结里的结果仍可查看。');
  expect(screen.getAllByRole('article',{name:"Public tool search results"})).toHaveLength(1);expect(sessionStorage.length).toBe(0);
  fireEvent.click(screen.getByRole('button',{name:"Add instructions to plan"}));expect(adopt.mock.lastCall?.[0]).toBe(date);
  view.unmount();fetcher.mockClear();render(<ToolLookup {...props} onUseAdvice={adopt} keptLookup={{query,result:found}}/>);
  expect(screen.getByRole('heading',{name:'合成公开工具'})).toBeVisible();expect(fetcher).not.toHaveBeenCalled();
});

it('retains saved sources and adoption after temporary ticket expiry, but hides the answer for changed query or report',async()=>{
  const firstFetch=vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json(ticket()):Response.json({state:'pending',...ticket()}));vi.stubGlobal('fetch',firstFetch);
  const first=render(<ToolLookup {...props}/>);fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByRole('link');first.unmount();
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:'expired'},{status:410})));
  const view=render(<ToolLookup {...props} onUseAdvice={vi.fn()} keptLookup={{query,result:found}}/>);
  expect(await screen.findByText('临时查询已结束，留在总结里的结果仍可查看。')).toBeVisible();expect(screen.getByRole('link',{name:'合成官方说明 ↗'})).toBeVisible();
  view.rerender(<ToolLookup {...props} query="新问题" onUseAdvice={vi.fn()} keptLookup={{query,result:found}}/>);
  expect(screen.queryByRole('article',{name:"Public tool search results"})).toBeNull();
  view.rerender(<ToolLookup {...props} binding="different-report" onUseAdvice={vi.fn()}/>);expect(screen.queryByRole('article',{name:"Public tool search results"})).toBeNull();
});
