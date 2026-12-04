import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import ReviewExport from './ReviewExport';
import { makePacket, selectPacket } from './data/review-packet';
import type { FocusReview } from '../../contracts/focus-review';

const date = '2026-11-15';
const at = date + 'T09:00:00Z';
const data: FocusReview = { date, today: date, timezone: 'UTC', trackingSince: at, partial: true, totalSeconds: 0,
  sessions: [], summary: '未授权的综合推断', suggestion: null, experiment: null, previousExperimentDate: null,
  observations: Array.from({length: 21}, (_, i) => ({
    id: 'device-secret-' + i, at, taskId: 'private-task-id', summary: '双语校样第 ' + i + ' 次', source: 'manual',
  })), aiSessions: [{ appName: 'Codex', runId: 'private-run', taskId: 'private-task-id', state: 'finished',
    title: '编辑', userExcerpt: '私人内容', assistantExcerpt: '已导出校样', from: at, to: at }],
};

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('keeps personal feedback out of bulk activity selection and shows its date and plan before including it', async () => {
  const feedback = {planDate:'2026-11-14', reviewedOn:date, plan:'抽查前两条索引', outcome:'末条错位仍然漏过'};
  const day = {...data, observations:[data.observations[0]], aiSessions:[], experimentFeedbacks:[feedback]};
  const fetcher = vi.fn(async (_url:string, init?:RequestInit) => init?.method === 'POST'
    ? Response.json({error:'已检查选材'}, {status:503}) : Response.json(day));
  vi.stubGlobal('fetch', fetcher);
  render(<ReviewExport date={date}/>);
  fireEvent.click(screen.getByRole('button',{name:"Select review materials"}));
  fireEvent.click(await screen.findByRole('button',{name:'选取全部活动 1 条'}));
  expect(screen.getByText('已选 1 / 3 条')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:/选择我的实验计划与反馈/}));
  const outcome = screen.getByRole('checkbox',{name:/末条错位仍然漏过/});
  expect(outcome).not.toBeChecked();
  expect(outcome.closest('label')?.textContent).toContain('抽查前两条索引');
  expect(outcome.closest('label')?.textContent).toContain(date+'（未记时刻）');
  fireEvent.click(outcome);
  fireEvent.click(screen.getByRole('button',{name:'为所选 2 条准备 Codex 对话'}));
  await screen.findByText('已检查选材');
  const post = fetcher.mock.calls.find(([,init])=>init?.method==='POST')!;
  expect(JSON.parse(String(post[1]?.body)).packet.days[0].records.map((row:{id:string})=>row.id).sort()).toEqual([
    '/experiments/2026-11-14/outcome','/observations/0']);
});

it('opens the linked feedback on its actual page without selecting or submitting it', async () => {
  const entries = Array.from({length:12}, (_, i) => ({planDate:'2026-11-'+String(12-i).padStart(2,'0'),
    reviewedOn:date, plan:'计划 '+i, outcome:'反馈编号 '+i}));
  const fetcher = vi.fn(async (_url:string, _init?:RequestInit) => Response.json({...data, experimentFeedbacks:entries}));
  vi.stubGlobal('fetch',fetcher);
  render(<ReviewExport date={date} feedbackPlanDate={entries[11].planDate}/>);
  const target=await screen.findByRole('checkbox',{name:/反馈编号 11/});
  await waitFor(()=>expect(target).toHaveFocus());
  expect(target).not.toBeChecked();
  expect(screen.getByText('已选 0 / 46 条')).toBeVisible();
  expect(fetcher.mock.calls.every(([url, options])=>url.includes('include=experiment-feedback') && !options?.method)).toBe(true);
});

it('retains chronological evidence and shares selected text without unselected excerpts or internal task IDs', () => {
  const packet = makePacket(data, 'test');
  const chosen = selectPacket(packet, new Set(['/observations/0']));
  const serialized = JSON.stringify(chosen);
  expect(chosen.scope).toEqual({available:22, selected:1});
  expect(chosen.days[0].records[0].ref).toBe(packet.days[0].records.at(-1)?.ref);
  for (const value of ['device-secret', 'private-task-id', '私人内容', '未授权的综合推断']) expect(serialized).not.toContain(value);
});

it('keeps a later outcome out of a running or midnight-clipped AI turn', () => {
  const turn = data.aiSessions![0];
  const packet = makePacket({...data, aiSessions:[
    {...turn, to:'2026-11-16T00:00:00Z'}, {...turn, state:'running'},
  ]}, 'test');
  const rows = packet.days[0].records.filter(row => row.kind === 'ai-turn');
  expect(rows[0].text).toContain('最终状态未知');
  expect(rows[0].text).not.toContain('私人内容');
  expect(rows[1].text).toContain('运行中');
  expect(rows.every(row => !row.text.includes('已导出校样'))).toBe(true);
});

