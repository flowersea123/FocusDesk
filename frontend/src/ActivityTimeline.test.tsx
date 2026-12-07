import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { FocusReview } from '../../contracts/focus-review';
import { PAPER_READER } from '../../contracts/screen-checkpoint';
import { conversationTurnHeading } from '../../contracts/ai-conversations';
import ActivityTimeline, { formatActivityDuration } from './ActivityTimeline';

const empty: FocusReview = {
  date:'2026-11-16', today:'2026-11-16', timezone:'Asia/Shanghai', trackingSince:'2026-11-15T00:00:00Z',
  partial:false, totalSeconds:0, sessions:[], observations:[], summary:'', suggestion:null, experiment:null, previousExperimentDate:null,
};
const paper = {taskId:'paper', title:'Read paper', from:'2026-11-16T01:00:00Z', to:'2026-11-16T01:25:00Z', seconds:1500, end:'expired' as const};
const at = (minute: string) => '2026-11-16T01:' + minute + ':00.000Z';

function renderDetailed(element: React.ReactElement) {
  const view = render(element);
  const switchView = () => {
    const button = screen.queryByRole('button',{name:'详细轨道'});
    if (button?.getAttribute('aria-pressed') === 'false') fireEvent.click(button);
  };
  switchView();
  return {...view, rerender(next:React.ReactElement) { view.rerender(next); switchView(); }};
}

function renderByApp(element:React.ReactElement) {
  const view = render(element);
  fireEvent.click(screen.getByRole('button',{name:'按应用查看'}));
  return view;
}

