import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHash, webcrypto } from 'node:crypto';
import DailySynthesis from './DailySynthesis';
import type { FocusReview } from '../../contracts/focus-review';
import { synthesisEvidence } from '../../contracts/daily-synthesis';
import DailyReview from './DailyReview';

const today = '2026-11-17';
const suggestion = { action: '校对第二页。', evidence: '来自已确认的观察：“完成两页草稿”' };
function result(date = today): FocusReview {
  return { date, today, timezone: 'Asia/Shanghai', trackingSince: '2026-11-16T15:50:00Z', partial: false,
    totalSeconds: 900, sessions: [{ taskId: 'lab', title: 'Finish lab', from: '2026-11-16T16:00:00Z',
      to: '2026-11-16T16:15:00Z', seconds: 900, end: 'expired' }],
    observations: [{ id: 'a', at: '2026-11-16T16:20:00Z', summary: '完成两页草稿' }],
    summary: '当天记录了任务计时和草稿观察。', suggestion, experiment: null, previousExperimentDate: null };
}
afterEach(() => { localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('DailyReview', () => {
  it('shows timer and observation evidence, saves a checkable experiment and restores it on refresh', async () => {
    const model = result();
    const request = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'PUT') {
        expect(url).toBe('/api/v1/focus-review/experiment');
        expect(JSON.parse(init.body as string)).toEqual({ date: today, plan: suggestion.action, outcome: '第二页已完成。', revision: 'none' });
        model.experiment = { date: today, plan: suggestion.action, outcome: '第二页已完成。', revision: 'saved' };
      }
      return Response.json(model);
    });
    vi.stubGlobal('fetch', request);
    model.observations.push({ id:'b', at:'2026-11-16T16:21:00Z', summary:'屏幕显示批注', source:'automatic' });
    render(<DailyReview refreshKey={1}/>);
    expect(await screen.findByRole('heading',{name:'Activity Timeline'})).toBeVisible();
    await screen.findByText(model.summary);
    expect(screen.getByText('00:00–00:15')).toBeInTheDocument();
    expect(screen.getByText('完成两页草稿')).toBeInTheDocument();
    expect(screen.getByText('手动确认')).toBeInTheDocument();
    expect(screen.getByText("Automatic record")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: "Use local review suggestion" }));
    fireEvent.change(screen.getByLabelText(/Review outcome/), { target: { value: '第二页已完成。' } });
    fireEvent.click(screen.getByRole('button', { name: "Save experiment" }));
    await screen.findByText('实验已保存。');
    await waitFor(() => expect(screen.getByLabelText("Next experiment")).toHaveValue(suggestion.action));
  });

  it('preserves unsaved text on conflicting edits and asks which version to use', async () => {
    const model = result();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (init.method === 'PUT') {
        model.experiment = { date: today, plan: '另一窗口的新版本', outcome: '', revision: 'changed' };
        return Response.json({ error: { message: '已变更' } }, { status: 409 });
      }
      return Response.json(model);
    });
    render(<DailyReview/>);
    const plan = await screen.findByLabelText("Next experiment");
    fireEvent.change(plan, { target: { value: '我的草稿' } });
    fireEvent.click(screen.getByRole('button', { name: "Save experiment" }));
    await screen.findByText(/另一窗口的新版本/);
    expect(plan).toHaveValue('我的草稿');
    expect(screen.getByRole('button', { name: "Save experiment" })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: "Load latest" }));
    expect(plan).toHaveValue('另一窗口的新版本');
  });

  it('can revisit an earlier unfinished experiment and differentiates load failure from an empty day', async () => {
    let fail = true;
    vi.stubGlobal('fetch', async (url: string) => {
      if (fail) return Response.json({ error: 'local test failure' }, { status: 503 });
      const model = result(new URL(url,'http://local').searchParams.get('date') ?? today);
      model.previousExperimentDate = model.date === today ? '2026-11-16' : null;
      if (model.date !== today) model.summary = '较早一天的回顾。';
      return Response.json(model);
    });
    render(<DailyReview/>);
    expect(await screen.findByRole('alert')).toHaveTextContent('local test failure');
    expect(screen.queryByRole('button', { name: "Save experiment" })).not.toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: "Retry" }));
    fireEvent.click(await screen.findByRole('button', { name: /复查 2026-11-16/ }));
    await screen.findByText('较早一天的回顾。');
    expect(screen.getByLabelText("Review date")).toHaveValue('2026-11-16');
  });
});

function reviewDay(date: string): FocusReview {
  const review = result(date);
  review.today = date;
  review.observations = [{ id: 'one', at: date + 'T01:00:00Z', summary: '校对方法章节', source: 'automatic' }];
  review.summary = '最近的屏幕观察记下了“校对方法章节”。';
  return review;
}

