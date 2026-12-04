import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,within} from '@testing-library/react';
import GptDayReport from './GptDayReport';
import {downloadFile} from './data/download-file';

vi.mock('./data/download-file', () => ({downloadFile:vi.fn()}));

const handoff=vi.hoisted(()=>({value:null as unknown}));
vi.mock('./CodexHandoff',()=>({default:({onReady}:{onReady:(value:unknown,id:string)=>boolean})=>
  <button type="button" onClick={()=>onReady(handoff.value,'synthetic-handoff')}>接收合成报告</button>}));
const date='2026-12-01';const id='SELECTED_PRIVATE_ID';
const source={id,at:date+'T10:00:00Z',kind:'manual',source:'PRIVATE_SOURCE',text:'PRIVATE_FILE_TITLE：同批文件的名称不统一。'};
const core={facts:[{text:'仍需整理文件名称。',ids:[id]}],advice:null,limits:null};
function incoming(report:unknown) {return {date,timezone:'UTC',count:1,report,cited:[source]};}
function store(report:unknown) {
  localStorage.setItem('focusdesk.gpt-review.v1.'+date,JSON.stringify({...incoming(report),created:date+'T12:00:00Z'}));
}
const props={date,editing:false,onBusy:vi.fn(),onGenerated:vi.fn()};
function expandTrial() {
  const toggle=screen.queryByText("Preview instructions");
  if(toggle && !toggle.closest('details')?.open)fireEvent.click(toggle);
}
function expandControls() {
  const toggle=screen.queryByText("Change operation or system");
  if(toggle && !toggle.closest('details')?.open)fireEvent.click(toggle);
}
beforeEach(()=>{localStorage.clear();sessionStorage.clear();vi.stubGlobal('navigator',{platform:'Win32',userAgent:'Windows',maxTouchPoints:0});});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

it('shows no tool card for a saved legacy report, and reads it without fetching',()=>{
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);store(core);
  render(<GptDayReport {...props}/>);
  expect(screen.getByText('仍需整理文件名称。')).toBeVisible();
  expect(screen.queryByRole('region',{name:"Suggested tools"})).toBeNull();expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:"Download summary and sources"}));
  expect(downloadFile).toHaveBeenCalledWith(expect.any(Blob),'FocusDesk-GPT-2026-12-01.html');
});

it('can download a fresh report even when browser storage is full',()=>{
  handoff.value=incoming(core);
  render(<GptDayReport {...props}/>);
  fireEvent.click(screen.getByText('接收合成报告'));
  vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw new Error('quota'); });
  fireEvent.click(screen.getByText("Save summary and sources"));
  expect(screen.getByRole('alert')).toHaveTextContent('无法保存总结');
  vi.mocked(downloadFile).mockClear();
  fireEvent.click(screen.getByRole('button',{name:"Download summary and sources"}));
  expect(downloadFile).toHaveBeenCalledTimes(1);
  expect(vi.mocked(downloadFile).mock.calls[0][0].type).toContain('text/html');
});

it('validates fresh tool needs with the shared parser and retains them when a report is saved and reopened',()=>{
  const generated=vi.fn();const adopt=vi.fn();const open=vi.spyOn(window,'open').mockImplementation(()=>null);
  handoff.value={...incoming({...core,toolNeed:{category:'batch-file-names',operation:'add-prefix',text:'这批文件可统一加前缀。',ids:[id]}}),available:17};
  const view=render(<GptDayReport {...props} onGenerated={generated} onUseAdvice={adopt}/>);
  fireEvent.click(screen.getByText('接收合成报告'));
  expect(generated).toHaveBeenCalledOnce();expect(screen.getByText('PowerToys PowerRename')).toBeVisible();
  expect(within(screen.getByRole('region',{name:"Suggested tools"})).getByText('这批文件可统一加前缀。')).toBeVisible();
  fireEvent.click(screen.getByText("Save summary and sources"));
  const saved=JSON.parse(localStorage.getItem('focusdesk.gpt-review.v1.'+date)!);
  expect(saved.report.toolNeed.ids).toEqual([id]);expect(saved.available).toBe(17);
  expandTrial();fireEvent.click(screen.getByRole('button',{name:"Add steps to plan"}));
  expect(adopt.mock.lastCall?.[0]).toBe(date);
  expect(adopt.mock.lastCall?.[1]).toContain('PowerToys PowerRename');
  view.unmount();render(<GptDayReport {...props} onUseAdvice={adopt}/>);
  expect(screen.getByText(/当天可选 17 条，复盘使用 1 条/)).toBeVisible();
  expect(screen.getByText('PowerToys PowerRename')).toBeVisible();
  expandTrial();fireEvent.click(screen.getByRole('button',{name:"Add steps to plan"}));
  expect(adopt).toHaveBeenCalledTimes(2);expect(screen.getByText(/Saved in this browser/)).toBeVisible();
  expect(open).not.toHaveBeenCalled();
});

