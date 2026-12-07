import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { RecorderStatus } from '../../contracts/foreground-recorder';
import type { FocusReview, AiSession } from '../../contracts/focus-review';
import type { ScreenCheckpoint } from '../../contracts/screen-checkpoint';
import { parseDailyOverview, type DailyOverview } from '../../contracts/daily-overview';
import today from '../../contracts/fixtures/today.json';
import App from './App';
import {createHttpSource} from './data/overview-source';
import { currentRecorderAi, RecorderButton, RecorderIndicator, RecorderStatusLine, RecorderFeedback, useForegroundRecorder } from './ForegroundRecord';
import CapturePreferences from './CapturePreferences';

const idle: RecorderStatus = { state: 'idle', supported: true, platform: 'darwin', message: '', savedCount: 0, lastSavedAt: null, sessionStartedAt: null };
const live: RecorderStatus = { ...idle, state: 'recording', sessionStartedAt: '2026-11-16T04:00:00Z' };
const flush = () => act(async () => {});
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const onRecordsChanged = vi.fn();
function Controls() {
  const recorder = useForegroundRecorder(true, onRecordsChanged);
  return <><RecorderButton recorder={recorder} /><RecorderStatusLine recorder={recorder} timezone="Asia/Shanghai" />
    <CapturePreferences recorder={recorder}/><RecorderFeedback recorder={recorder} /></>;
}
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); onRecordsChanged.mockClear();
  window.history.replaceState(null, '', '/');
});