describe('ActivityTimeline', () => {
  it('shows gaps in saved screen content on the default timeline even when other sources have records', () => {
    const appSessions=[{appName:'Gemini',from:at('01'),to:at('02'),seconds:60}];
    const review={...empty,appSessions,observations:[{id:'note',source:'manual' as const,at:at('01'),summary:'手动笔记'}]};
    const view=render(<ActivityTimeline review={review}/>);
    expect(screen.getByText(/当天已记录 1 段前台时长，尚无已保存的屏幕内容/)).toBeVisible();
    const title={id:'window',source:'automatic' as const,at:at('02'),summary:'讲解',appName:'Gemini',pageTitle:'讲解',detailSource:'window-title' as const};
    view.rerender(<ActivityTimeline review={{...review,observations:[title]}}/>);
    expect(screen.getByText(/屏幕记录只保存了窗口标题/)).toBeVisible();
    view.rerender(<ActivityTimeline review={{...review,observations:[{...title,id:'body',detailSource:undefined,summary:'可见正文'}]}}/>);
    expect(screen.queryByText(/当天已记录 1 段前台时长/)).toBeNull();
  });
  it('plots both kinds of intervals on one time scale, keeps their time separate, and exposes co-timed screenshots', async () => {
    const user = userEvent.setup();
    renderDetailed(<ActivityTimeline tasks={[{id:'paper',title:'Read paper'}]} review={{ ...empty,
      totalSeconds:1500, sessions:[paper], appSessions:[{appName:'Reader',from:at('10'),to:at('20'),seconds:600}],
      observations:[{id:'one',appName:'Reader',source:'automatic',at:at('10'),summary:'First page',taskId:'paper'},
        {id:'two',appName:'Reader',at:at('10'),summary:'Second image'},
        {id:'three',appName:'Editor',at:at('10'),summary:'Code lines'}] }} />);
    expect(screen.getByRole('button',{name:'查看 Read paper 的全部记录'})).toHaveTextContent('计时 25 分');
    expect(screen.getByRole('button',{name:'查看 Reader 的全部记录'})).toHaveTextContent('前台 10 分 · 2 条观察');
    const taskBar = within(screen.getByRole('group',{name:'Read paper 时间轨道'})).getByRole('button');
    const app = within(screen.getByRole('group',{name:'Reader 时间轨道'}));
    const appBar = app.getByRole('button',{name:/Reader · 前台 09:10–09:20/});
    const shots = app.getByRole('button',{name:'Reader · 09:10 · 2 条截图观察'});
    expect(taskBar.style.left).toBe('0%');
    expect(parseFloat(taskBar.style.width)).toBeCloseTo(100);
    expect(parseFloat(appBar.style.left)).toBeCloseTo(100 * 10 / 25);
    expect(parseFloat(shots.style.left) + parseFloat(shots.style.width) / 2).toBeCloseTo(parseFloat(appBar.style.left));
    expect(screen.getByText('最近记录')).toHaveTextContent('09:25');
    expect(within(screen.getByRole('group',{name:'Editor 时间轨道'})).getAllByRole('button')).toHaveLength(1);
    await user.click(shots);
    expect(screen.getByRole('heading',{name:'Reader · 2 条记录'})).toHaveFocus();
    expect(screen.getByText('First page')).toBeVisible(); expect(screen.getByText('Second image')).toBeVisible();
    expect(screen.getByText('自动记录 · Read paper')).toBeVisible(); expect(screen.getByText('手动确认')).toBeVisible();
    await user.keyboard('{Escape}'); expect(shots).toHaveFocus();
    await user.click(appBar); expect(screen.getByText('前台时段',{exact:false})).toBeVisible();
  });

  it('clips intervals to the Shanghai calendar day and omits neighbouring dates including the next midnight', async () => {
    const user = userEvent.setup();
    const begin = '2026-11-15T16:00:00Z', end = '2026-11-16T16:00:00Z';
    renderDetailed(<ActivityTimeline review={{...empty, sessions:[{...paper,from:'2026-11-15T15:55:00Z',to:'2026-11-15T16:10:00Z',seconds:900}],
      appSessions:[{appName:'Editor',from:'2026-11-16T15:58:00Z',to:'2026-11-16T16:10:00Z',seconds:720}],
      observations:[{id:'past',at:'2026-11-15T15:59:59Z',summary:'Yesterday',appName:'Invisible'},
        {id:'begin',at:begin,summary:'First point'}, {id:'end',at:end,summary:'Tomorrow',appName:'Invisible'}]}} />);
    expect(screen.getByLabelText('时间刻度')).toHaveTextContent('00:00');
    expect(screen.getByLabelText('时间刻度')).toHaveTextContent('24:00');
    expect(screen.queryByRole('group',{name:'Invisible 时间轨道'})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'查看 Read paper 的全部记录'})).toHaveTextContent('计时 10 分');
    expect(screen.getByRole('button',{name:'查看 Editor 的全部记录'})).toHaveTextContent('前台 2 分');
    expect(screen.getByRole('group',{name:'Editor 时间轨道'})).toHaveTextContent('最近时段 23:58:00–24:00:00');
    await user.click(screen.getByRole('button',{name:'查看 Editor 的全部记录'}));
    expect(screen.getByText('23:58:00–24:00:00',{selector:'.activity-details time'})).toBeVisible();
    expect(screen.getByRole('button',{name:'屏幕观察 · 00:00 · 1 条截图观察'})).toBeVisible();
  });

  it('keeps untimed legacy observations as timestamps, provides all entries in a dense cluster and expands additional application rows', async () => {
    const user = userEvent.setup();
    const points = Array.from({length:36}, (_,i) => ({id:'p'+i,at:at('10'),summary:'Item ' + (i+1)}));
    const apps = Array.from({length:7}, (_,i) => ({id:'app'+i,at:at('10'),appName:'App '+i,summary:'Sample '+i}));
    renderDetailed(<ActivityTimeline review={{...empty,observations:[...points,...apps]}}/>);
    expect(screen.getAllByRole('group', {name:/时间轨道/})).toHaveLength(5);
    const rowButton = screen.getByRole('button',{name:'查看 屏幕观察 的全部记录'});
    expect(rowButton).toHaveTextContent('36 条观察'); expect(rowButton).not.toHaveTextContent(/小时|秒|前台/);
    await user.click(screen.getByRole('button',{name:'屏幕观察 · 09:10:00 · 36 条截图观察'}));
    expect(screen.getAllByRole('listitem')).toHaveLength(12);
    await user.click(screen.getByRole('button',{name:'显示更多明细'}));
    expect(screen.getAllByRole('listitem')).toHaveLength(36);
    await user.click(screen.getByRole('button',{name:'显示另外 3 行'}));
    expect(screen.getAllByRole('group', {name:/时间轨道/})).toHaveLength(8);
  });

  it('adds fractional frontmost intervals before formatting time, while ignoring gaps between samples', async () => {
    const user = userEvent.setup();
    const appName = 'Reader';
    renderDetailed(<ActivityTimeline review={{...empty, appSessions:[
      {appName,from:'2026-11-16T06:00:00.000Z',to:'2026-11-16T06:00:00.730Z',seconds:.73},
      {appName,from:'2026-11-16T06:10:00.000Z',to:'2026-11-16T06:10:00.730Z',seconds:.73},
    ],observations:[{appName,id:'p',at:'2026-11-16T07:30:00Z',summary:'Single later sample'}]}} />);
    const row = screen.getByRole('button',{name:'查看 Reader 的全部记录'});
    expect(row).toHaveTextContent('前台 1 秒 · 1 条观察');
    await user.click(row); expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getAllByText(/不足 1 秒/)).toHaveLength(2);
    expect(screen.getByText('14:00:00.000–14:00:00.730')).toBeVisible();
    expect(formatActivityDuration(3599.999)).toBe('59 分 59 秒');
    expect(formatActivityDuration(3670.32)).toBe('1 小时 1 分');
  });

  it('reveals a hidden application from the recommendation, returns keyboard focus and accepts repeated requests', async () => {
    const user = userEvent.setup();
    const names = ['A', 'B', 'C', 'Code Editor', 'D', 'E', 'Preview'];
    const review = {...empty, observations:names.map(name => ({id:name, appName:name, at:at('10'), summary:'Sample ' + name}))};
    function Page() {
      const [request, update] = useState(0);
      return <><ActivityTimeline review={review} revealApp={request ? {name:'Preview',request} : null}/>
        <button type="button" onClick={() => update(i => i + 1)}>回看 Preview</button></>;
    }
    renderDetailed(<Page/>);
    expect(screen.queryByRole('group',{name:'Preview 时间轨道'})).not.toBeInTheDocument();
    const open = screen.getByRole('button',{name:'回看 Preview'});
    await user.click(open);
    const preview = screen.getByRole('group',{name:'Preview 时间轨道'});
    const code = screen.getByRole('group',{name:'Code Editor 时间轨道'});
    expect(preview.parentElement!.style.getPropertyValue('--activity-color')).not.toBe(code.parentElement!.style.getPropertyValue('--activity-color'));
    expect(screen.getByRole('heading',{name:'Preview · 1 条记录'})).toHaveFocus();
    expect(screen.getByText('Sample Preview')).toBeVisible();
    await user.keyboard('{Escape}'); expect(open).toHaveFocus();
    expect(screen.queryByText('Sample Preview')).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading',{name:'Preview · 1 条记录'})).toHaveFocus();
    await user.click(screen.getByRole('button',{name:'收起明细'})); expect(open).toHaveFocus();
  });

  it('distinguishes loading, error and an empty day and keeps available evidence visible on refresh errors', async () => {
    const user = userEvent.setup(); const retry = vi.fn();
    const view = renderDetailed(<ActivityTimeline review={null}/>);
    expect(screen.getByRole('status')).toHaveTextContent('正在读取');
    view.rerender(<ActivityTimeline review={null} error="offline" onRetry={retry}/>);
    expect(screen.getByRole('alert')).toHaveTextContent('offline');
    expect(screen.queryByText(/今天还没有活动记录/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button',{name:'重试'})); expect(retry).toHaveBeenCalledOnce();
    view.rerender(<ActivityTimeline review={empty}/>);
    expect(screen.getByText(/今天还没有活动记录/)).toBeVisible();
    view.rerender(<ActivityTimeline review={{...empty,sessions:[paper]}} error="offline" onRetry={retry}/>);
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.getByRole('button',{name:/Read paper · 计时 09:00–09:25/})).toBeVisible();
  });
});