function digest(review: FocusReview, summary: string) {
  return { summary, suggestion: '复核引用', used: 1, total: review.observations.length, evidence: [review.observations[0]] };
}

it('keeps the dated explicit next action after the daily AI summary arrives and uses it for the plan', async () => {
  const review = reviewDay('2026-11-30');
  review.suggestion = {action:'对照透镜的两幅图',evidence:'2026-11-29 · 光学实验 · 手动确认',checkpointId:'saved-observation'};
  vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/synthesis') ?
    digest(review,'当天打开了实验资料。') : review));
  render(<DailyReview/>);
  expect(await screen.findByText('当天打开了实验资料。')).toBeVisible();
  const resume = screen.getByRole('heading',{name:"Resume previous work"}).closest('aside')!;
  expect(within(resume).getByText('对照透镜的两幅图')).toBeVisible();
  expect(within(resume).getByText(/2026-11-29/)).toBeVisible();
  expect(screen.queryByText('复核引用')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Use local review suggestion"}));
  expect(screen.getByLabelText("Next experiment")).toHaveValue('对照透镜的两幅图');
});

describe('automatic daily synthesis', () => {
  it('shares in-flight generation and finished evidence between views, without a button', async () => {
    const review = reviewDay('2026-11-21');
    let respond!: (response: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>(resolve => { respond = resolve; }));
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('crypto', webcrypto);
    const first = render(<DailySynthesis review={review}/>);
    const second = render(<DailySynthesis review={structuredClone(review)}/>);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button')).toBeNull();
    first.unmount();
    const observationRevision = createHash('sha256').update(JSON.stringify([review.date, review.observations])).digest('hex');
    await act(async () => respond(Response.json({ ...digest(review, '自动整理了方法章节。'), observationRevision })));
    expect(await screen.findByText('自动整理了方法章节。')).toBeVisible();
    second.unmount();
    render(<DailySynthesis review={structuredClone(review)}/>);
    expect(screen.getByText('自动整理了方法章节。')).toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('shows the latest facts immediately and coalesces rapid edits under the same observation ID', async () => {
    vi.useFakeTimers();
    let review = reviewDay('2026-11-22');
    const fetcher = vi.fn(async () => Response.json(digest(review, 'AI 建议' + (review.observations[0].nextStep ?? '写初稿'))));
    vi.stubGlobal('fetch', fetcher);
    const view = render(<DailySynthesis review={review}/>);
    await act(async () => {});
    expect(screen.getByText('AI 建议写初稿')).toBeVisible();
    for (const nextStep of ['核对表格', '完成校对']) {
      review = { ...review, observations: [{ ...review.observations[0], nextStep }] };
      view.rerender(<DailySynthesis review={review}/>);
    }
    expect(screen.queryByText('AI 建议写初稿')).toBeNull();
    expect(screen.getByText(review.summary)).toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByText('AI 建议完成校对')).toBeVisible();
  });

  it('never applies a late summary or suggestion to the newly selected date', async () => {
    const previous = reviewDay('2026-11-23');
    const selected = reviewDay('2026-11-24');
    const waiting = new Map<string, (r: Response) => void>();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => new Promise<Response>(resolve => {
      waiting.set(JSON.parse(String(init.body)).date, resolve);
    }));
    const callback = vi.fn();
    const view = render(<DailySynthesis review={previous} onSuggestion={callback}/>);
    view.rerender(<DailySynthesis review={selected} onSuggestion={callback}/>);
    await act(async () => waiting.get(selected.date)!(Response.json({ ...digest(selected, '当前日期小结'), suggestion: '当前日期计划' })));
    await act(async () => waiting.get(previous.date)!(Response.json({ ...digest(previous, '前一天的小结'), suggestion: '前一天的计划' })));
    expect(screen.getByText('当前日期小结')).toBeVisible();
    expect(screen.queryByText('前一天的小结')).toBeNull();
    expect(callback.mock.calls.filter(([value]) => value).map(([value]) => value.action)).toEqual(['当前日期计划']);
  });

  it('quotes current records while the model is unavailable and retries automatically when active', async () => {
    vi.useFakeTimers();
    const review = reviewDay('2026-11-25');
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => Response.json(digest(review, '模型恢复后的小结')));
    vi.stubGlobal('fetch', fetcher);
    const view = render(<DailySynthesis active={false} review={review}/>);
    expect(fetcher).not.toHaveBeenCalled();
    view.rerender(<DailySynthesis review={{ ...review, observations: [] }}/>);
    expect(fetcher).not.toHaveBeenCalled();
    view.rerender(<DailySynthesis review={review}/>);
    await act(async () => {});
    expect(screen.getByText('暂用当日记录小结，稍后自动重试。')).toBeVisible();
    fireEvent.click(screen.getByText("View daily excerpts"));
    expect(screen.getByText('“校对方法章节”')).toBeVisible();
    expect(screen.getByText('09:00')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByText('模型恢复后的小结')).toBeVisible();
  });

  it('keeps the original cutoff, counts and sources during appends, and displays newly finished inference during recording', async () => {
    vi.useFakeTimers();
    const first = reviewDay('2026-12-01');
    const second = { ...first, observations: [...first.observations,
      { id: 'two', at: first.date + 'T01:10:00Z', summary: '复核表格' }] };
    const third = { ...second, observations: [...second.observations,
      { id: 'three', at: first.date + 'T01:20:00Z', summary: '核对脚注' }] };
    const waiting: ((response: Response) => void)[] = [];
    vi.stubGlobal('fetch', () => new Promise<Response>(resolve => waiting.push(resolve)));
    const callback = vi.fn();
    const view = render(<DailySynthesis review={first} onSuggestion={callback}/>);
    const finish = (review: FocusReview, summary: string) => act(async () => waiting.shift()!(Response.json({
      ...digest(review, summary), used: review.observations.length, evidence: [review.observations.at(-1)],
    })));
    await finish(first, '已整理方法段落。');
    view.rerender(<DailySynthesis review={second} onSuggestion={callback}/>);
    expect(screen.getByText('已整理方法段落。')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('截至 09:00 · 正在自动更新小结');
    expect(screen.getByText(/1 \/ 1 条记录参与生成/)).toBeInTheDocument();
    expect(screen.getByText('“校对方法章节”')).toBeInTheDocument();
    expect(screen.queryByText('“复核表格”')).toBeNull();
    expect(callback.mock.lastCall?.[0].evidence).toContain('截至 09:00');

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    view.rerender(<DailySynthesis review={third} onSuggestion={callback}/>);
    expect(screen.getByText('已整理方法段落。')).toBeVisible();
    await finish(second, '已整理方法和表格。');
    expect(screen.getByText('已整理方法和表格。')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('截至 09:10');
    expect(screen.getByText(/2 \/ 2 条记录参与生成/)).toBeInTheDocument();
    expect(screen.getByText('“复核表格”')).toBeInTheDocument();
    expect(screen.queryByText('“核对脚注”')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await finish(third, '已整理方法、表格和脚注。');
    expect(screen.getByText('已整理方法、表格和脚注。')).toBeVisible();
    expect(screen.getByText(/3 \/ 3 条记录参与生成/)).toBeInTheDocument();
    expect(screen.queryByText(/As of/)).toBeNull();
  });

  it.each([['edit', '2026-12-02'], ['delete', '2026-12-03'], ['other date', '2026-12-04']])(
    'clears the held summary and suggestion immediately after %s', async (change, date) => {
      vi.useFakeTimers();
      const first = reviewDay(date);
      const old = digest(first, '此前可用的小结');
      const callback = vi.fn();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(old))
        .mockImplementation(async () => new Response(null, { status: 503 })));
      const view = render(<DailySynthesis review={first} onSuggestion={callback}/>);
      await act(async () => {});
      const second = { id: 'two', at: date + 'T02:00:00Z', summary: '阅读实验章节' };
      const third = { id: 'three', at: date + 'T03:00:00Z', summary: '核对图例' };
      const appended = { ...first, observations: [...first.observations, second, third] };
      view.rerender(<DailySynthesis review={appended} onSuggestion={callback}/>);
      expect(screen.getByText(old.summary)).toBeVisible();
      const changed = change === 'edit' ? { ...first, observations: [...first.observations, { ...second, nextStep: '重读说明' }, third] } :
        change === 'delete' ? { ...first, observations: [...first.observations, third] } : reviewDay('2026-12-05');
      view.rerender(<DailySynthesis review={changed} onSuggestion={callback}/>);
      expect(screen.queryByText(old.summary)).toBeNull();
      expect(screen.getByText(changed.summary)).toBeVisible();
      expect(screen.queryByText(/As of/)).toBeNull();
      expect(callback.mock.lastCall?.[0]).toBeNull();
      const next = { ...changed, observations: [...changed.observations, { id: 'four', at: changed.date + 'T04:00:00Z', summary: '检查摘要' }] };
      view.rerender(<DailySynthesis review={next} onSuggestion={callback}/>);
      expect(screen.queryByText(old.summary)).toBeNull();
      await act(async () => {});
    },
  );

  it('rejects a digest from a changed server snapshot even when counts and quoted text still match', async () => {
    const review = reviewDay('2026-11-26');
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('fetch', async () => Response.json({
      ...digest(review, '不属于这个证据版本'), observationRevision: '0'.repeat(64),
    }));
    render(<DailySynthesis review={review}/>);
    expect(await screen.findByText('暂用当日记录小结，稍后自动重试。')).toBeVisible();
    expect(screen.queryByText('不属于这个证据版本')).toBeNull();
  });
});