test('accepts secure-input health and distinguishes it from idle and an unreadable app', async () => {
  vi.stubGlobal('fetch', async () => Response.json({...live,
    captureHealth:{kind:'unavailable',reason:'secure-input',since:live.sessionStartedAt,lastContentAt:null}}));
  render(<Controls/>); await flush();
  expect(screen.getByText('安全输入期间暂停读取屏幕')).toBeVisible();
  expect(screen.getByRole('button',{name:'停止记录'})).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('the navigation indicator distinguishes a stopped recorder, limited capture and a failed status read', async () => {
  let snapshot: RecorderStatus = idle;
  let disconnected = false;
  vi.stubGlobal('fetch', async () => {
    if (disconnected) throw new TypeError('offline');
    return Response.json(snapshot);
  });
  const inspect = vi.fn();
  function Indicator() {
    const recorder = useForegroundRecorder(true, onRecordsChanged);
    return <RecorderIndicator recorder={recorder} onInspect={inspect}/>;
  }
  render(<Indicator/>); await flush();
  const badge = screen.getByRole('button', {name:'未在记录，查看记录控制'});
  fireEvent.click(badge); expect(inspect).toHaveBeenCalledOnce();
  const refresh = () => act(async () => { fireEvent(window, new Event('focus')); });
  snapshot = {...live, captureHealth:{kind:'unavailable',reason:'secure-input',since:live.sessionStartedAt!,lastContentAt:null}};
  await refresh();
  expect(badge).toHaveTextContent('安全输入期间暂停读取屏幕');
  expect(badge).toHaveAttribute('data-tone','warning');
  disconnected = true; await refresh();
  expect(badge).toHaveTextContent('记录状态待确认');
  disconnected = false;
  snapshot = {...live,captureHealth:{kind:'content',since:live.sessionStartedAt!,lastContentAt:live.sessionStartedAt}};
  await refresh();
  expect(badge).toHaveTextContent('等待首条屏幕记录');
  expect(badge).not.toHaveAttribute('data-tone','live');
  snapshot = {...snapshot,captureHealth:{...snapshot.captureHealth!,frameArea:'edge'}};
  await refresh();
  expect(badge).toHaveTextContent('只截到窗口边缘');
  expect(badge).toHaveAttribute('data-tone','warning');
  snapshot = {...snapshot,savedCount:1,lastSavedAt:live.sessionStartedAt,observedAt:live.sessionStartedAt,
    captureHealth:{...snapshot.captureHealth!,frameArea:'crop'}};
  await refresh();
  expect(badge).toHaveTextContent('屏幕记录中');
  expect(badge).toHaveAttribute('data-tone','live');
});

test('changes a single app rule in place, keeps failed input and reports app-only capture separately', async () => {
  let status: RecorderStatus = {...live, captureRules:[{app:'微信',mode:'time-only'}],
    captureHealth:{kind:'app-only',app:'微信',reason:'policy',since:live.sessionStartedAt!,lastContentAt:null}};
  let fail = true;
  const actions: unknown[] = [];
  vi.stubGlobal('fetch', async (_path:string, options:RequestInit) => {
    if (options.method === 'POST') {
      const input = JSON.parse(String(options.body)); actions.push(input);
      if (fail) return Response.json({error:'偏好暂未保存'},{status:500});
      status = {...status,captureRules:[...status.captureRules!.filter(r=>r.app !== input.app),{app:input.app,mode:input.mode}]};
    }
    return Response.json(status);
  });
  render(<Controls/>); await flush();
  expect(screen.getByText('仅记前台时长')).toBeVisible();
  fireEvent.click(screen.getByText('按应用设置前台记录'));
  const app = screen.getByLabelText('应用名称');
  fireEvent.change(app,{target:{value:'Notes'}});
  await click('保存设置');
  expect(screen.getByRole('alert')).toHaveTextContent('偏好暂未保存');
  expect(app).toHaveValue('Notes');
  fail = false;
  await click('保存设置');
  expect(app).toHaveValue('');
  expect(screen.getByLabelText('Notes 的记录方式')).toHaveValue('time-only');
  await act(async () => {fireEvent.change(screen.getByLabelText('微信 的记录方式'),{target:{value:'skip'}});});
  expect(actions.at(-1)).toEqual({action:'set-capture-mode',app:'微信',mode:'skip'});
  expect(screen.getByLabelText('Notes 的记录方式')).toHaveValue('time-only');
});

test('a single button starts and stops the native session and status polling observes system-menu stops', async () => {
  vi.useFakeTimers();
  let status = idle;
  const actions: unknown[] = [];
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    expect(path).toBe('/api/v1/recorder');
    if (options.method === 'POST') {
      const body = JSON.parse(options.body as string);
      actions.push(body); status = body.action === 'start' ? live : idle;
    }
    return Response.json(status);
  });
  render(<Controls />); await flush();
  expect(actions).toEqual([]);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  await click('开始记录');
  expect(screen.getByText('记录中')).toBeVisible();
  await click('停止记录');
  expect(screen.getByText('待机')).toBeVisible();
  await click('开始记录');
  status = { ...live, savedCount: 2, lastSavedAt: '2026-11-16T04:02:00Z' };
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.getByText('本次已存画面/阅读记录 2 条')).toBeVisible();
  expect(onRecordsChanged).toHaveBeenCalledOnce();
  status = { ...status, state: 'idle', message: '已从系统菜单停止。' };
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.getByRole('button', { name: '开始记录' })).toBeEnabled();
  expect(screen.getByText('已从系统菜单停止。')).toBeVisible();
  expect(actions).toEqual([{ action: 'start' }, { action: 'stop' }, { action: 'start' }]);
});

test('late reads and duplicate clicks cannot replace or repeat a start command', async () => {
  let resolveStale!: (snapshot: Response) => void;
  let resolveStart!: (snapshot: Response) => void;
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json(idle))
    .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { resolveStart = resolve; }))
    .mockImplementation(async () => Response.json(live));
  vi.stubGlobal('fetch', request);
  render(<Controls />); await flush();
  fireEvent(window, new Event('focus'));
  const start = screen.getByRole('button', { name: '开始记录' });
  fireEvent.click(start); fireEvent.click(start);
  expect(start).toBeDisabled();
  await act(async () => { resolveStart(Response.json(live)); });
  await act(async () => { resolveStale(Response.json(idle)); });
  expect(screen.getByText('记录中')).toBeVisible();
  expect(request.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});

