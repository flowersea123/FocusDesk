import {afterEach, expect, it, vi} from 'vitest';
import {fireEvent, render, screen, within} from '@testing-library/react';
import ReviewToolSuggestion, {reviewToolPlatform} from './ReviewToolSuggestion';
import {recommendedTool, publicToolTerms} from '../../contracts/review-tools';
import type {CodexReport} from '../../contracts/codex-report';
import type {PacketRow} from './data/review-packet';

const row:PacketRow = {id:'PRIVATE_SELECTED_ID',at:'2026-12-01T10:00:00Z',kind:'manual',source:'PRIVATE_SOURCE',text:'PRIVATE_FILE_TITLE 与 PRIVATE_RECORD_TEXT'};
const need:NonNullable<CodexReport['toolNeed']> = {category:'batch-file-names',operation:'add-prefix',text:'PRIVATE_REASON：同一批文件需要保留原名再加前缀。',ids:[row.id]};
function platform(value:string,agent='Desktop browser',touch=0) {
  vi.stubGlobal('navigator',{platform:value,userAgent:agent,maxTouchPoints:touch});
}
function openBackup() {
  const toggle=screen.queryByText("Other methods");
  if(toggle && !toggle.closest('details')?.open)fireEvent.click(toggle);
}
function expandTrial() {
  const toggle=screen.queryByText("Preview instructions");
  if(toggle && !toggle.closest('details')?.open)fireEvent.click(toggle);
}
function expandControls() {
  const toggle=screen.queryByText("Change operation or system");
  if(toggle && !toggle.closest('details')?.open)fireEvent.click(toggle);
}
afterEach(()=>{sessionStorage.clear();vi.unstubAllGlobals();vi.restoreAllMocks();});

it.each([
  [{platform:'MacIntel',userAgent:'Macintosh',maxTouchPoints:0},'mac'],
  [{platform:'Win32',userAgent:'Windows NT'},'windows'],
  [{platform:'Linux x86_64',userAgent:'X11 Linux'},'linux'],
  [{platform:'MacIntel',userAgent:'Macintosh',maxTouchPoints:5},'unknown'],
  [{platform:'MacIntel',userAgent:'iPhone Mobile'},'unknown'],
  [{platform:'Linux',userAgent:'Android',userAgentData:{platform:'Linux',mobile:true}},'unknown'],
  [{platform:'Unknown',userAgent:'Desktop browser'},'unknown'],
  [{platform:'Unknown',userAgentData:{platform:'Windows',mobile:false}},'windows'],
] as const)('detects only a desktop platform from %j', (hints,expected)=>{
  expect(reviewToolPlatform(hints)).toBe(expected);
});

it('shows the desktop-specific official tool and an evidence-backed two-step trial without external activity',()=>{
  platform('Win32');const open=vi.spyOn(window,'open').mockImplementation(()=>null);const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  render(<ReviewToolSuggestion need={need} date="2026-12-01" sources={[row]} timezone="UTC"/>);
  const card=screen.getByRole('region',{name:"Suggested tools"});
  expect(within(card).getByText('PowerToys PowerRename')).toBeVisible();
  expect(within(card).getByText(need.text)).toBeVisible();
  const tool=recommendedTool('batch-file-names','windows','add-prefix')!;
  fireEvent.click(within(card).getByText("Requirements"));
  expect(within(card).getByText(tool.setup)).toBeVisible();
  expandTrial();
  expect(within(card).getByRole('list',{name:"Tool trial steps"}).children).toHaveLength(2);
  expect(within(card).getByText(/官方资料 · 2026-12-01 核对/)).toBeVisible();
  const official=within(card).getByRole('link',{name:"Official feature guide ↗"});
  expect(official).toHaveAttribute('href',tool.url);expect(official).toHaveAttribute('referrerpolicy','no-referrer');
  expect(official).toHaveAttribute('rel','noopener noreferrer');
  expect(within(card).getByText(row.text)).not.toBeVisible();
  fireEvent.click(within(card).getByText('查看这条工具需求的 1 条依据'));
  expect(within(card).getByText(row.text)).toBeVisible();
  expect(open).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
});