it('restores an unsaved experiment in the same tab and isolates it from another date', async () => {
  vi.stubGlobal('fetch',async (url:string) => Response.json(result(new URL(url,'http://local').searchParams.get('date') ?? today)));
  const first = render(<DailyReview/>);
  fireEvent.change(await screen.findByLabelText("Next experiment"),{target:{value:'复核实验'}});
  fireEvent.change(screen.getByLabelText(/Review outcome/),{target:{value:'已复核第一组'}});
  first.unmount();
  render(<DailyReview/>);
  expect(await screen.findByLabelText("Next experiment")).toHaveValue('复核实验');
  expect(screen.getByLabelText(/Review outcome/)).toHaveValue('已复核第一组');
  fireEvent.change(screen.getByLabelText("Review date"),{target:{value:'2026-11-16'}});
  await waitFor(() => expect(screen.getByLabelText("Next experiment")).toHaveValue(''));
  fireEvent.click(screen.getByRole('button',{name:"Today"}));
  await waitFor(() => expect(screen.getByLabelText("Next experiment")).toHaveValue('复核实验'));
  fireEvent.click(screen.getByRole('button',{name:"Discard draft"}));
  expect(screen.getByLabelText("Next experiment")).toHaveValue('');
});

it('lists unplanned work, counts identified exercises by document and shows the source of each step', async () => {
  const model = reviewDay('2026-12-07');
  model.sessions = [];
  model.observations = [];
  model.workActivities = [{
    title:'数学复习',
    completedItems:[
      {document:'习题册 A',label:'第 1 题'}, {document:'习题册 A',label:'第 1 题'},
      {document:'习题册 B',label:'第 1 题'}, {document:'习题册 A',label:'第 3 题'},
    ],
    events:[
      {at:model.date+'T02:00:00Z',kind:'discussion',text:'讨论极限和导数的区别',source:'ChatGPT 对话',evidence:'为什么导数要用极限定义？'},
      {at:model.date+'T01:00:00Z',kind:'reading',text:'Chapter One.pptx',source:'PowerPoint 窗口',evidence:'Chapter One · 极限'},
    ],
  }, {
    title:'写实验报告',completedItems:[{document:'实验报告',label:'方法部分'}],events:[],
  }];
  render(<DailySynthesis active={false} review={model}/>);
  const math = within(screen.getByRole('article',{name:'数学复习'}));
  expect(math.getByText('屏幕显示已完成 3 道题')).toBeVisible();
  expect(math.getByText('习题册 A').parentElement).toHaveTextContent('第 1 题、第 3 题');
  expect(math.getByText('习题册 B').parentElement).toHaveTextContent('第 1 题');
  expect(screen.getByText('屏幕显示已完成 1 项')).toBeVisible();
  const steps = within(math.getByRole('list',{name:'数学复习的活动顺序'})).getAllByRole('listitem');
  expect(steps[0]).toHaveTextContent('09:00PowerPoint 窗口Chapter One.pptx');
  expect(steps[1]).toHaveTextContent('10:00ChatGPT 对话讨论极限和导数的区别');
  fireEvent.click(within(steps[1]).getByText('讨论极限和导数的区别'));
  expect(within(steps[1]).getByText('为什么导数要用极限定义？')).toBeVisible();
  expect(screen.queryByText(model.summary)).toBeNull();
});