test('shows permission failures, unavailable platforms and malformed service responses without inventing a running session', async () => {
  const failure = '请在系统设置中允许 FocusDesk 录制屏幕，再点开始记录。';
  let status: unknown = {};
  vi.stubGlobal('fetch', async (_path: string, options: RequestInit) => {
    if (options.method === 'POST') status = { ...idle, state: 'error', message: failure };
    return Response.json(status);
  });
  render(<Controls />); await flush();
  expect(screen.getByRole('alert')).toHaveTextContent('记录状态无法读取');
  status = { ...idle, platform: 'linux', supported: false, state: 'unavailable', message: '此桌面暂不支持自动记录。' };
  await click('重新读取状态');
  expect(screen.getByText('此桌面暂不支持自动记录。')).toBeVisible();
  expect(screen.getByRole('button', { name: '开始记录' })).toBeDisabled();
  status = idle;
  await act(async () => { fireEvent(window, new Event('focus')); });
  await click('开始记录');
  expect(screen.getByRole('alert')).toHaveTextContent(failure);
  expect(screen.getByRole('button', { name: '开始记录' })).toBeEnabled();
  expect(screen.queryByText('记录中')).not.toBeInTheDocument();
});

test('a direct record link restores the running indicator, reloads the timeline and other views when records arrive, and pages older records', async () => {
  let status = live;
  const fallback: ScreenCheckpoint = { id: 'fallback', source: 'automatic', taskId: null, summary: 'Safari · 课程讲义', nextStep: '',
    appName: 'Safari', pageTitle: '课程讲义', detailSource: 'window-title', capturedAt: '2026-11-16T04:00:30Z', progress: null };
  const manual: ScreenCheckpoint = { id: 'older', taskId: 'old', capturedAt: '2026-11-15T04:00:30Z', summary: '早期手动记录', nextStep: '', progress: null };
  const analyzed = { ...fallback, id: 'model', pageTitle: '研究笔记', detailSource: undefined, summary: '整理第二章的问题。' };
  let records: ScreenCheckpoint[] = [fallback];
  const data = parseDailyOverview(today);
  const routes: string[] = [];
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    routes.push(url);
    if (url === '/api/v1/recorder') { expect(options?.method).not.toBe('POST'); return Response.json(status); }
    if (url.startsWith('/api/v1/checkpoints')) return Response.json(url.endsWith('?limit=24') ? { records: [...records, manual] } : { records, hasMore: true });
    if (url === '/api/v1/project-progress') return Response.json({ config: { revision: 'one', plans: [], pinned: null }, statuses: [] });
    if (url.startsWith('/api/v1/focus-review')) return Response.json({ date: data.date, today: data.date, timezone: data.timezone,
      trackingSince: fallback.capturedAt, partial: false, totalSeconds: 0, sessions: [], observations: [], summary: '当日记录', suggestion: null, experiment: null, previousExperimentDate: null });
    throw new Error(url);
  });
  window.history.replaceState(null, '', '/#record');
  render(<App source={{ kind: 'http', localWorkspace: true, read: async () => data }} />); await flush();
  expect(screen.getByRole('button', {name:'已开启，等待画面状态，查看记录控制'})).toBeVisible();
  expect(screen.getByRole('region', { name: /^Task Details/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: '屏幕记录' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '今天任务' })).not.toBeInTheDocument();
  const timeline = screen.getByRole('region', { name: 'Recording Timeline' });
  expect(within(timeline).getByRole('heading', { name: '课程讲义' })).toBeVisible();
  expect(within(timeline).getByText('来自窗口标题')).toBeVisible();
  expect(within(timeline).queryByText('Safari · 课程讲义')).not.toBeInTheDocument();
  expect(document.querySelector('.checkpoint-manual')).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('查看更早的记录'));
  await click('显示更早的记录');
  expect(within(timeline).getByText('早期手动记录')).toBeVisible();
  expect(within(timeline).getByText('手动确认')).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Daily Review' })); });
  const reviewsBefore = routes.filter(path => new URL(path, 'http://local').pathname === '/api/v1/focus-review').length;
  const progressBefore = routes.filter(path => path === '/api/v1/project-progress').length;
  records = [analyzed, ...records];
  status = { ...live, savedCount: 2, lastSavedAt: analyzed.capturedAt };
  await act(async () => { fireEvent(window, new Event('focus')); });
  expect(routes.filter(path => new URL(path, 'http://local').pathname === '/api/v1/focus-review').length).toBeGreaterThan(reviewsBefore);
  expect(routes.filter(path => path === '/api/v1/project-progress').length).toBeGreaterThan(progressBefore);
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Workspace' })); });
  expect(within(timeline).getByRole('heading', { name: '研究笔记' })).toBeVisible();
  expect(within(timeline).getByText('整理第二章的问题。')).toBeVisible();

  status = { ...status, state: 'idle' };
  await act(async () => { fireEvent(window, new Event('focus')); });
  expect(screen.getByRole('button', {name:'未在记录，查看记录控制'})).toBeVisible();
});