it('keeps iPad and unknown computers unassigned until the user explicitly chooses the target computer',()=>{
  platform('MacIntel','Macintosh',5);
  render(<ReviewToolSuggestion need={need} date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(screen.getByLabelText("Operating system")).toHaveValue('unknown');
  expect(screen.queryByText('访达的批量重新命名')).toBeNull();
  expect(screen.queryByRole('link',{name:"Official feature guide ↗"})).toBeNull();
  fireEvent.change(screen.getByLabelText("Operating system"),{target:{value:'linux'}});
  expect(screen.getByText('Thunar 批量重命名')).toBeVisible();
  expect(screen.queryByText('访达的批量重新命名')).toBeNull();
});

it('uses a universal category without assigning a desktop platform',()=>{
  platform('MacIntel','iPhone Mobile');
  render(<ReviewToolSuggestion need={{...need,category:'collect-citations'}} date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(screen.getByText('Zotero 和浏览器 Connector')).toBeVisible();
  expect(screen.queryByLabelText("Operating system")).toBeNull();
});

it('searches only the visible edited field after an explicit submit, with no private material or referrer',()=>{
  platform('MacIntel');const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  render(<ReviewToolSuggestion need={need} date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Find another tool"));openBackup();
  const input=screen.getByLabelText("Search terms");
  expect(input).toHaveValue(publicToolTerms('batch-file-names','add-prefix'));
  expect(open).not.toHaveBeenCalled();
  const initialCodex=screen.getByRole('link',{name:"Open new Codex chat ↗"});
  expect(initialCodex).toHaveAttribute('referrerpolicy','no-referrer');
  expect(initialCodex).toHaveAttribute('rel','noopener noreferrer');
  expect(decodeURIComponent(initialCodex.getAttribute('href')!)).not.toContain('PRIVATE');
  fireEvent.change(input,{target:{value:'对照批次 批量命名'}});
  fireEvent.click(screen.getByRole('button',{name:"Search Bing"}));
  expect(open).toHaveBeenCalledTimes(1);
  const [href,target,features]=open.mock.calls[0];const url=new URL(String(href));
  expect(url.origin+url.pathname).toBe('https://www.bing.com/search');expect([...url.searchParams]).toEqual([['q','对照批次 批量命名']]);
  expect(target).toBe('_blank');expect(features).toBe('noopener,noreferrer');
  expect(String(href)).not.toContain('PRIVATE');
  const codexUrl=new URL(screen.getByRole('link',{name:"Open new Codex chat ↗"}).getAttribute('href')!);
  expect(codexUrl.protocol).toBe('codex:');expect(codexUrl.hostname).toBe('new');
  expect([...codexUrl.searchParams.keys()]).toEqual(['prompt']);
  expect(codexUrl.searchParams.get('prompt')).toContain('对照批次 批量命名');
  expect(decodeURIComponent(codexUrl.href)).not.toContain('PRIVATE');
  expect(screen.getByText(/需确认发送，结果在那里看/)).toBeVisible();
});

it('provides an empty editable search when no candidate is verified and never borrows the model explanation',()=>{
  const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  render(<ReviewToolSuggestion need={{...need,category:'other'}} date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(screen.getByText(/内置目录里还没有这项操作的指南/)).toBeVisible();
  const input=screen.getByLabelText("Search terms");expect(input).toHaveValue('');
  openBackup();expect(screen.getByRole('button',{name:"Search Bing"})).toBeDisabled();
  expect(screen.queryByRole('link')).toBeNull();expect(open).not.toHaveBeenCalled();
  expect(screen.getByText("Open new Codex chat ↗")).toHaveAttribute('aria-disabled','true');
  fireEvent.change(input,{target:{value:'公开通用词'}});fireEvent.click(screen.getByRole('button',{name:"Search Bing"}));
  expect(new URL(String(open.mock.calls[0][0])).searchParams.get('q')).toBe('公开通用词');
});


it('adds only the verified name and fixed two-step trial to the existing dated plan callback',()=>{
  platform('Win32');const adopt=vi.fn();const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  render(<ReviewToolSuggestion need={need} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  expect(adopt).not.toHaveBeenCalled();expandTrial();fireEvent.click(screen.getByRole('button',{name:"Add steps to plan"}));
  const tool=recommendedTool('batch-file-names','windows','add-prefix')!;
  expect(adopt).toHaveBeenCalledExactlyOnceWith('2026-12-01',tool.name+'：\n'+tool.trial.join('\n'));
  expect(JSON.stringify(adopt.mock.calls)).not.toContain('PRIVATE');expect(open).not.toHaveBeenCalled();
});

it('does not invent a trial plan for an unknown category or unassigned platform',()=>{
  platform('Unknown');const adopt=vi.fn();
  const view=render(<ReviewToolSuggestion need={need} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  expect(screen.queryByRole('button',{name:"Add steps to plan"})).toBeNull();
  view.rerender(<ReviewToolSuggestion need={{...need,category:'other'}} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  expect(screen.queryByRole('button',{name:"Add steps to plan"})).toBeNull();expect(adopt).not.toHaveBeenCalled();
});


it('does not assume a prefix for an older batch report without an explicit operation',()=>{
  platform('Win32');const adopt=vi.fn();
  render(<ReviewToolSuggestion need={{...need,operation:undefined}} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  expandControls();expect(screen.getByLabelText("Rename files")).toHaveValue('');
  expect(screen.queryByText('PowerToys PowerRename')).toBeNull();expect(screen.queryByRole('link',{name:"Official feature guide ↗"})).toBeNull();
  expect(screen.queryByRole('button',{name:"Add steps to plan"})).toBeNull();
  expect(screen.getByLabelText("Search terms")).toHaveValue(publicToolTerms('batch-file-names'));
  expect(screen.getByText('先确认文件名要怎样改，暂不推荐具体工具。')).toBeVisible();
  fireEvent.click(screen.getByText('查看这条工具需求的 1 条依据'));expect(screen.getByText(row.text)).toBeVisible();
  expandControls();fireEvent.change(screen.getByLabelText("Rename files"),{target:{value:'pad-existing-number'}});
  expect(screen.getByText('Advanced Renamer 的编号补零')).toBeVisible();
  expect(screen.queryByText('PowerToys PowerRename')).toBeNull();expect(adopt).not.toHaveBeenCalled();
});

it('preselects the evidenced padding operation and uses preservation instructions rather than adding a common prefix',()=>{
  platform('Win32');const check='PRIVATE_CHECK：按清单核对原编号7仍为7，只补成目标位数，不能按排列重编。';const adopt=vi.fn();
  render(<ReviewToolSuggestion need={{...need,operation:'pad-existing-number',check}} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  expandControls();expect(screen.getByLabelText("Rename files")).toHaveValue('pad-existing-number');
  expect(screen.getByText('Advanced Renamer 的编号补零')).toBeVisible();expect(screen.getByText(/Relative，差值设为 0/)).toBeVisible();
  const tool=recommendedTool('batch-file-names','windows','pad-existing-number')!;
  expandTrial();expect(screen.getByText(tool.trial[1])).toBeVisible();expect(screen.queryByText(/给副本加同一个批次前缀/)).toBeNull();
  fireEvent.click(screen.getByText("What else needs checking?"));expect(screen.getByText(check)).toBeVisible();
  expandTrial();fireEvent.click(screen.getByRole('button',{name:"Add steps to plan"}));
  expect(adopt.mock.lastCall?.[1]).toBe(tool.name+'：\n'+tool.trial.join('\n')+'\n这次还要核对：'+check);
});

it('uses the actual failed citation field as a local check, never as public search terms',()=>{
  platform('Win32');const open=vi.spyOn(window,'open').mockImplementation(()=>null);const adopt=vi.fn();
  const check='PRIVATE_VOLUME：对照原文卷号14，不只核对题名作者年份。';
  render(<ReviewToolSuggestion need={{...need,category:'collect-citations',operation:undefined,check}} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  fireEvent.click(screen.getByText("What else needs checking?"));expect(screen.getByText(check)).toBeVisible();
  expandTrial();fireEvent.click(screen.getByRole('button',{name:"Add steps to plan"}));expect(adopt.mock.lastCall?.[1]).toContain(check);
  fireEvent.click(screen.getByText("Find another tool"));openBackup();
  expect(screen.getByLabelText("Search terms")).toHaveValue(publicToolTerms('collect-citations'));
  openBackup();expect(decodeURIComponent(screen.getByRole('link',{name:"Open new Codex chat ↗"}).getAttribute('href')!)).not.toContain('PRIVATE');
  fireEvent.click(screen.getByRole('button',{name:"Search Bing"}));expect(decodeURIComponent(String(open.mock.calls[0][0]))).not.toContain('PRIVATE');
});

it('resets privately edited search text when an operation or category changes and marks old checks for reconfirmation',()=>{
  platform('Win32');const adopt=vi.fn();
  const view=render(<ReviewToolSuggestion need={{...need,check:'PRIVATE_CHECK'}} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  fireEvent.click(screen.getByText("Find another tool"));openBackup();
  fireEvent.change(screen.getByLabelText("Search terms"),{target:{value:'PRIVATE_EDITED_QUERY'}});
  expandControls();fireEvent.change(screen.getByLabelText("Rename files"),{target:{value:'pad-existing-number'}});
  expect(screen.getByLabelText("Search terms")).toHaveValue(publicToolTerms('batch-file-names','pad-existing-number'));
  openBackup();expect(decodeURIComponent(screen.getByRole('link',{name:"Open new Codex chat ↗"}).getAttribute('href')!)).not.toContain('PRIVATE');
  fireEvent.click(screen.getByText("Original checks"));
  expandTrial();fireEvent.click(screen.getByRole('button',{name:"Add steps to plan"}));
  expect(adopt.mock.lastCall?.[1]).toContain('原记录的核对点（操作已改，请先确认是否适用）：PRIVATE_CHECK');
  fireEvent.change(screen.getByLabelText("Search terms"),{target:{value:'PRIVATE_SECOND_QUERY'}});
  view.rerender(<ReviewToolSuggestion need={{...need,category:'other',operation:undefined}} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={adopt}/>);
  expect(screen.getByLabelText("Search terms")).toHaveValue('');expect(screen.queryByRole('link')).toBeNull();
});


it('keeps known controls and trial collapsed until requested and blocks both searches over 100 visible characters',()=>{
  platform('Win32');const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  render(<ReviewToolSuggestion need={need} date="2026-12-01" sources={[row]} timezone="UTC" onUseAdvice={vi.fn()}/>);
  expect(screen.getByLabelText("Rename files")).not.toBeVisible();
  expect(screen.getByText(recommendedTool('batch-file-names','windows','add-prefix')!.trial[0])).not.toBeVisible();
  expandControls();expect(screen.getByLabelText("Rename files")).toBeVisible();
  expandTrial();expect(screen.getByRole('button',{name:"Add steps to plan"})).toBeVisible();
  fireEvent.click(screen.getByText("Find another tool"));openBackup();
  const query=screen.getByLabelText("Search terms");expect(query).toHaveAttribute('maxlength','100');
  fireEvent.change(query,{target:{value:'词'.repeat(101)}});
  expect(query).toHaveValue('词'.repeat(101));expect(screen.getByRole('alert')).toHaveTextContent('请先精简');
  openBackup();expect(screen.getByRole('button',{name:"Search Bing"})).toBeDisabled();
  expect(screen.queryByRole('link',{name:"Open new Codex chat ↗"})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Search Bing"}));expect(open).not.toHaveBeenCalled();
  fireEvent.change(query,{target:{value:'公开词'}});expect(screen.getByRole('button',{name:"Search Bing"})).toBeEnabled();
  expect(screen.getByRole('link',{name:"Open new Codex chat ↗"})).toBeVisible();
});

it('prepares only confirmed visible public words from an edited local draft, never the original suggestion or private fields',async()=>{
  const raw='PRIVATE_AUDIO_TITLE 批量导出音频并保留自定义名称';const visible='批量导出音频并保留名称';
  const fetcher=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json({error:'合成准备停止'},{status:503}));vi.stubGlobal('fetch',fetcher);
  const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  render(<ReviewToolSuggestion need={{...need,category:'other',operation:undefined,lookupDraft:raw,check:'PRIVATE_CHECK'}} reportKey="created-one" date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(screen.getByLabelText("Search terms")).toHaveValue('');openBackup();
  expect(screen.queryByRole('link')).toBeNull();expect(screen.getByRole('button',{name:"Look up with Codex"})).toBeDisabled();
  fireEvent.click(screen.getByText("Preview suggested query"));expect(screen.getByText('请先删掉不想公开的文字。')).toBeVisible();
  fireEvent.change(screen.getByLabelText("Question to confirm"),{target:{value:visible}});
  expect(fetcher).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Use as public search query"}));expect(screen.getByLabelText("Search terms")).toHaveValue(visible);
  expect(fetcher).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
  for(const anchor of screen.getAllByRole('link'))expect(decodeURIComponent(anchor.getAttribute('href')!)).not.toContain('PRIVATE');
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));await screen.findByText('合成准备停止');
  const options=fetcher.mock.calls[0][1] as RequestInit;expect(JSON.parse(String(options.body))).toEqual({consent:true,query:visible});
  expect(String(options.body)).not.toContain('PRIVATE');
});

it('cancels a local question preview without changing public words or creating any lookup',()=>{
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  render(<ReviewToolSuggestion need={{...need,category:'other',operation:undefined,lookupDraft:'PRIVATE_LOCAL_DRAFT'}} reportKey="created-one" date="2026-12-01" sources={[row]} timezone="UTC"/>);
  fireEvent.change(screen.getByLabelText("Search terms"),{target:{value:'原先手写的公开词'}});
  fireEvent.click(screen.getByText("Preview suggested query"));fireEvent.change(screen.getByLabelText("Question to confirm"),{target:{value:'PRIVATE_CHANGED_DRAFT'}});
  fireEvent.click(screen.getByRole('button',{name:"Skip suggestion"}));expect(screen.getByLabelText("Search terms")).toHaveValue('原先手写的公开词');
  expect(fetcher).not.toHaveBeenCalled();expect(open).not.toHaveBeenCalled();
  openBackup();expect(decodeURIComponent(screen.getByRole('link',{name:"Open new Codex chat ↗"}).getAttribute('href')!)).not.toContain('PRIVATE');
});

it('uses fixed facets before free local drafts and does not reuse a prior report ticket for the same public question',async()=>{
  const value={...need,category:'other' as const,operation:undefined,searchFacets:['audio','transcribe'] as ('audio'|'transcribe')[],lookupDraft:'PRIVATE_DRAFT'};
  const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?Response.json({id:'facet-ticket',url:'codex://new?prompt=public'}):Response.json({state:'ready',result:{status:'uncertain',summary:'未核实到适用方案。',sources:[]}}));vi.stubGlobal('fetch',fetcher);
  const view=render(<ReviewToolSuggestion need={value} reportKey="one" date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(screen.queryByText("Preview suggested query")).toBeNull();expect(screen.getByLabelText("Search terms")).toHaveValue(publicToolTerms('other',undefined,value.searchFacets));
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));expect(await screen.findByText('未核实到适用方案。')).toBeVisible();
  const calls=fetcher.mock.calls.length;view.rerender(<ReviewToolSuggestion need={value} reportKey="two" date="2026-12-01" sources={[row]} timezone="UTC"/>);
  expect(screen.queryByText('未核实到适用方案。')).toBeNull();expect(fetcher).toHaveBeenCalledTimes(calls);
});

it('restores saved query only for the report operation and clears edited words on a date switch',()=>{
  platform('Win32');
  const saved={query:'上次明确保存的查询词',result:{status:'uncertain' as const,summary:'保存的旧操作说明。',sources:[]}};
  const view=render(<ReviewToolSuggestion need={need} reportKey="one" date="2026-12-01" sources={[row]} timezone="UTC" keptLookup={saved}/>);
  fireEvent.click(screen.getByText("Find another tool"));
  expect(screen.getByLabelText("Search terms")).toHaveValue(saved.query);
  expect(screen.getByText(saved.result.summary)).toBeVisible();
  expandControls();fireEvent.change(screen.getByLabelText("Rename files"),{target:{value:'pad-existing-number'}});
  expect(screen.getByLabelText("Search terms")).toHaveValue(publicToolTerms('batch-file-names','pad-existing-number'));
  expect(screen.queryByText(saved.result.summary)).toBeNull();
  fireEvent.change(screen.getByLabelText("Search terms"),{target:{value:'PRIVATE_LOCAL_EDIT'}});
  view.rerender(<ReviewToolSuggestion need={need} reportKey="one" date="2026-12-02" sources={[row]} timezone="UTC"/>);
  fireEvent.click(screen.getByText("Find another tool"));
  expect(screen.getByLabelText("Search terms")).toHaveValue(publicToolTerms('batch-file-names','add-prefix'));
});