it('generates and cites a chat-only day and drops a stale digest when the conversation changes', async () => {
  const model = reviewDay('2026-12-08');
  model.observations = [];
  model.sessions = [];
  model.workActivities = [{title:'数学复习',completedItems:[],events:[{
    at:model.date+'T02:00:00Z',kind:'discussion',text:'询问函数极限',source:'ChatGPT 对话',evidence:'函数极限如何定义？',
  }]}];
  const rows = synthesisEvidence(model);
  const revision = createHash('sha256').update(JSON.stringify([model.date,rows])).digest('hex');
  vi.stubGlobal('crypto',webcrypto);
  const fetcher = vi.fn(async () => Response.json({
    observationRevision:revision, used:1, total:1, evidence:rows, summary:'对话涉及函数极限。', suggestion:'',
  }));
  vi.stubGlobal('fetch',fetcher);
  const view = render(<DailySynthesis review={model}/>);
  expect(await screen.findByText('对话涉及函数极限。')).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(1);
  const evidence = screen.getByText(/1 \/ 1 条记录参与生成/);
  fireEvent.click(evidence);
  expect(within(evidence.parentElement!).getByText(/ChatGPT 对话/)).toBeVisible();
  const changed = structuredClone(model);
  changed.workActivities![0].events[0].text = '询问导数';
  view.rerender(<DailySynthesis review={changed}/>);
  expect(screen.queryByText('对话涉及函数极限。')).toBeNull();
  expect(screen.getByText('询问导数')).toBeVisible();
});