test('shows a temporary retry in the working recorder after a native frame times out',async()=>{
  vi.stubGlobal('fetch', vi.fn(async()=>Response.json({...live, mode:'screen',
    captureHealth:{kind:'unavailable',reason:'window-timeout',since:live.sessionStartedAt,lastContentAt:null}})));
  render(<Controls/>);
  expect(await screen.findByText(/刚才的窗口读取超时，正在重试/)).toBeVisible();
});


const syntheticDate = '2026-12-01';
const syntheticNow = Date.parse(syntheticDate + 'T05:00:00Z');
const currentStatus:RecorderStatus = {...live, sessionStartedAt:syntheticDate + 'T04:00:00Z'};
const currentRun:AiSession = {appName:'Codex', runId:'synthetic-run', title:'合成运行', state:'finished',
  from:syntheticDate + 'T04:10:00Z', to:syntheticDate + 'T04:12:00Z'};
function syntheticReview(aiSessions:AiSession[] = [currentRun]):FocusReview {
  return {date:syntheticDate,today:syntheticDate,timezone:'Asia/Shanghai',trackingSince:currentStatus.sessionStartedAt!,
    partial:false,totalSeconds:0,sessions:[],observations:[],aiSessions,summary:'',suggestion:null,experiment:null,previousExperimentDate:null};
}

test('distinguishes a recent running signal from a finished or stale source and keeps a separate readable conversation',()=>{
  const running: AiSession={...currentRun,runId:'run-live',state:'running',from:syntheticDate+'T04:05:00Z',to:syntheticDate+'T04:59:58Z'};
  const laterStart={...currentRun,runId:'finished',from:syntheticDate+'T04:50:00Z',to:syntheticDate+'T04:51:00Z'};
  const material=syntheticReview([running,laterStart]);
  expect(currentRecorderAi(material,currentStatus,syntheticNow)?.session.runId).toBe('run-live');
  expect(currentRecorderAi(material,currentStatus,syntheticNow)?.recent?.to).toBe(running.to);
  expect(currentRecorderAi(material,currentStatus,syntheticNow+33_000)?.recent).toBeUndefined();
  const saved={...laterStart,conversationId:'other',userExcerpt:'核对样品的编号。'};
  const both=currentRecorderAi(syntheticReview([running,saved]),currentStatus,syntheticNow);
  expect(both?.session.runId).toBe(saved.runId);expect(both?.readable).toBe(true);
  expect(both?.recent?.runId).toBe(running.runId);
  expect(currentRecorderAi({...material,aiUnavailable:true},currentStatus,syntheticNow)).toBeNull();
  expect(currentRecorderAi(syntheticReview([{...running,to:syntheticDate+'T05:01:00Z'}]),currentStatus,syntheticNow)).toBeNull();
});