it('starts empty, supports bulk selection across pages by source and removes hidden text from the download', async () => {
  const created = vi.fn(() => 'blob:local');
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL:created, revokeObjectURL:vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<ReviewExport date={date}/>);
  fireEvent.click(screen.getByText("Select review materials"));
  expect(await screen.findByRole('button', {name:'为所选 0 条准备 Codex 对话'})).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Record source"), {target:{value:'observations'}});
  fireEvent.click(screen.getByText('选择全部 21 条匹配记录'));
  fireEvent.click(screen.getByText("Next page"));
  const list = screen.getByRole('list');
  fireEvent.click(within(list).getByRole('checkbox'));
  fireEvent.click(screen.getByText("Selected only"));
  expect(within(list).getAllByRole('checkbox')).toHaveLength(20);
  fireEvent.click(screen.getByText("Download materials and plugin"));
  fireEvent.click(screen.getByText('下载所选 20 条'));
  expect(created).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('status')).toHaveTextContent('FocusDesk-Codex-' + date);
  fireEvent.click(screen.getByText("Close selection"));
  fireEvent.click(screen.getByText("Select review materials"));
  expect(await screen.findByRole('button', {name:'为所选 0 条准备 Codex 对话'})).toBeDisabled();
});

it('sends only approved evidence on demand and reopens a saved report with its original citations without sending again', async () => {
  const calls: string[] = [];
  const record = '/observations/0';
  const report = {facts:[{text:'校样有修改记录，发出时间待确认。',ids:[record]}],advice:{text:'下次改时间时把中英文并排核对。',ids:[record]},limits:null};
  const ready = {state:'ready',date,timezone:'UTC',count:1,report,cited:[makePacket(data,'test').days[0].records[0]]};
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes('codex-handoff?id=')) return Response.json(ready);
    if (init.method !== 'POST') return Response.json(data);
    calls.push(init.body as string);
    return Response.json({id:'test-id',url:'codex://new?prompt=read',expiresAt:at}, {status:201});
  }));
  const adopt = vi.fn();
  const view = render(<ReviewExport date={date} onUseAdvice={adopt}/>);
  fireEvent.click(screen.getByText("Select review materials"));
  const list = await screen.findByRole('list');
  fireEvent.click(within(list).getAllByRole('checkbox')[0]);
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:'为所选 1 条准备 Codex 对话'}));
  const result = await screen.findByRole('article',{name:"GPT day summary"});
  expect(within(result).getByText('校样有修改记录，发出时间待确认。')).toBeVisible();
  expect(JSON.parse(calls[0]).packet.days[0].records.map((r:{id:string})=>r.id)).toEqual([record]);
  expect(calls[0]).not.toContain('私人内容');
  fireEvent.click(within(result).getAllByText('查看 1 条依据')[0]);
  expect(within(result).getAllByText('双语校样第 0 次')[0]).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:"Use suggestion in experiment"}));
  expect(adopt).toHaveBeenLastCalledWith(date,report.advice.text);
  fireEvent.click(screen.getByText("Save summary and sources"));
  view.unmount();
  render(<ReviewExport date={date} onUseAdvice={adopt}/>);
  const saved = screen.getByRole('article',{name:"GPT day summary"});
  expect(within(saved).getByText(/Saved in this browser/)).toBeVisible();
  expect(within(saved).getAllByText('双语校样第 0 次')[0]).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:"Use suggestion in experiment"}));
  expect(adopt).toHaveBeenCalledTimes(2);
  expect(adopt).toHaveBeenLastCalledWith(date,report.advice.text);
  expect(calls).toHaveLength(1);
});

it('keeps a failed selection available and rejects citations outside that selection', async () => {
  let attempts = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes('codex-handoff?id=')) return Response.json({state:'ready',date,timezone:'UTC',count:1,
      cited:[],report:{facts:[{text:'伪造结论',ids:['/aiSessions/0']}],advice:null,limits:null}});
    if (init.method !== 'POST') return Response.json(data);
    if (!attempts++) return Response.json({error:'本机组件暂时无法准备记录。'}, {status:503});
    return Response.json({id:'retry-id',url:'codex://new?prompt=read',expiresAt:at}, {status:201});
  }));
  render(<ReviewExport date={date}/>);
  fireEvent.click(screen.getByText("Select review materials"));
  const list = await screen.findByRole('list');
  fireEvent.click(within(list).getAllByRole('checkbox')[0]);
  const send = screen.getByText('为所选 1 条准备 Codex 对话');
  fireEvent.click(send);
  expect(await screen.findByRole('alert')).toHaveTextContent('本机组件暂时无法准备记录');
  fireEvent.click(send);
  expect(await screen.findByText(/暂时没能取回总结/)).toBeVisible();
  expect(screen.queryByText('伪造结论')).not.toBeInTheDocument();
  expect(attempts).toBe(2);
});