it('lists visible answers independently and updates the same exercise when a completion mark appears', () => {
  const model = reviewDay('2026-12-09');
  const first = {document:'习题册 A',label:'第 1 题'};
  const another = {document:'习题册 B',label:'第 1 题'};
  model.workActivities = [{title:'数学作业',completedItems:[],answeredItems:[first,another],events:[]}];
  const view = render(<DailySynthesis active={false} review={model}/>);
  const math = within(screen.getByRole('article',{name:'数学作业'}));
  const answers = within(math.getByRole('group',{name:'有作答记录 2 道题'}));
  expect(answers.getByText("No completion recorded")).toBeVisible();
  expect(answers.getAllByText('第 1 题')).toHaveLength(2);
  expect(math.queryByText(/Shown as complete/)).toBeNull();

  const updated = {...model,workActivities:[{title:'数学作业',completedItems:[first],answeredItems:[another],events:[]}]};
  view.rerender(<DailySynthesis active={false} review={updated}/>);
  const complete = within(math.getByRole('group',{name:'屏幕显示已完成 1 道题'}));
  expect(complete.getByText('习题册 A')).toBeVisible();
  expect(complete.queryByText('习题册 B')).toBeNull();
  const remaining = within(math.getByRole('group',{name:'有作答记录 1 道题'}));
  expect(remaining.getByText('习题册 B')).toBeVisible();
  expect(remaining.queryByText('习题册 A')).toBeNull();
});

it('keeps long chat histories compact and expands them in complete chronological order', () => {
  const model = reviewDay('2026-12-10');
  const chats = Array.from({length:100}, (_, i) => ({
    at:new Date(Date.parse(model.date+'T01:00:00Z') + i * 60_000).toISOString(),
    kind:'discussion' as const, text:'提问 '+i, source:'ChatGPT', evidence:'问题原文 '+i,
  }));
  model.workActivities = Array.from({length:8},(_, i) => ({title:'对话 '+i,completedItems:[],events:[chats[i]]}));
  model.workActivities.push({title:'数学复习',completedItems:[],events:[
    ...chats, {at:model.date+'T01:45:30Z',kind:'reading',text:'查看 Chapter One.pptx',source:'屏幕记录',evidence:'Chapter One'},
  ]});
  render(<DailySynthesis active={false} review={model}/>);
  expect(screen.getAllByRole('article')).toHaveLength(6);
  const math = within(screen.getByRole('article',{name:'数学复习'}));
  const order = within(math.getByRole('list'));
  expect(order.getAllByRole('listitem')).toHaveLength(4);
  expect(order.getByText('查看 Chapter One.pptx')).toBeVisible();
  expect(order.getByText('提问 99')).toBeVisible();
  expect(order.queryByText('提问 77')).toBeNull();
  fireEvent.click(math.getByRole('button',{name:'查看全部 101 条时间记录'}));
  expect(order.getAllByRole('listitem')).toHaveLength(101);
  expect(order.getAllByRole('listitem')[46]).toHaveTextContent('Chapter One.pptx');
  fireEvent.click(math.getByRole('button',{name:"Hide timestamps"}));
  expect(order.queryByText('提问 77')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'查看全部 9 项活动'}));
  expect(screen.getAllByRole('article')).toHaveLength(9);
});

it('labels a summary assembled from recorded items and retains its visible counts and evidence', async () => {
  const review = reviewDay('2026-12-11');
  review.workActivities = [{title:'数学作业',completedItems:[{document:'练习册',label:'第 2 题'}],
    events:[{at:review.observations[0].at,kind:'work',text:'查看《练习册》 · 第 2 题已完成',source:'屏幕记录',evidence:review.observations[0].summary}]}];
  const evidence = synthesisEvidence(review);
  vi.stubGlobal('fetch',vi.fn(async () => Response.json({
    method:'recorded', summary:'练习册中第 2 题显示已完成。', suggestion:'', used:evidence.length,
    total:evidence.length, evidence,
  })));
  render(<DailySynthesis review={review}/>);
  expect(await screen.findByText("Record summary")).toBeVisible();
  expect(screen.getByRole('heading',{name:'Work Summary'})).toBeVisible();
  expect(screen.getByText('练习册中第 2 题显示已完成。')).toBeVisible();
  expect(screen.getByText('屏幕显示已完成 1 道题')).toBeVisible();
  expect(screen.queryByText("Local AI summary")).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('查看依据 · 1 / 1 条记录参与生成')).toBeVisible();
});