it.each([
  {category:'unknown-category',text:'无效类别',ids:[id]},
  {category:'batch-file-names',text:'未选择来源',ids:['UNSELECTED_PRIVATE_ID']},
  {category:'batch-file-names',text:'没有引用',ids:[]},
  {category:'batch-file-names',text:'模型网址不能作为功能页',ids:[id],url:'https://evil.invalid/PRIVATE_URL'},
  {category:'batch-file-names',text:'请打开 https://evil.invalid/PRIVATE_URL',ids:[id]},
])('preserves the main report but drops malformed saved tool fields: %j',toolNeed=>{
  store({...core,toolNeed});render(<GptDayReport {...props}/>);
  expect(screen.getByText('仍需整理文件名称。')).toBeVisible();
  expect(screen.queryByRole('region',{name:"Suggested tools"})).toBeNull();
  expect([...document.querySelectorAll('a')].some(link=>link.href.includes('evil.invalid'))).toBe(false);
});

it('drops a malformed fresh optional field while accepting the report, but never shows a tool-only or invalid main report',()=>{
  const generated=vi.fn();handoff.value=incoming({...core,toolNeed:{category:'other',text:'坏引用',ids:['not-selected']}});
  const view=render(<GptDayReport {...props} onGenerated={generated}/>);fireEvent.click(screen.getByText('接收合成报告'));
  expect(generated).toHaveBeenCalledOnce();expect(screen.getByText('仍需整理文件名称。')).toBeVisible();
  expect(screen.queryByRole('region',{name:"Suggested tools"})).toBeNull();view.unmount();
  generated.mockClear();handoff.value=incoming({facts:[],advice:null,limits:null,toolNeed:{category:'other',text:'仅工具需求',ids:[id]}});
  render(<GptDayReport {...props} onGenerated={generated}/>);fireEvent.click(screen.getByText('接收合成报告'));
  expect(generated).not.toHaveBeenCalled();expect(screen.queryByRole('article',{name:"GPT day summary"})).toBeNull();
});


it('reopens older batch tool reports without silently assigning a prefix operation',()=>{
  store({...core,toolNeed:{category:'batch-file-names',text:'文件名需要整理，原操作未记录。',ids:[id]}});
  render(<GptDayReport {...props}/>);
  expandControls();expect(screen.getByLabelText("Rename files")).toHaveValue('');
  expect(screen.getByText('仍需整理文件名称。')).toBeVisible();expect(screen.queryByText('PowerToys PowerRename')).toBeNull();
});

it('persists the evidenced operation and local check and preselects them when reopened',()=>{
  const check='PRIVATE_CHECK：核对卷号14，不能漏掉卷号。';
  handoff.value=incoming({...core,toolNeed:{category:'batch-file-names',operation:'pad-existing-number',check,text:'需保留现有编号并补零。',ids:[id]}});
  const view=render(<GptDayReport {...props}/>);fireEvent.click(screen.getByText('接收合成报告'));
  expandControls();expect(screen.getByLabelText("Rename files")).toHaveValue('pad-existing-number');
  fireEvent.click(screen.getByText("Save summary and sources"));view.unmount();render(<GptDayReport {...props}/>);
  expandControls();expect(screen.getByLabelText("Rename files")).toHaveValue('pad-existing-number');
  fireEvent.click(screen.getByText("What else needs checking?"));expect(screen.getByText(check)).toBeVisible();
});

it('asks before replacing another saved report with a newly retrieved tool and keeps the full returned evidence',async()=>{
  const key='focusdesk.gpt-review.v1.'+date;
  store(core);
  const older=localStorage.getItem(key);
  const need={category:'other',text:'反复手动核对两版图面。',ids:[id],searchFacets:['scanned-pdf','compare-visual']};
  handoff.value=incoming({...core,toolNeed:need});
  const result={status:'uncertain',summary:'先确认是否能取得两份原版。',sources:[]};
  vi.stubGlobal('fetch',vi.fn(async(_url:unknown,init?:RequestInit)=>Response.json(init?.method==='POST'?
    {id:'isolated-id',url:'codex://new?prompt=public'}:{state:'ready',result})));
  render(<GptDayReport {...props}/>);
  fireEvent.click(screen.getByText('接收合成报告'));
  fireEvent.click(screen.getByRole('button',{name:"Look up with Codex"}));
  fireEvent.click(await screen.findByRole('button',{name:"Save results in summary"}));
  expect(localStorage.getItem(key)).toBe(older);
  expect(screen.getByRole('alert')).toHaveTextContent('这天已经保存了另一份');
  fireEvent.click(screen.getByRole('button',{name:"Replace saved summary"}));
  const kept=JSON.parse(localStorage.getItem(key)!);
  expect(kept.lookup.result).toEqual(result);expect(kept.lookup.query).toContain('扫描 PDF');
  expect(kept.report.toolNeed.ids).toEqual([id]);expect(kept.cited[0].text).toBe(source.text);
});