test('only offers current-day current-session evidence, never derives a conversation or a task count from run segments',()=>{
  const review = syntheticReview(Array.from({length:6},()=>({...currentRun})));
  expect(currentRecorderAi(review,currentStatus,syntheticNow)?.readable).toBe(false);
  const old = {...currentRun,from:syntheticDate+'T03:00:00Z',to:syntheticDate+'T03:10:00Z'};
  expect(currentRecorderAi(syntheticReview([old]),currentStatus,syntheticNow)).toBeNull();
  expect(currentRecorderAi(review,{...currentStatus,state:'idle'},syntheticNow)).toBeNull();
  expect(currentRecorderAi(review,{...currentStatus,sessionStartedAt:null},syntheticNow)).toBeNull();
  expect(currentRecorderAi({...review,aiUnavailable:true},currentStatus,syntheticNow)).toBeNull();
  expect(currentRecorderAi({...review,date:'2026-11-30'},currentStatus,syntheticNow)).toBeNull();
  expect(currentRecorderAi(review,currentStatus,syntheticNow+86_400_000)).toBeNull();
  expect(currentRecorderAi(syntheticReview([{...currentRun,conversationId:'chat',title:'2026-12-01 12:10:00'}]),currentStatus,syntheticNow)?.readable).toBe(false);
  expect(currentRecorderAi(syntheticReview([{...currentRun,conversationId:'chat',userExcerpt:'如何核对合成文档的卷号？'}]),currentStatus,syntheticNow)?.readable).toBe(true);
  expect(currentRecorderAi(syntheticReview([{...currentRun,conversationId:'chat',assistantExcerpt:'是'}]),currentStatus,syntheticNow)?.readable).toBe(true);
  expect(currentRecorderAi(syntheticReview([{...currentRun,conversationId:'chat',assistantExcerpt:'  '}]),currentStatus,syntheticNow)?.readable).toBe(false);
  expect(currentRecorderAi(syntheticReview([{...currentRun,to:syntheticDate+'T05:01:00Z'}]),currentStatus,syntheticNow)).toBeNull();
  const midnight = '2026-11-30T16:00:00Z';
  expect(currentRecorderAi(syntheticReview([{...currentRun,from:'2026-11-30T15:59:00Z',to:midnight}]),{...currentStatus,sessionStartedAt:'2026-11-30T15:00:00Z'},syntheticNow)).toBeNull();
  expect(currentRecorderAi(syntheticReview([{...currentRun,from:midnight,to:'2026-11-30T16:01:00Z'}]),{...currentStatus,sessionStartedAt:midnight},syntheticNow)).not.toBeNull();
});

test('the recorder sends the user to the original excerpt even after another worker inherits its text',()=>{
  const owner='codex-'+'a'.repeat(24);
  const original={...currentRun,runId:owner,conversationTurnId:owner,conversationId:'test',assistantExcerpt:'先核对第三行。'};
  const worker={...original,runId:'codex-'+'b'.repeat(24),from:syntheticDate+'T04:45:00Z',to:syntheticDate+'T04:46:00Z'};
  const entry=currentRecorderAi(syntheticReview([original,worker]),currentStatus,syntheticNow);
  expect(entry?.readable).toBe(true);
  expect(entry?.session.runId).toBe(owner);
  const onlyWorker=currentRecorderAi(syntheticReview([worker]),currentStatus,syntheticNow);
  expect(onlyWorker?.readable).toBe(false);
  expect(onlyWorker?.session.assistantExcerpt).toBeUndefined();
});

function recorderWorkspace(read:()=>FocusReview|Promise<Response>, status:()=>RecorderStatus = ()=>currentStatus, overviewOverrides:Partial<DailyOverview>={}) {
  const routes:string[] = [];
  vi.stubGlobal('fetch',async(url:string,options?:RequestInit)=>{
    routes.push(url);
    expect(options?.method).not.toBe('POST');
    if(url==='/api/v1/recorder')return Response.json(status());
    if(new URL(url,'http://local').pathname==='/api/v1/focus-review') {
      const value=await read();return value instanceof Response ? value : Response.json(value);
    }
    if(url.startsWith('/api/v1/checkpoints'))return Response.json({records:[],hasMore:false});
    if(url==='/api/v1/project-progress')return Response.json({config:{revision:'synthetic',plans:[],pinned:null},statuses:[]});
    throw new Error(url);
  });
  const overview={...parseDailyOverview(today),date:syntheticDate,timezone:'Asia/Shanghai',tasks:[],...overviewOverrides};
  render(<App source={{kind:'http',localWorkspace:true,read:async()=>overview}}/>);
  return routes;
}