it('shows the day map summary and keeps incidental screen text in closed work details without generating a digest',()=>{
  const review=result('2026-11-27');
  review.storylines={goals:[],unknownCount:0};
  review.observations=[{id:'weak',at:review.date+'T01:00:00Z',source:'automatic',summary:'画面文字 · 不相关的窗口',
    activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'不相关的窗口'}}];
  review.workActivities=[{title:'不相关的窗口',completedItems:[],events:[{
    at:review.observations[0].at,kind:'reading',text:'画面文字 · 不相关的窗口',evidence:review.observations[0].summary,source:'Safari'}]}];
  review.summary='今天的记录尚不足以确定一项持续活动。';
  const fetcher=vi.fn();
  vi.stubGlobal('fetch',fetcher);
  render(<DailySynthesis review={review}/>);
  expect(screen.getByText(review.summary)).toBeVisible();
  const details=screen.getByText("View work details").closest('details')!;
  expect(details.open).toBe(false);
  expect(details).toHaveTextContent('不相关的窗口');
  expect(screen.queryByText("View daily excerpts")).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});


function storedGptAdvice(date:string, advice='下次改时间时把中英文并排核对。') {
  localStorage.setItem('focusdesk.gpt-review.v1.'+date,JSON.stringify({date,timezone:'Asia/Shanghai',created:'2026-11-17T12:00:00Z',count:1,
    report:{facts:[],advice:{text:advice,ids:['synthetic-source']},limits:null},
    cited:[{id:'synthetic-source',at:date+'T09:00:00Z',source:'虚构记录',text:'日期改动后，英文仍是旧时间。'}]}));
}

function experimentFetcher(model:FocusReview) {
  return vi.fn(async (url:string,init:RequestInit={})=> {
    if (init.method === 'PUT') {
      const submitted=JSON.parse(String(init.body));
      model.experiment={...submitted,revision:'saved-revision'};
      return Response.json({saved:true});
    }
    if (url.endsWith('/synthesis')) return Response.json(digest(model,model.summary));
    return Response.json(model);
  });
}

it('uses saved GPT advice as a focused editable draft and only saves after an explicit click',async()=> {
  storedGptAdvice(today);
  const model=result();const fetcher=experimentFetcher(model);vi.stubGlobal('fetch',fetcher);
  const view=render(<DailyReview/>);
  fireEvent.click(await screen.findByRole('button',{name:"Use suggestion in experiment"}));
  const plan=screen.getByLabelText("Next experiment");
  expect(plan).toHaveValue('下次改时间时把中英文并排核对。');expect(plan).toHaveFocus();
  expect(screen.getByText("Unsaved draft")).toBeVisible();
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='PUT')).toHaveLength(0);
  fireEvent.change(plan,{target:{value:'改时间时先对照双语校样。'}});
  fireEvent.click(screen.getByRole('button',{name:"Save experiment"}));
  await screen.findByText('实验已保存。');
  const puts=fetcher.mock.calls.filter(([,init])=>init?.method==='PUT');expect(puts).toHaveLength(1);
  expect(JSON.parse(String(puts[0][1]?.body))).toEqual({date:today,plan:'改时间时先对照双语校样。',outcome:'',revision:'none'});
  view.unmount();render(<DailyReview/>);
  expect(await screen.findByText('计划已保存，待复查')).toBeVisible();
  expect(screen.getByLabelText("Next experiment")).toHaveValue('改时间时先对照双语校样。');
});

it.each(['saved plan','unsaved plan','unsaved empty draft'])('protects %s until the user explicitly replaces it with GPT advice',async variant=> {
  storedGptAdvice(today);const model=result();
  model.experiment={date:today,plan:'已有计划',outcome:'',revision:'initial'};
  const fetcher=experimentFetcher(model);vi.stubGlobal('fetch',fetcher);render(<DailyReview/>);
  const plan=await screen.findByLabelText("Next experiment");
  if(variant!=='saved plan') fireEvent.change(plan,{target:{value:variant==='unsaved plan'?'我还没保存的计划':''}});
  const before=(plan as HTMLTextAreaElement).value;
  fireEvent.click(screen.getByRole('button',{name:"Use suggestion in experiment"}));
  expect(plan).toHaveValue(before);
  expect(screen.getByRole('region',{name:"Confirm GPT suggestion"})).toBeVisible();
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='PUT')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:"Replace plan with suggestion"}));
  expect(plan).toHaveValue('下次改时间时把中英文并排核对。');expect(plan).toHaveFocus();
  expect(screen.getByText("Unsaved draft")).toBeVisible();
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='PUT')).toHaveLength(0);
});