it('shows simultaneous AI runs independently of the person and preserves the end state of each run', async () => {
  const user = userEvent.setup();
  renderDetailed(<ActivityTimeline review={{...empty, sessions:[paper], appSessions:[{appName:'Editor',from:at('05'),to:at('20'),seconds:900}],
    aiSessions:[{appName:'Codex',title:'轮次 A',runId:'a',from:at('06'),to:at('16'),state:'finished'},
      {appName:'ChatGPT',title:'网页生成 B',runId:'b',from:at('06'),to:at('16'),state:'running'}]}}/>);
  const first = within(screen.getByRole('group',{name:'Codex · 轮次 A 时间轨道'})).getByRole('button');
  const second = within(screen.getByRole('group',{name:'ChatGPT · 网页生成 B 时间轨道'})).getByRole('button');
  expect(first.style.left).toBe(second.style.left);
  expect(first.style.width).toBe(second.style.width);
  expect(first).toHaveAccessibleName(/AI 活动.*10 分/);
  expect(screen.getByRole('button',{name:'查看 Editor 的全部记录'})).toHaveTextContent('前台 15 分');
  await user.click(first);
  const details = screen.getByRole('heading',{name:'Codex · 轮次 A · 1 条记录'}).parentElement!.parentElement!;
  expect(within(details).getByRole('list')).toHaveTextContent('已结束');
});

it('groups consecutive automatic screenshots into evidence windows without filling interruptions or crediting focus', async () => {
  const user = userEvent.setup();
  const shot = (id:string, sec:number, appName = 'Reader', source:'automatic'|'manual' = 'automatic') => ({id, appName, source,
    at:new Date(Date.parse(at('00')) + sec * 1000).toISOString(), summary:'Screenshot ' + id});
  renderDetailed(<ActivityTimeline review={{...empty, observations:[
    shot('a',0), shot('b',45), shot('c',90), shot('other',92,'Editor'), shot('d',95), shot('e',100),
    shot('manual',102,'Reader','manual'), shot('f',110), shot('g',115), shot('h',180), shot('i',183), shot('j',198), shot('k',200),
  ], appSessions:[{appName:'Editor',from:'2026-11-16T01:01:36Z',to:'2026-11-16T01:01:37Z',seconds:1}],
  captureGaps:[{reason:'secure-input',from:'2026-11-16T01:03:05Z',to:'2026-11-16T01:03:15Z',seconds:10}]}}/>);
  const track = screen.getByRole('group',{name:'Reader 时间轨道'});
  expect(track.querySelectorAll('.activity-observed')).toHaveLength(1);
  const first = within(track).getByRole('button',{name:/09:00:00–09:01:30 · 3 条截图观察/});
  await user.click(first);
  expect(screen.getByText(/仅表示首次至末次观察/)).toHaveTextContent('3 张截图');
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByRole('button',{name:'查看 Reader 的全部记录'})).not.toHaveTextContent('前台');
});

it('magnifies a short measured interval on a long day with parallel rows on the same scale', async () => {
  const user = userEvent.setup();
  const from = '2026-11-16T09:00:00Z', to = '2026-11-16T09:00:08Z';
  renderDetailed(<ActivityTimeline review={{...empty, sessions:[paper],appSessions:[{appName:'Editor',from,to,seconds:8}],
    aiSessions:[{appName:'Codex',title:'A',runId:'x',from,to,state:'finished'}]}}/>);
  const track = screen.getByRole('group',{name:'Editor 时间轨道'});
  expect(within(track).queryByRole('button')).toBeNull();
  await user.click(screen.getByRole('button',{name:'查看 Editor 的全部记录'}));
  await user.click(screen.getByRole('button',{name:'放大这个时段'}));
  expect(parseFloat(within(track).getByRole('button').style.width)).toBeCloseTo(40);
  const ai = within(screen.getByRole('group',{name:'Codex · A 时间轨道'})).getByRole('button');
  expect(ai.style.width).toBe(within(track).getByRole('button').style.width);
  expect(within(screen.getByRole('group',{name:'Read paper 时间轨道'})).queryByRole('button')).toBeNull();
  const reset = screen.getByRole('button',{name:'返回全天'});
  expect(reset).toHaveFocus();
  await user.click(reset);
  expect(within(track).queryByRole('button')).toBeNull();
});