test('a single recorder click reveals real conversation excerpts and Escape returns keyboard focus, with no additional review request',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  const run={...currentRun,conversationId:'synthetic-chat',conversationTurnId:'synthetic-turn',
    userExcerpt:'请核对合成参考文献的卷号。',assistantExcerpt:'合成卷号应为十四，请对照原文。'};
  const earlier={...run,runId:'earlier-run',conversationTurnId:'earlier-turn',from:syntheticDate+'T04:01:00Z',to:syntheticDate+'T04:03:00Z',userExcerpt:'合成第一轮的提问。'};
  const routes=recorderWorkspace(()=>syntheticReview([earlier,run,{...run}]));await flush();
  const entry=screen.getByRole('button',{name:'查看今日 AI 对话摘录'});
  expect(screen.getByText('本次已存画面/阅读记录 0 条')).toBeVisible();
  expect(screen.queryByText('本次已记 0 条')).toBeNull();
  const count=routes.filter(url=>url==='/api/v1/focus-review').length;
  fireEvent.click(entry);
  const heading=screen.getByRole('heading',{name:'Codex · 对话摘录 · 查看第 2 轮'});
  expect(heading).toHaveFocus();
  expect(entry).toHaveClass('recorder-ai-entry');
  const detail=heading.closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText('本轮记录时间 12:10:00–12:12:00。以下是这轮已记录的内容。')).toBeVisible();
  expect(within(detail).queryByText(/对话跨度|12:01:00|1 轮对话/)).toBeNull();
  expect(within(detail).queryByText(earlier.userExcerpt)).toBeNull();
  expect(within(detail).getByText(run.userExcerpt)).toBeVisible();expect(within(detail).getByText(run.assistantExcerpt)).toBeVisible();
  expect(routes.filter(url=>url==='/api/v1/focus-review')).toHaveLength(count);
  fireEvent.keyDown(detail,{key:'Escape'});expect(entry).toHaveFocus();expect(screen.queryByRole('heading',{name:'Codex · 对话摘录 · 查看第 2 轮'})).toBeNull();
  fireEvent.click(entry);expect(screen.getByRole('heading',{name:'Codex · 对话摘录 · 查看第 2 轮'})).toHaveFocus();
});

test('a recorder run-only entry reveals actual run details without claiming a conversation or completed task',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  recorderWorkspace(()=>syntheticReview([...Array.from({length:6},()=>({...currentRun,conversationId:'time-only'})),
    {...currentRun,conversationId:'time-only',from:syntheticDate+'T04:50:00Z',to:syntheticDate+'T04:51:00Z'}]));await flush();
  expect(screen.queryByRole('button',{name:'查看今日 AI 对话摘录'})).toBeNull();
  const entry=screen.getByRole('button',{name:'查看今日 AI 运行记录'});expect(entry).toHaveClass('recorder-ai-entry');
  expect(screen.getByText('等待画面或阅读记录')).toBeVisible();
  fireEvent.click(screen.getByText('Recording Timeline',{selector:'strong'}));
  expect(screen.getByText('正在等待第一条画面或阅读记录。')).toBeVisible();
  expect(screen.queryByText('正在等待记录')).toBeNull();
  fireEvent.click(entry);
  const heading=screen.getByRole('heading',{name:'Codex · AI 运行记录'});expect(heading).toHaveFocus();
  const detail=heading.closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText(/AI 运行 1 分 · 已结束/)).toBeVisible();
  expect(within(detail).getByText('12:50:00–12:51:00')).toBeVisible();
  expect(within(detail).getByText(/暂无可回看的消息摘录，不能据此判断完成了什么任务/)).toBeVisible();
  expect(within(detail).queryByText(/轮对话/)).toBeNull();expect(screen.queryByText(/(?:^|\D)6\s*(?:项|个)任务/)).toBeNull();
});