it.each(['saved result','draft result'])('shows GPT advice beside a %s without a one-click plan replacement',async variant=> {
  storedGptAdvice(today);const model=result();
  model.experiment={date:today,plan:'原来的尝试计划',outcome:variant==='saved result'?'试过之后感觉一般':'',revision:'original'};
  vi.stubGlobal('fetch',experimentFetcher(model));render(<DailyReview/>);
  const plan=await screen.findByLabelText("Next experiment");const outcome=screen.getByLabelText(/Review outcome/);
  if(variant==='draft result')fireEvent.change(outcome,{target:{value:'未保存的个人感受'}});
  fireEvent.click(screen.getByRole('button',{name:"Use suggestion in experiment"}));
  expect(plan).toHaveValue('原来的尝试计划');expect(outcome).toHaveValue(variant==='saved result'?'试过之后感觉一般':'未保存的个人感受');
  expect(screen.queryByRole('button',{name:"Replace plan with suggestion"})).toBeNull();
  expect(screen.getByText(/已有复查结果，原计划和结果都保留/)).toBeVisible();
});

it('preserves a long GPT suggestion in full and requires explicit shortening before saving',async()=> {
  const advice='先核对中英文时间。'.repeat(40);storedGptAdvice(today,advice);
  const fetcher=experimentFetcher(result());vi.stubGlobal('fetch',fetcher);render(<DailyReview/>);
  fireEvent.click(await screen.findByRole('button',{name:"Use suggestion in experiment"}));
  const plan=screen.getByLabelText("Next experiment");expect(plan).toHaveValue(advice);
  expect(screen.getByText(/建议已完整保留，请先自行精简到 240 字以内再保存/)).toBeVisible();
  expect(screen.getByRole('button',{name:"Save experiment"})).toBeDisabled();
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='PUT')).toHaveLength(0);
  fireEvent.change(plan,{target:{value:'下次只核对变更过的双语时间。'}});
  expect(screen.getByRole('button',{name:"Save experiment"})).toBeEnabled();
});

it('opens the actual pending plan from the top list, focuses its result and keeps another date’s GPT draft separate',async()=> {
  storedGptAdvice(today);
  const days=new Map<string,FocusReview>();
  const current=result();current.pendingExperiments=[{date:'2026-11-16',plan:'先写三条结论再开工'},{date:'2026-11-15',plan:'发出前核对双语时间'}];
  current.previousExperimentDate='2026-11-16';days.set(today,current);
  for(const item of current.pendingExperiments)days.set(item.date,{...result(item.date),experiment:{...item,outcome:'',revision:'old-'+item.date}});
  vi.stubGlobal('fetch',async(url:string,init:RequestInit={})=> {
    const selected=new URL(url,'http://local').searchParams.get('date')??today;const model=days.get(selected)!;
    return Response.json(url.endsWith('/synthesis')?digest(model,model.summary):model);
  });
  render(<DailyReview/>);
  fireEvent.click(await screen.findByRole('button',{name:"Use suggestion in experiment"}));
  const top=screen.getByRole('navigation',{name:'改进实验入口'});
  expect(within(top).getByText('先写三条结论再开工')).toBeVisible();
  expect(top.textContent!.indexOf('先写三条结论再开工')).toBeLessThan(top.textContent!.indexOf('今天新建一个实验'));
  fireEvent.click(within(top).getByText('还有 1 个待复查实验'));
  fireEvent.click(within(top).getByRole('button',{name:'复查 2026-11-15 的实验 ↗'}));
  await waitFor(()=>expect(screen.getByLabelText("Next experiment")).toHaveValue('发出前核对双语时间'));
  expect(screen.getByLabelText(/Review outcome/)).toHaveFocus();
  expect(screen.getByText('还没试过，可以先留空，之后仍可复查。')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:"Today"}));
  await waitFor(()=>expect(screen.getByLabelText("Next experiment")).toHaveValue('下次改时间时把中英文并排核对。'));
});

it('shows a saved result as a recorded feeling with its review date, without declaring it effective or completed',async()=> {
  const model=result();model.experiment={date:today,plan:'先列结论',outcome:'试过之后仍会分心',revision:'reviewed',reviewedOn:'2026-11-18'};
  vi.stubGlobal('fetch',experimentFetcher(model));const view=render(<DailyReview/>);
  expect(await screen.findByText('已在 2026-11-18 记录感受')).toBeVisible();
  expect(screen.queryByText('计划已保存，待复查')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"View outcome for this day"}));expect(screen.getByLabelText(/Review outcome/)).toHaveFocus();
  view.unmount();render(<DailyReview/>);
  expect(await screen.findByLabelText(/Review outcome/)).toHaveValue('试过之后仍会分心');
  expect(screen.getByText('已在 2026-11-18 记录感受')).toBeVisible();
});