it('shows one named conversation and one summary for overlapping worker activity and two user turns', async () => {
  const user = userEvent.setup();
  const flags={appName:'Codex',title:'轮次 c0eb5d',conversationTitle:'阅读进展',conversationId:'paper-chat',state:'finished' as const};
  const {container}=renderDetailed(<ActivityTimeline review={{...empty, aiSessions:[
    {...flags,runId:'p',conversationTurnId:'q1',from:at('01'),to:at('04'),userExcerpt:'从哪一章继续？'},
    {...flags,runId:'helper',conversationTurnId:'q1',from:at('03'),to:at('05'),assistantExcerpt:'接着看方法章节。'},
    {...flags,runId:'p2',conversationTurnId:'q2',from:at('08'),to:at('09'),userExcerpt:'对照第二个实验。'},
  ],aiConversationSummaries:{'Codex:chat:paper-chat':'讨论从方法章节继续阅读，并核对第二个实验。'}}}/>);
  expect(screen.getAllByRole('group',{name:/时间轨道/})).toHaveLength(1);
  expect(screen.queryByText('对话小结')).toBeNull();
  expect(screen.queryByText(/c0eb5d/)).toBeNull();
  const name=screen.getByRole('button',{name:'查看 Codex · 阅读进展 的全部记录'});
  expect(name).toHaveTextContent('2 轮');expect(name).toHaveTextContent('AI 活动 5 分');
  expect(container.querySelectorAll('.activity-chat-active')).toHaveLength(2);
  await user.click(name);expect(screen.getByRole('heading',{name:'Codex · 阅读进展 · 2 轮对话'})).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByText('接着看方法章节。')).toBeNull();
  await user.click(screen.getByRole('button',{name:'查看对话摘录'}));
  expect(screen.getByText('对话小结')).toBeVisible();
  expect(screen.getByText('接着看方法章节。')).toBeVisible();
  await user.click(screen.getByRole('button',{name:'收起对话摘录'}));
  expect(screen.queryByText('接着看方法章节。')).toBeNull();
});

it('opens the application overview on demand, splits verified site visits from the browser, and keeps search and source details available', async () => {
  const user = userEvent.setup();
  const appName='Google Chrome';
  const minute=(sec:number)=>new Date(Date.parse(at('00'))+sec*1000).toISOString();
  const observation=(id:string,sec:number,pageTitle:string)=>({id,at:minute(sec),appName,pageTitle,source:'automatic' as const,summary:'屏幕观察 '+id});
  renderByApp(<ActivityTimeline review={{...empty,appSessions:[{from:minute(0),to:minute(120),appName,seconds:120}],
    observations:[observation('one',15,'Section One | alphaXiv'),observation('two',55,'Section Two | alphaXiv'),
      observation('editor',70,'Notebook'),observation('solo',90,'Section Three | alphaXiv')],
    aiSessions:[{appName:'Codex',runId:'c1',conversationId:'one',conversationTitle:'核对方法',title:'方法',from:minute(0),to:minute(80),state:'finished'},
      {appName:'Codex',runId:'c2',conversationId:'two',conversationTitle:'整理文献',title:'文献',from:minute(80),to:minute(120),state:'finished'}]
  }}/>);
  expect(screen.getByRole('button',{name:'按应用查看'})).toHaveAttribute('aria-pressed','true');
  expect(screen.queryByRole('button',{name:'查看对话摘录'})).toBeNull();
  expect(screen.getAllByRole('group',{name:/^Codex 活动$/})).toHaveLength(1);
  expect(screen.getByRole('button',{name:'浏览 Google Chrome 活动'})).toHaveTextContent('1 分 20 秒');
  expect(screen.getByRole('button',{name:'浏览 alphaxiv.org 活动'})).toHaveTextContent('观察跨度 40 秒');
  const chromeTrack=within(screen.getByRole('group',{name:'Google Chrome 活动'}));
  await user.click(chromeTrack.getByRole('button',{name:/09:00:00–09:00:15/}));
  expect(screen.getByText('09:00:00–09:00:15')).toBeVisible();
  const site=within(screen.getByRole('group',{name:'alphaxiv.org 活动'}));
  const block=site.getByRole('button',{name:/09:00:15–09:00:55.*Section One/});
  expect(block).toHaveTextContent('Section One');
  expect(site.getAllByRole('button')).toHaveLength(1);
  await user.click(block);
  expect(screen.getByText('屏幕观察 two')).toBeVisible();
  expect(screen.getByRole('heading',{name:'alphaxiv.org · 2 条记录'})).toBeVisible();
  await user.click(screen.getByRole('button',{name:'查找活动'}));
  await user.type(screen.getByRole('searchbox',{name:'搜索活动'}),'整理文献');
  const hit=within(screen.getByRole('region',{name:'匹配的活动内容'})).getByRole('button',{name:/09:01 对话「整理文献」/});
  await user.click(hit);
  expect(screen.getByRole('heading',{name:'Codex · 整理文献 · 查看第 1 轮'})).toHaveFocus();
});

it('shows a standalone browser-title observation as an instant and avoids deriving sites from arbitrary summaries', () => {
  renderByApp(<ActivityTimeline review={{...empty, observations:[
    {id:'a',appName:'Safari',at:at('10'),summary:'Safari 的前台页面标题为「Paper | alphaXiv」。'},
    {id:'b',appName:'Safari',at:at('11'),summary:'正在讨论 example.com 和 alphaXiv'}]}}/>);
  expect(screen.getByRole('button',{name:'浏览 alphaxiv.org 活动'})).toHaveTextContent('仅有采样时刻');
  expect(screen.queryByRole('button',{name:'浏览 example.com 活动'})).toBeNull();
  expect(screen.getByRole('button',{name:'浏览 Safari 活动'})).toBeVisible();
});