it('can retry an offline read, rejects a wrong date and distinguishes an empty day', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(Response.json({...data,date:'2026-11-14'}))
    .mockResolvedValueOnce(Response.json({...data,aiSessions:[],observations:[]})));
  render(<ReviewExport date={date}/>);
  fireEvent.click(screen.getByText("Select review materials"));
  expect(await screen.findByRole('alert')).toHaveTextContent('没有取到');
  fireEvent.click(screen.getByText("Retry loading materials"));
  expect(await screen.findByText(/返回的记录和所选日期不一致/)).toBeVisible();
  fireEvent.click(screen.getByText("Retry loading materials"));
  expect(await screen.findByText('这一天没有可用于复盘的活动记录。')).toBeVisible();
});

function longDay(count:number):FocusReview {
  return {...data, aiSessions:[], sessions:[],
    observations:Array.from({length:13},(_,index)=>({id:'synthetic-'+index,at,summary:'有内容的工作 '+index,source:'manual'})),
    appSessions:Array.from({length:count-13},(_,index)=>({appName:'合成窗口 '+index,from:at,to:date+'T10:00:00Z',seconds:3600})),
  };
}
function blobText(blob:Blob) {
  return new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;reader.readAsText(blob);});
}

it('previews unique turn evidence, allows a single original choice, and keeps the full private backup byte for byte',async()=>{
  const template={...data.aiSessions![0],conversationId:'private-source-conversation',conversationTurnId:'private-source-turn'};
  const model={...data,observations:[],aiSessions:[
    {...template,runId:'a'}, {...template,runId:'b'}, {...template,runId:'c',assistantExcerpt:'只能看见新版本。'},
    {...template,runId:'d',conversationTurnId:'another',assistantExcerpt:'另一轮真实回答。'},
  ]};
  const raw=JSON.stringify(model,null,1)+'\n';
  vi.stubGlobal('fetch',vi.fn().mockImplementation(async()=>new Response(raw)));
  const create=vi.fn((_b:Blob)=>'blob:synthetic');
  vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:create,revokeObjectURL:vi.fn()}));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  render(<ReviewExport date={date}/>);
  fireEvent.click(screen.getByText("Select review materials"));
  const list=await screen.findByRole('list');
  expect(within(list).getAllByRole('checkbox')).toHaveLength(3);
  expect(within(list).getAllByText("Verify source record")).toHaveLength(3);
  expect(within(list).getAllByRole('checkbox')[1].parentElement?.textContent).not.toContain('用户摘录：私人内容');
  fireEvent.click(screen.getByText("View all original records"));
  expect(within(list).getAllByRole('checkbox')).toHaveLength(4);
  fireEvent.click(within(list).getAllByRole('checkbox')[1]);
  fireEvent.click(screen.getByText("Download materials and plugin"));
  fireEvent.click(screen.getByText('下载所选 1 条'));
  const one=await blobText(create.mock.calls[0][0]);
  expect(JSON.parse(one).days[0].records.map((r:{id:string})=>r.id)).toEqual(['/aiSessions/1']);
  expect(one).toContain('已导出校样');expect(one).not.toMatch(/只能看见新版本|另一轮真实回答|private-source|aiLayout/);
  fireEvent.click(screen.getByText('选取当天全部 4 条'));
  fireEvent.click(screen.getByText('下载所选 4 条'));
  const whole=JSON.parse(await blobText(create.mock.calls[1][0]));
  expect(whole.scope.selected).toBe(4); expect(whole.days[0].records).toHaveLength(4);
  expect(JSON.stringify(whole).split('已导出校样')).toHaveLength(2);
  expect(JSON.stringify(whole).split('用户摘录：私人内容')).toHaveLength(3);
  expect(whole.days[0].conversationTurns[0].evidence).toEqual(['/aiSessions/0','/aiSessions/2']);
  fireEvent.click(screen.getByText("Save full day review locally"));
  fireEvent.click(screen.getByText("Download private backup"));
  expect(await blobText(create.mock.calls[2][0])).toBe(raw);
});