it('moves GPT advice from a closed historical creation window to today without overwriting today’s draft',async()=> {
  const historical='2026-01-01';storedGptAdvice(historical);
  sessionStorage.setItem('focusdesk.review.selected-date',historical);
  sessionStorage.setItem('focusdesk.review.experiment-drafts',JSON.stringify([[today,{plan:'今天正在编辑的计划',outcome:'',revision:'none'}]]));
  const fetcher=vi.fn(async(url:string,_init?:RequestInit)=>{
    const date=new URL(url,'http://local').searchParams.get('date')??today;
    return Response.json({...result(date),earliestNewExperimentDate:'2026-08-20'});
  });vi.stubGlobal('fetch',fetcher);render(<DailyReview/>);
  fireEvent.click(await screen.findByRole('button',{name:"Plans for today"}));
  await waitFor(()=>expect(screen.getByLabelText("Review date")).toHaveValue(today));
  const plan=await screen.findByLabelText("Next experiment");expect(plan).toHaveValue('今天正在编辑的计划');
  expect(plan).toHaveFocus();expect(screen.getByRole('region',{name:"Confirm GPT suggestion"})).toBeVisible();
  expect(fetcher.mock.calls.every(([,init])=>(init as RequestInit|undefined)?.method!=='PUT')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'不采用，保留现有内容'}));expect(plan).toHaveValue('今天正在编辑的计划');
});

it('still edits a saved old experiment beyond the new-plan date window and focuses the pending result',async()=> {
  const historical='2026-01-01';sessionStorage.setItem('focusdesk.review.selected-date',historical);
  const model={...result(historical),earliestNewExperimentDate:'2026-08-20',experiment:{date:historical,plan:'老计划仍未试过',outcome:'',revision:'old'}};
  vi.stubGlobal('fetch',experimentFetcher(model));render(<DailyReview/>);
  const plan=await screen.findByLabelText("Next experiment");expect(plan).toHaveValue('老计划仍未试过');
  expect(screen.queryByText(/这一天已超出新建实验的日期范围/)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Add outcome for this day"}));expect(screen.getByLabelText(/Review outcome/)).toHaveFocus();
});


it('keeps the GPT draft through a revision conflict and requires an explicit choice',async()=> {
  storedGptAdvice(today);const model=result();
  vi.stubGlobal('fetch',async(url:string,init:RequestInit={})=> {
    if(init.method==='PUT') {
      expect(JSON.parse(String(init.body)).revision).toBe('none');
      model.experiment={date:today,plan:'另一窗口刚保存的计划',outcome:'',revision:'other-window'};
      return Response.json({error:'实验已变更，请重新确认。'},{status:409});
    }
    return Response.json(url.endsWith('/synthesis')?digest(model,model.summary):model);
  });render(<DailyReview/>);
  fireEvent.click(await screen.findByRole('button',{name:"Use suggestion in experiment"}));
  fireEvent.click(screen.getByRole('button',{name:"Save experiment"}));
  await screen.findByText(/最新计划为“另一窗口刚保存的计划”/);
  expect(screen.getByLabelText("Next experiment")).toHaveValue('下次改时间时把中英文并排核对。');
  expect(screen.getByRole('button',{name:"Save experiment"})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:"Load latest"}));
  expect(screen.getByLabelText("Next experiment")).toHaveValue('另一窗口刚保存的计划');
});

it('aborts a saving GPT draft on date change and ignores a late save response on the new date',async()=> {
  storedGptAdvice(today);let resolveSave!:(response:Response)=>void;let saveSignal:AbortSignal|undefined;
  vi.stubGlobal('fetch',async(url:string,init:RequestInit={})=> {
    if(init.method==='PUT') {saveSignal=init.signal as AbortSignal;return new Promise<Response>(resolve=>resolveSave=resolve);}
    const date=new URL(url,'http://local').searchParams.get('date')??today;const model=result(date);
    return Response.json(url.endsWith('/synthesis')?digest(model,model.summary):model);
  });render(<DailyReview/>);
  fireEvent.click(await screen.findByRole('button',{name:"Use suggestion in experiment"}));
  fireEvent.click(screen.getByRole('button',{name:"Save experiment"}));
  expect(saveSignal?.aborted).toBe(false);
  fireEvent.change(screen.getByLabelText("Review date"),{target:{value:'2026-11-16'}});
  await waitFor(()=>expect(screen.getByLabelText("Next experiment")).toHaveValue(''));
  expect(saveSignal?.aborted).toBe(true);
  await act(async()=>resolveSave(Response.json({saved:true})));
  expect(screen.getByLabelText("Next experiment")).toHaveValue('');
  expect(screen.queryByText('实验已保存。')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Today"}));
  await waitFor(()=>expect(screen.getByLabelText("Next experiment")).toHaveValue('下次改时间时把中英文并排核对。'));
});