test('loading, failed review or lost recorder connection does not reuse a stale AI entry',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  let resolve!:(response:Response)=>void;let ready=false,failedReview=false,failedRecorder=false;
  recorderWorkspace(()=>{
    if(!ready)return new Promise<Response>(done=>resolve=done);
    if(failedReview)return Promise.resolve(Response.json({error:'合成读取失败'},{status:503}));
    return syntheticReview();
  },()=>{if(failedRecorder)throw new TypeError('offline');return currentStatus;});await flush();
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();
  ready=true;await act(async()=>resolve(Response.json(syntheticReview())));
  expect(screen.getByRole('button',{name:'查看今日 AI 运行记录'})).toBeVisible();
  failedReview=true;await act(async()=>fireEvent(window,new Event('focus')));
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();
  failedReview=false;await act(async()=>fireEvent(window,new Event('focus')));
  expect(screen.getByRole('button',{name:'查看今日 AI 运行记录'})).toBeVisible();
  failedRecorder=true;await act(async()=>fireEvent(window,new Event('focus')));
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();
});


test('does not offer local AI evidence for an alternate overview endpoint',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  const fetcher=vi.fn(async()=>Response.json({...parseDailyOverview(today),date:syntheticDate}));
  const localFetch=vi.fn();vi.stubGlobal('fetch',localFetch);
  const source=createHttpSource({baseUrl:'/alternate',pageOrigin:window.location.origin,fetcher});
  expect(source.localWorkspace).toBe(false);
  render(<App source={source}/>);await flush();
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();expect(localFetch).not.toHaveBeenCalled();
});

test('labels the last saved checkpoint as a record, without claiming a screenshot file',async()=>{
  vi.stubGlobal('fetch',async()=>Response.json({...live,savedCount:1,lastSavedAt:'2026-11-16T04:02:00Z'}));
  render(<Controls/>);await flush();
  expect(screen.getByText('本次已存画面/阅读记录 1 条')).toBeVisible();
  expect(screen.getByText(/上次保存画面\/阅读记录/)).toHaveTextContent('12:02');
  expect(screen.queryByText(/已存.*截图|上次保存截图/)).toBeNull();
});