it('keeps a short website reading visible on a busy day and lets the time cursor inspect unobserved gaps', async () => {
  const user=userEvent.setup();
  const apps=['Editor','Notes','Terminal','Mail','Preview','Google Chrome'];
  const appSessions=apps.map((appName,index)=>({appName,from:at(String(index*5).padStart(2,'0')),to:at(String(index*5+4).padStart(2,'0')),seconds:240}));
  const observation=(id:string,at:string)=>({id,appName:'Google Chrome',at,summary:'查看论文',pageTitle:'Reading methods | alphaXiv',source:'manual' as const});
  renderByApp(<ActivityTimeline review={{...empty,appSessions,observations:[
    observation('first',at('26')),observation('second',at('27'))]}}/>);
  const site=screen.getByRole('group',{name:'alphaxiv.org 活动'});
  expect(screen.getByRole('button',{name:'浏览 alphaxiv.org 活动'})).toHaveTextContent('仅有采样时刻');
  expect(within(site).getByRole('button',{name:'09:27 Reading methods'})).toBeVisible();
  const cursor=screen.getByRole('slider',{name:'浏览时间轴时刻'});
  fireEvent.change(cursor,{target:{value:String(Date.parse(at('04'))+30000)}});
  expect(screen.getByText('这段时间没有记录')).toBeVisible();
  await user.click(screen.getByRole('button',{name:'下一时段'}));
  expect(cursor).toHaveAttribute('aria-valuetext','09:05:00');
});

it('shows slide content and attributed turns in the source view and retrieves a specific answer across app and topic', async () => {
  const user=userEvent.setup();
  const chat={conversationId:'stats',appName:'Codex',title:'轮次 abcdef',conversationTitle:'未命名对话',state:'finished' as const};
  const tasks=[{id:'stats-task',title:'学习应用统计'}];
  renderByApp(<ActivityTimeline tasks={tasks} review={{...empty, observations:[{
    id:'slide',appName:'Google Chrome',source:'automatic',at:at('00'),pageTitle:'Google Chrome',taskId:'stats-task',
    summary:'屏幕上展示第七页的抽样分布图。',activityEvidence:{kind:'reading',title:'应用统计.pptx',section:'抽样分布'},
    readingPosition:{page:7,total:30},
  },{id:'time-only',appName:'Google Chrome',at:at('03'),summary:'Google Chrome 位于前台。',source:'automatic'}],
  aiSessions:[{...chat,runId:'r1',from:at('00'),to:at('01'),taskId:'stats-task',taskTitle:'学习应用统计',
    userExcerpt:'怎样求正态总体的均值区间？',assistantExcerpt:'可以使用 t 分布构造置信区间。',
    turnSummary:{title:'正态总体均值估计',summary:'讨论了 t 分布在区间估计中的用法。'}},
    {...chat,runId:'r2',from:at('02'),to:at('03'),userExcerpt:'这一周如何安排健身？',turnSummary:{title:'每周健身安排',summary:''}},
    {...chat,conversationId:'no-source',runId:'r3',from:at('05'),to:at('06')}]}}/>);
  const feed=within(screen.getByRole('region',{name:'最近活动内容'}));
  expect(feed.getByRole('button',{name:/应用统计.pptx.*抽样分布.*第 7 \/ 30 页.*学习应用统计/})).toBeVisible();
  expect(feed.getByRole('button',{name:/正态总体.*t 分布.*学习应用统计/})).toBeVisible();
  expect(feed.getByRole('button',{name:/每周健身安排.*暂无答复小结/})).not.toHaveTextContent('学习应用统计');
  expect(feed.queryByText(/未命名对话|仅记录到对话时间|怎样求正态总体的均值区间|可以使用 t 分布构造置信区间|这一周如何安排健身/)).toBeNull();
  await user.click(screen.getByRole('button',{name:'查找活动'}));
  await user.type(screen.getByRole('searchbox',{name:'搜索活动'}),'应用统计 置信区间');
  const matches=within(screen.getByRole('region',{name:'匹配的活动内容'})).getAllByRole('button');
  expect(matches).toHaveLength(1);
  await user.click(matches[0]);
  expect(screen.getByText('可以使用 t 分布构造置信区间。')).toBeVisible();
  const opened = screen.getByRole('heading',{name:/查看第 1 轮/});
  expect(opened).toHaveFocus();
  expect(within(opened.closest('.activity-details') as HTMLElement).queryByText('这一周如何安排健身？')).toBeNull();
});

it('labels a browser-only interval honestly without borrowing a parallel AI topic', () => {
  renderByApp(<ActivityTimeline review={{...empty,
    appSessions:[{appName:'Google Chrome',from:at('01'),to:at('05'),seconds:240}],
    aiSessions:[{conversationId:'empty',appName:'Codex',title:'轮次 abcdef',from:at('01'),to:at('05'),runId:'x',state:'finished'}]}}/>);
  const feed=within(screen.getByRole('region',{name:'最近活动内容'}));
  expect(feed.getByRole('button',{name:/Google Chrome 位于前台.*仅记录到前台时长/})).toBeVisible();
  expect(feed.queryByText(/Codex/)).toBeNull();
});

it('keeps a visible lesson topic distinct from a document with the same title', () => {
  const topic='自由度、样本方差、样本均值、标准误';
  const entry={appName:'ChatGPT',summary:'查看学习内容：'+topic+'。',activityEvidence:{kind:'reading' as const,title:topic}};
  renderByApp(<ActivityTimeline review={{...empty,observations:[
    {...entry,id:'lesson',at:at('02'),activityEvidence:{...entry.activityEvidence,readingSource:'visible-topic'}},
    {...entry,id:'document',at:at('03')},
  ]}}/>);
  const feed=within(screen.getByRole('region',{name:'最近活动内容'}));
  expect(feed.getByText('画面文字 · '+topic)).toBeVisible();
  expect(feed.getByText('查看《'+topic+'》')).toBeVisible();
});