it('selects all 737 day rows in one explicit action, keeps all download rows and reuses the measured request body while filtering',async()=>{
  const model=longDay(737);const created=vi.fn((_blob:Blob)=> 'blob:synthetic');
  vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:created,revokeObjectURL:vi.fn()}));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'
    ? Response.json({error:'合成测试到此停止。'},{status:503}) : Response.json(model));
  vi.stubGlobal('fetch',fetcher);
  const stringify=vi.spyOn(JSON,'stringify');
  const encodingCount=()=>stringify.mock.calls.filter(([value])=>value && typeof value==='object' && 'consent' in value && value.consent===true).length;
  render(<ReviewExport date={date}/>);expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Select review materials"));
  const all=await screen.findByRole('button',{name:'选取当天全部 737 条'});
  expect(screen.getByText('已选 0 / 737 条')).toBeVisible();expect(screen.getByRole('button',{name:'选取有内容的 13 条记录'})).toBeVisible();
  fireEvent.click(all);
  expect(screen.getByText('已选 737 / 737 条')).toBeVisible();expect(all).toBeDisabled();
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(0);
  const encoded=encodingCount();
  for(const query of ['合','合成','合成窗口'])fireEvent.change(screen.getByLabelText("Find content"),{target:{value:query}});
  expect(encodingCount()).toBe(encoded);
  expect(screen.queryByRole('button',{name:'选取当天全部 737 条'})).toBeNull();
  expect(screen.queryByRole('button',{name:'选取有内容的 13 条记录'})).toBeNull();
  fireEvent.change(screen.getByLabelText("Find content"),{target:{value:''}});
  fireEvent.click(screen.getByRole('button',{name:'为所选 737 条准备 Codex 对话'}));
  await screen.findByText('合成测试到此停止。');expect(encodingCount()).toBe(encoded);
  const post=fetcher.mock.calls.find(([,init])=>init?.method==='POST')!;
  const sent=JSON.parse(String(post[1]?.body));expect(sent.packet.days[0].records).toHaveLength(737);
  fireEvent.click(screen.getByText("Download materials and plugin"));fireEvent.click(screen.getByRole('button',{name:'下载所选 737 条'}));
  const downloaded=await blobText(created.mock.calls[0][0] as unknown as Blob);
  expect(JSON.parse(downloaded).days[0].records).toHaveLength(737);expect(downloaded).toContain('\n  "version"');
});

it('selects only visible matches in a filtered view, including one-page results, and retains explicit deselection',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json(longDay(737))));render(<ReviewExport date={date}/>);
  fireEvent.click(screen.getByText("Select review materials"));await screen.findByRole('button',{name:'选取当天全部 737 条'});
  fireEvent.change(screen.getByLabelText("Record source"),{target:{value:'observations'}});
  expect(screen.queryByRole('button',{name:'选取当天全部 737 条'})).toBeNull();
  expect(screen.queryByRole('button',{name:'选取有内容的 13 条记录'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'选择全部 13 条匹配记录'}));
  expect(screen.getByText('已选 13 / 737 条')).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox',{name:/Selected only/}));
  expect(screen.queryByRole('button',{name:'选取当天全部 737 条'})).toBeNull();
  fireEvent.click(within(screen.getByRole('list')).getAllByRole('checkbox')[0]);
  expect(screen.getByText('已选 12 / 737 条')).toBeVisible();
  fireEvent.click(screen.getByText("Clear selection"));expect(screen.getByText('已选 0 / 737 条')).toBeVisible();
});

it('keeps all 1001 rows selected and downloadable but blocks direct handoff without sending a request',async()=>{
  const created=vi.fn((_blob:Blob)=> 'blob:synthetic');
  vi.stubGlobal('URL',Object.assign(class extends URL {},{createObjectURL:created,revokeObjectURL:vi.fn()}));
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  const fetcher=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json(longDay(1001)));vi.stubGlobal('fetch',fetcher);
  render(<ReviewExport date={date}/>);fireEvent.click(screen.getByText("Select review materials"));
  fireEvent.click(await screen.findByRole('button',{name:'选取当天全部 1001 条'}));
  expect(screen.getByText('已选 1001 / 1001 条')).toBeVisible();
  expect(screen.getByRole('button',{name:'为所选 1001 条准备 Codex 对话'})).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('已选 1001 条，单次最多 1000 条');
  expect(screen.getByRole('alert')).toHaveTextContent('下载完整所选材料');
  fireEvent.click(screen.getByText("Download materials and plugin"));fireEvent.click(screen.getByRole('button',{name:'下载所选 1001 条'}));
  expect(JSON.parse(await blobText(created.mock.calls[0][0] as unknown as Blob)).days[0].records).toHaveLength(1001);
  expect(fetcher.mock.calls.every(([,init])=>!(init as RequestInit|undefined)?.method || init?.method==='GET')).toBe(true);
});