test('updates an already open run when the same segment finishes and later gains sourced excerpts',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  let run:AiSession={...currentRun,state:'running'};
  recorderWorkspace(()=>syntheticReview([run]));await flush();
  fireEvent.click(screen.getByRole('button',{name:'查看今日 AI 运行记录'}));
  let detail=screen.getByRole('heading',{name:'Codex · AI 运行记录'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText(/AI 运行 2 分 · 进行中/)).toBeVisible();
  run={...run,to:syntheticDate+'T04:15:00Z',state:'finished'};
  await act(async()=>fireEvent(window,new Event('focus')));
  detail=screen.getByRole('heading',{name:'Codex · AI 运行记录'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText(/AI 运行 5 分 · 已结束/)).toBeVisible();
  expect(within(detail).queryByText(/进行中/)).toBeNull();
  run={...run,conversationId:'late-chat',conversationTurnId:'late-turn',userExcerpt:'合成问题：核对当前卷号。',assistantExcerpt:'合成答复：卷号十四。'};
  await act(async()=>fireEvent(window,new Event('focus')));
  detail=screen.getByRole('heading',{name:'Codex · 对话摘录 · 查看第 1 轮'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText(run.userExcerpt!)).toBeVisible();expect(within(detail).getByText(run.assistantExcerpt!)).toBeVisible();
  expect(within(detail).queryByText(/暂无可回看的消息摘录/)).toBeNull();
});

test('marks an open run status as unconfirmed on connection loss, then uses the recovered state',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  let run:AiSession={...currentRun,state:'running'};let failed=false;
  recorderWorkspace(()=>syntheticReview([run]),()=>{if(failed)throw new TypeError('offline');return currentStatus;});await flush();
  fireEvent.click(screen.getByRole('button',{name:'查看今日 AI 运行记录'}));
  failed=true;await act(async()=>fireEvent(window,new Event('focus')));
  let detail=screen.getByRole('heading',{name:'Codex · AI 运行记录'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText('最新状态待确认，以下保留上次读到的记录。')).toBeVisible();
  expect(within(detail).queryByText(/进行中/)).toBeNull();
  run={...run,state:'finished'};failed=false;await act(async()=>fireEvent(window,new Event('focus')));
  detail=screen.getByRole('heading',{name:'Codex · AI 运行记录'}).closest('.activity-details') as HTMLElement;
  expect(within(detail).getByText(/AI 运行 2 分 · 已结束/)).toBeVisible();expect(within(detail).queryByText(/状态待确认/)).toBeNull();
});


test('opens current AI evidence even when the task snapshot date is old, but never labels an expired review as today',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(syntheticNow);
  const run={...currentRun,conversationId:'current-chat',conversationTurnId:'current-turn',userExcerpt:'今天的合成问题。',assistantExcerpt:'今天的合成答复。'};
  let review=syntheticReview([run]);let firstRead=true,failed=false;let release!:(response:Response)=>void;
  const tasks=structuredClone(parseDailyOverview(today).tasks);const original=structuredClone(tasks);
  recorderWorkspace(()=>{
    if(firstRead){firstRead=false;return new Promise<Response>(resolve=>release=resolve);}
    if(failed)return Promise.resolve(Response.json({error:'合成读取失败'},{status:503}));
    return review;
  },()=>currentStatus,{date:'2026-11-13',tasks});await flush();
  expect(document.querySelector('.desk-date time')).toHaveAttribute('datetime',syntheticDate);
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();
  fireEvent.click(screen.getByText('数据来源与版本'));
  expect(screen.getByText(/任务清单日期：/)).toHaveTextContent('2026-11-13 · Asia/Shanghai');
  expect(screen.queryByText(/工作台日期取自任务文件/)).toBeNull();
  await act(async()=>release(Response.json(review)));
  expect(within(screen.getByRole('region',{name:'Today’s Tasks'})).getByText(tasks[0].title,{selector:'.task-title'})).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:'查看今日 AI 对话摘录'}));
  const heading=screen.getByRole('heading',{name:'Codex · 对话摘录 · 查看第 1 轮'});
  expect(heading).toHaveFocus();expect(within(heading.closest('.activity-details') as HTMLElement).getByText(run.assistantExcerpt)).toBeVisible();
  expect(tasks).toEqual(original);
  failed=true;await act(async()=>fireEvent(window,new Event('focus')));
  expect(document.querySelector('.desk-date time')).toHaveAttribute('datetime',syntheticDate);
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();
  failed=false;review={...review,date:'2026-11-13',today:'2026-11-13'};
  await act(async()=>fireEvent(window,new Event('focus')));
  expect(screen.queryByRole('button',{name:/查看今日 AI/})).toBeNull();
  expect(document.querySelector('.desk-date time')).toHaveAttribute('datetime',syntheticDate);
  vi.setSystemTime(Date.parse('2026-12-01T16:01:00Z'));
  await act(async()=>fireEvent(window,new Event('focus')));
  expect(document.querySelector('.desk-date time')).toHaveAttribute('datetime','2026-12-02');
  expect(tasks).toEqual(original);
});

test('shows pending storage as a warning with zero saved records and keeps the normal capture indicator clear',async()=>{
  const message='1 条原始记录留在内存待写，尚未计为已保存。';
  vi.stubGlobal('fetch',async()=>Response.json({...live,pendingWrites:1,message,captureHealth:{kind:'content',app:'Fixture Editor',since:live.sessionStartedAt,lastContentAt:live.sessionStartedAt}}));
  function Pending(){const recorder=useForegroundRecorder(true,onRecordsChanged);return <><RecorderIndicator recorder={recorder} onInspect={()=>{}}/><RecorderStatusLine recorder={recorder} timezone="UTC"/><RecorderFeedback recorder={recorder}/></>;}
  render(<Pending/>);await flush();expect(screen.getByRole('button',{name:'记录待写入，查看记录控制'})).toHaveAttribute('data-tone','warning');expect(screen.getByText('本次已存画面/阅读记录 0 条')).toBeVisible();expect(screen.getByText(message)).toBeVisible();expect(screen.queryByRole('button',{name:'屏幕记录中，查看记录控制'})).not.toBeInTheDocument();
});