it('puts visible work ahead of background AI duration and labels AI-only moments', () => {
  const review={...empty,appSessions:[{appName:'ChatGPT',from:at('01'),to:at('05'),seconds:240}],
    observations:[{id:'lesson',appName:'ChatGPT',at:at('03'),summary:'查看样本均值和自由度的讲解。'}],
    aiSessions:['06','08','10'].map((minute,i)=>({appName:'Codex',runId:'turn'+i,conversationId:'chat'+i,
      title:'分析'+i,userExcerpt:'整理测试 '+i,from:at(minute),to:at('20'),state:'finished' as const}))};
  renderByApp(<ActivityTimeline review={review}/>);
  const lanes=screen.getAllByRole('button',{name:/^浏览 .+ 活动$/});
  expect(lanes[0]).toHaveAccessibleName('浏览 ChatGPT 活动');
  expect(lanes[0]).toHaveTextContent('前台 4 分');
  expect(screen.getByRole('button',{name:'浏览 Codex 活动'})).toHaveTextContent('AI 运行 14 分');
  expect(screen.getByRole('region',{name:'最近活动内容'})).toHaveTextContent('样本均值和自由度');
  expect(screen.getByRole('button',{name:/仅记录到 AI 运行 · Codex/})).toBeVisible();
});

it('names a short follow-up from the actual lesson heading, table columns, or cited document', () => {
  expect(conversationTurnHeading('继续讲','## 知识点二：样本均值与方差，换一批数据会怎样？ 上一节我们介绍了…')).toBe('知识点二：样本均值与方差，换一批数据会怎样');
  expect(conversationTurnHeading('解答一下这个问题','| 样本量 | 样本均值的期望 | 样本均值的标准误 | |---|---|---| |9|50|4|')).toBe('样本量、样本均值的期望、样本均值的标准误');
  expect(conversationTurnHeading('继续讲','核心问题是 **如何估计总体均值**。 《Parameter Estimation.pdf》')).toBe('Parameter Estimation.pdf · 如何估计总体均值');
});

it('finds a bilingual document title across the full day after zooming into a later application', async () => {
  const user = userEvent.setup();
  renderByApp(<ActivityTimeline review={{...empty,
    observations:[{id:'doc',appName:'Preview',at:at('01'),pageTitle:'Parameter Estimation.pdf',summary:'Preview 的前台页面标题为「Parameter Estimation.pdf」。'}],
    appSessions:[{appName:'Editor',from:at('57'),to:at('58'),seconds:60}]}}/>);
  await user.click(screen.getByRole('button',{name:'浏览 Editor 活动'}));
  await user.click(screen.getByRole('button',{name:'放大这个时段'}));
  expect(screen.getByRole('button',{name:'返回全天'})).toBeVisible();
  await user.click(screen.getByRole('button',{name:'查找活动'}));
  await user.type(screen.getByRole('searchbox',{name:'搜索活动'}),'参数估计');
  const result=within(screen.getByRole('region',{name:'匹配的活动内容'})).getByRole('button',{name:/Parameter Estimation.pdf.*命中术语.*参数估计/});
  await user.click(result);
  expect(screen.getByRole('heading',{name:/Parameter Estimation.pdf.*1 条记录/})).toHaveFocus();
  expect(screen.queryByRole('button',{name:'返回全天'})).toBeNull();
});

it('shows a recent foreground capture gap even when only Codex ran and keeps unrelated prompts in details', async () => {
  const user=userEvent.setup();
  const question='请你对照这两份实验表格，列出具体差异和需要重新测量的数值。';
  renderByApp(<ActivityTimeline review={{...empty,
    captureGaps:[{from:at('01'),to:at('05'),seconds:240,reason:'secure-input'}],
    aiSessions:[{appName:'Codex',conversationId:'named-from-first-prompt',conversationTitle:question,title:'Codex',
      runId:'turn',userExcerpt:question,assistantExcerpt:'先复查缺失的测量值。',from:at('02'),to:at('04'),state:'finished'}]
  }}/>);
  const gap=screen.getByRole('complementary',{name:'前台采集缺口'});
  expect(gap).toHaveTextContent('09:01:00–09:05:00');
  expect(gap).toHaveTextContent('macOS 安全输入期间暂停读取屏幕内容');
  expect(screen.queryByText(question)).toBeNull();
  const card=screen.getByRole('button',{name:/AI 对话 本轮待总结/});
  await user.click(card);
  expect(screen.getByText(question)).toBeVisible();
});

it('explains the gap even on a day with zero recorded app or AI events', () => {
  render(<ActivityTimeline historical review={{...empty,captureGaps:[
    {from:at('01'),to:at('02'),seconds:60,reason:'secure-input'},
    {from:at('04'),to:at('05'),seconds:60,reason:'secure-input'}]}}/>);
  expect(screen.queryByText('这一天没有活动记录。')).toBeNull();
  expect(screen.getByRole('complementary',{name:'前台采集缺口'})).toHaveTextContent('09:04:00–09:05:00');
  fireEvent.click(screen.getByText('查看已记录的暂停时段（2）'));
  expect(screen.getByText(/09:01:00–09:02:00/)).toBeVisible();
});

it('keeps a PDF title and page visible when native capture is paused, even without a matched task', () => {
  const title = 'Attention Is All You Need';
  const observation = {id:'paper-page',source:'automatic' as const,appName:PAPER_READER,taskId:null,
    at:at('03'),summary:'正在查看《Attention Is All You Need》（第 2 页，共 15 页）。',paper:{id:'1706.03762',title,view:'pdf' as const,position:{page:2,total:15}}};
  renderByApp(<ActivityTimeline review={{...empty,observations:[observation],
    captureGaps:[{from:at('01'),to:at('05'),seconds:240,reason:'secure-input'}],aiSessions:[
      {appName:'Codex',runId:'parallel',title:'Codex',from:at('01'),to:at('04'),state:'finished'}]}}/>);
  expect(screen.getByRole('complementary',{name:'前台采集缺口'})).toHaveTextContent('论文阅读器已单独记录题名和页码');
  expect(screen.getByRole('region',{name:'最近活动内容'})).toHaveTextContent('查看《Attention Is All You Need》 · 第 2 / 15 页');
  expect(screen.getByRole('region',{name:'最近活动内容'})).not.toHaveTextContent(observation.summary);
  expect(screen.queryByText(/这一天尚无自动记录的前台活动|这一天尚无可回看的活动内容/)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'详细轨道'}));
  const point = screen.getByRole('button',{name:/FocusDesk 论文阅读器 · .*条阅读页码记录/});
  fireEvent.click(point);
  expect(screen.getByText('页码记录显示页面停留的时刻，阅读时长未知。')).toBeVisible();
  expect(screen.queryByText(/截图观察范围|单次截图/)).toBeNull();
});

it('labels a continuous AI bar spanning two summarized turns without attributing the entire time to one topic', () => {
  const chat={appName:'Codex',conversationId:'two-topics',title:'Codex',state:'finished' as const};
  renderByApp(<ActivityTimeline review={{...empty,aiSessions:[
    {...chat,runId:'a',from:at('01'),to:at('03'),userExcerpt:'讲解误差',turnSummary:{title:'测量误差',summary:'讨论温度校准。'}},
    {...chat,runId:'b',from:at('03'),to:at('05'),userExcerpt:'归纳分类',turnSummary:{title:'分类评估',summary:'比较分类结果。'}},
  ]}}/>);
  expect(within(screen.getByRole('group',{name:'Codex 活动'})).getByRole('button',{name:/多轮 AI 对话/})).toBeVisible();
  expect(screen.getByRole('region',{name:'最近活动内容'})).toHaveTextContent('测量误差');
  expect(screen.getByRole('region',{name:'最近活动内容'})).toHaveTextContent('分类评估');
});

it('folds partial-window placeholders across the activity preview, marks and individual editable samples', async () => {
  const user=userEvent.setup();
  const appName='Google Chrome', summary='前台窗口部分可见，尚未核实具体活动。';
  const observations=['01','01','02','03'].map((minute,index)=>({
    appName,id:'partial'+index,source:'automatic' as const,at:at(minute),summary,
  }));
  renderByApp(<ActivityTimeline tasks={[]} onAttributionChange={()=>{}} review={{...empty, observations,
    appSessions:[{appName,from:at('00'),to:at('04'),seconds:240},{appName,from:at('08'),to:at('09'),seconds:60}],
  }}/>);
  expect(screen.queryByText(summary)).toBeNull();
  await user.click(screen.getByRole('button',{name:'浏览 Google Chrome 活动'}));
  const disclosure=screen.getByText('4 次采样未识别出具体内容');
  expect(disclosure.closest('details')).not.toHaveAttribute('open');
  await user.click(disclosure);
  const weak=within(disclosure.closest('details')!);
  expect(weak.getByText(/只读取了窗口露出的区域/)).toBeVisible();
  expect(weak.getAllByRole('button',{name:'更正归属'})).toHaveLength(4);
  await user.click(weak.getAllByRole('button',{name:'更正归属'})[2]);
  expect(weak.getByRole('combobox')).toBeVisible();
  expect(screen.queryByText(summary)).toBeNull();
  await user.click(screen.getByRole('button',{name:'详细轨道'}));
  expect(screen.getByRole('group',{name:'Google Chrome 时间轨道'}).querySelector('.activity-evidence,.activity-badges')).toBeNull();
});

it('shows specific visible text from a legacy generic heading in previews, captions and details', async () => {
  const user=userEvent.setup();
  renderByApp(<ActivityTimeline review={{...empty, observations:[{id:'generic',appName:'Google Chrome',source:'automatic',
    at:at('02'),summary:'查看学习内容 · General:。可见文字：Vietnamese visa is a',
    activityEvidence:{kind:'reading',readingSource:'visible-topic',title:'General:'}}]}}/>);
  const preview=screen.getByRole('region',{name:'最近活动内容'});
  const topic=within(preview).getByRole('button',{name:/Vietnamese visa/i});
  expect(topic).not.toHaveTextContent(/General|学习/);
  await user.click(topic);
  expect(screen.getByRole('heading',{name:/Vietnamese visa/i})).toBeVisible();
});

it('keeps an opened run segment separate from a parallel run and a same-run segment with a different start, then handles deletion',()=>{
  const target={appName:'Codex',runId:'target',title:'合成运行',from:at('10'),to:at('11'),state:'running' as const};
  const other={...target,runId:'parallel',from:at('10'),to:at('25'),state:'finished' as const};
  const otherSegment={...target,from:at('20'),to:at('28'),state:'finished' as const};
  const revealAi={appName:target.appName,runId:target.runId,from:target.from,request:1};
  const view=render(<ActivityTimeline review={{...empty,aiSessions:[target,other,otherSegment]}} revealAi={revealAi}/>);
  let detail=screen.getByRole('heading',{name:'Codex · AI 运行记录'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText('09:10:00–09:11:00')).toBeVisible();expect(within(detail).getByText(/AI 运行 1 分 · 进行中/)).toBeVisible();
  view.rerender(<ActivityTimeline review={{...empty,aiSessions:[{...target,to:at('12'),state:'finished'},other,otherSegment]}} revealAi={revealAi}/>);
  detail=screen.getByRole('heading',{name:'Codex · AI 运行记录'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText('09:10:00–09:12:00')).toBeVisible();expect(within(detail).getByText(/AI 运行 2 分 · 已结束/)).toBeVisible();
  expect(within(detail).queryByText(/09:28|09:25|18 分|15 分/)).toBeNull();
  const identity={conversationId:'shared-chat',conversationTurnId:'shared-turn'};
  view.rerender(<ActivityTimeline review={{...empty,aiSessions:[
    {...target,...identity,to:at('12'),state:'finished',userExcerpt:'核对所选运行的合成卷号。',assistantExcerpt:'所选运行答复。'},
    {...other,...identity,state:'running',userExcerpt:'另一并行运行的提问。',assistantExcerpt:'另一运行的答复。'},
  ]}} revealAi={revealAi}/>);
  detail=screen.getByRole('heading',{name:'Codex · 对话摘录 · 查看第 1 轮'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText('本轮记录时间 09:10:00–09:12:00。以下是这轮已记录的内容。')).toBeVisible();
  expect(within(detail).getByText('第 1 轮 · 已结束')).toBeVisible();expect(within(detail).getByText('所选运行答复。')).toBeVisible();
  expect(within(detail).queryByText(/另一运行的答复|09:25|进行中/)).toBeNull();
  view.rerender(<ActivityTimeline review={{...empty,aiSessions:[other,otherSegment]}} revealAi={revealAi}/>);
  expect(screen.getByText('这条 AI 记录已不在当前数据中，请重新选择。')).toBeVisible();
  expect(screen.queryByRole('heading',{name:'Codex · AI 运行记录'})).toBeNull();
  view.rerender(<ActivityTimeline review={empty} revealAi={revealAi}/>);
  expect(screen.getByText('这条 AI 记录已不在当前数据中，请重新选择。')).toBeVisible();
});

it('keeps original private excerpts intact while a dated direct detail omits next-day replies and borrowed parent text',()=>{
  const source={appName:'Codex',runId:'overnight',conversationId:'night',conversationTurnId:'one',title:'合成夜间核对',
    from:'2026-11-16T15:58:00Z',to:'2026-11-16T16:00:00Z',sourceFrom:'2026-11-16T15:58:00Z',sourceTo:'2026-11-16T16:02:00Z',
    state:'finished' as const,userExcerpt:'当晚已记录的合成提问。',assistantExcerpt:'NEXT_DAY_PRIVATE_REPLY',
    turnSummary:{title:'次日才有的结论',summary:'NEXT_DAY_PRIVATE_REPLY'}};
  const view=render(<ActivityTimeline review={{...empty,aiSessions:[source]}} revealAi={{...source,request:1}}/>);
  expect(screen.getByText('当晚已记录的合成提问。')).toBeVisible();
  expect(screen.queryByText(/NEXT_DAY_PRIVATE_REPLY|次日才有的结论/)).toBeNull();
  expect(screen.queryByText(/第 1 轮 · 已结束/)).toBeNull();
  expect(source.assistantExcerpt).toBe('NEXT_DAY_PRIVATE_REPLY');
  const child={...source,runId:'codex-'+'b'.repeat(24),conversationTurnId:'codex-'+'a'.repeat(24),
    from:at('01'),to:at('02'),sourceFrom:at('01'),sourceTo:at('02'),userExcerpt:'PARENT_QUESTION_CONTEXT',assistantExcerpt:'PARENT_REPLY_CONTEXT'};
  view.rerender(<ActivityTimeline review={{...empty,aiSessions:[child]}} revealAi={{...child,request:2}}/>);
  expect(screen.queryByText(/PARENT_QUESTION_CONTEXT|PARENT_REPLY_CONTEXT/)).toBeNull();
  expect(screen.getByRole('heading',{name:'Codex · AI 运行记录'})).toBeVisible();
  expect(child.assistantExcerpt).toBe('PARENT_REPLY_CONTEXT');
});


it('keeps foreground timing while old review self-captures cannot reappear as reading in the application view',async()=>{
  const row={id:'review-echo',at:'2026-11-16T01:00:00Z',source:'automatic' as const,appName:'ChatGPT',summary:'原始误识别记录。',
    activityEvidence:{kind:'reading' as const,readingSource:'visible-content' as const,title:'误识别的学习主题',titleSource:'excerpt-topic' as const,
      visibleLines:['最近在看什么 最近一小时看到的材料与原文对您','按最近记录排列。单次内容只标记录时刻，不推算工作时长。']}};
  const raw=JSON.stringify(row);
  render(<ActivityTimeline review={{...empty,observations:[row],storylines:{goals:[],unknownCount:0},
    appSessions:[{appName:'ChatGPT',from:'2026-11-16T01:00:00Z',to:'2026-11-16T02:00:00Z',seconds:3600}]}}/>);
  expect(screen.queryByText('误识别的学习主题')).toBeNull();
  await userEvent.setup().click(screen.getByRole('button',{name:'按应用查看'}));
  expect(screen.queryByText('误识别的学习主题')).toBeNull();
  expect(JSON.stringify(row)).toBe(raw);
});
