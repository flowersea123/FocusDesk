import { useCallback, useEffect, useRef, useState } from 'react';
import { DISPLAY_MASCOT_RIGHT as mascotRight, DISPLAY_MASCOT_TOP as mascotTop, type DisplaySnapshot } from '../../contracts/display-snapshot';
import { DISPLAY_MASCOTS } from '../../contracts/display-mascots';
import { paintDisplaySnapshot } from './simulator/canvas';
import { SNAPSHOT_ENDPOINT } from './simulator/client';
import { guardRemaining, hasPendingFrame } from './simulator/state';
import { useSimulator, type SnapshotReader } from './simulator/use-simulator';
import dafeiyuBitmap from './assets/dafeiyu-85x57.png';
import dafeiyuPortraitBitmap from './assets/dafeiyu-portrait-53x57.png';
import thinkingBitmap from './assets/thinking-yellow-61x57.png';
import brandMark from './assets/focusdesk-mark.svg';
import './device-simulator.css';

const mascotBitmaps = [
  { id: 'whale', label: "Big Fish", width: 85, url: dafeiyuBitmap },
  { id: 'whale-portrait', label: "Big Fish 2", width: 53, url: dafeiyuPortraitBitmap },
  { id: 'thinking', label: "Thinking Yellow", width: 61, url: thinkingBitmap },
] as const;

const mascotHeight = 57;
const mascotSlotWidth = Math.max(...DISPLAY_MASCOTS.map(mascot => mascot.width));

function timeLabel(time: number | null): string {
  return time === null ? "No records yet" : new Date(time).toLocaleTimeString('zh-CN', { hour12: false });
}

export default function DeviceSimulator({ readSnapshot }: { readSnapshot?: SnapshotReader }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const mascotImage = useRef<HTMLImageElement>(null);
  const [mascotId, setMascotId] = useState('');
  const [scale, setScale] = useState(1);
  const [now, setNow] = useState(Date.now);
  const [exportError, setExportError] = useState<string | null>(null);
  const paint = useCallback((snapshot: DisplaySnapshot) => {
    if (!canvas.current) throw new Error('模拟屏尚未准备完成。');
    paintDisplaySnapshot(canvas.current, snapshot);
  }, []);
  const { state, busy, poll, setMode, setOnline } = useSimulator(paint, readSnapshot);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const pending = hasPendingFrame(state);
  const guard = Math.ceil(guardRemaining(state, now) / 1000);
  const nextRead = Math.max(0, Math.ceil((state.nextPollAt - now) / 1000));
  const status = !state.online ? "Offline simulation · image retained" : state.error ? "Sync issue" : busy ? "Reading Hub…" :
    pending ? "New revision · refresh pending" : state.result === 'unchanged' ? "Revision unchanged" :
      state.displayed ? "Rendered in browser" : "Waiting for first read";
  const transcript = state.displayed?.commands.filter(command => command[0] === 1).map(command => command[5]).join(' ') ?? '';
  const taskOverview = state.displayed?.revision.startsWith('goal-1:tasks4:');
  const mascot = taskOverview ? mascotBitmaps.find(option => option.id === mascotId) : undefined;
  const appliedMascot = taskOverview && state.displayed?.commands.some(command => command[0] === 3);

  async function exportPng() {
    const base = canvas.current;
    if (!base || !state.displayed) return;
    try {
      let output = base;
      const overlay = mascotImage.current;
      if (mascot && overlay) {
        await overlay.decode();
        output = document.createElement('canvas');
        output.width = base.width;
        output.height = base.height;
        const context = output.getContext('2d');
        if (!context) throw new Error('PNG export canvas unavailable');
        context.drawImage(base, 0, 0);
        if (appliedMascot) {
          context.fillStyle = '#fff';
          context.fillRect(output.width - mascotRight - mascotSlotWidth, mascotTop, mascotSlotWidth, mascotHeight);
        }
        context.drawImage(overlay, output.width - mascotRight - mascot.width, mascotTop);
      }
      const link = document.createElement('a');
      link.href = output.toDataURL('image/png');
      link.download = `FocusDesk-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      document.body.appendChild(link); link.click(); link.remove(); setExportError(null);
    } catch { setExportError('PNG 导出失败，请重试或更换浏览器。'); }
  }

  return <div className="app-shell simulator-shell">
    <header className="topbar"><a className="brand" href="/"><img className="simulator-brand-mark" src={brandMark} alt=""/>FocusDesk</a>
      <nav aria-label="Page navigation"><a href="/">Back to workspace</a><a className="nav-current" href="/simulator" aria-current="page">Simulator</a><a href="/connect">Device setup</a></nav>
      <span className="source-badge">Device preview</span></header>
    <main className="simulator-main">
      <div className="page-heading"><h1 lang="en">E-Paper Simulator</h1>
        <a className="simulator-editor-link" href="/" target="_blank" rel="noreferrer">Open workspace ↗</a></div>
      <p className="simulator-intro">在任务面板保存修改，这里会读取 Hub 发给设备的绘图指令，使用同一套字形绘制 400 × 300 像素画面。</p>
      <div className="simulator-notice">这里的成功只代表浏览器已绘制，不是电子纸真机的在线状态或同步回执。</div>

      <section className="simulator-controls" aria-label="Simulator settings">
        <fieldset className="simulator-modes"><legend>Refresh mode</legend><div className="simulator-segmented">
          <button type="button" aria-pressed={state.mode === 'fast'} onClick={() => setMode('fast')}>Quick preview</button>
          <button type="button" aria-pressed={state.mode === 'device'} onClick={() => setMode('device')}>Device timing</button>
        </div><p>{state.mode === 'fast' ? '约每 1 秒读取，无 60 秒刷新保护。用于检查修改，不代表设备时序。' :
          '正常每 30 秒读取；两次刷新尝试完成之间至少 60 秒。失败后逐步延长读取间隔。'}</p></fieldset>
        <div className="simulator-actions">
          <button type="button" className="primary-button" onClick={() => void poll()} disabled={busy || !state.online}>{busy ? "Loading…" : "Read now"}</button>
          <button type="button" className="secondary-button" aria-pressed={!state.online} onClick={() => setOnline(!state.online)}>{state.online ? "Simulate offline" : "Reconnect"}</button>
        </div>
      </section>

      <section className="simulator-screen-card" aria-labelledby="simulator-screen-title">
        <div className="section-heading simulator-screen-heading"><h2 id="simulator-screen-title" lang="en">Device Display</h2>
          <div className="simulator-view-actions"><div className="simulator-segmented" role="group" aria-label="Display scale">
            <button type="button" aria-pressed={scale === 1} onClick={() => setScale(1)}>1×</button>
            <button type="button" aria-pressed={scale === 2} onClick={() => setScale(2)}>2×</button></div>
            <button type="button" className="secondary-button" onClick={() => void exportPng()} disabled={!state.displayed}>Export PNG</button></div></div>
        <div className="simulator-appearance">
          <label>Appearance preview
            <select value={mascotId} disabled={!taskOverview} onChange={event => setMascotId(event.currentTarget.value)}>
              <option value="">Device default</option>
              {mascotBitmaps.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
          </label>
          {state.displayed && !taskOverview && <span>切换到任务总览后可预览形象。</span>}
          {mascot && <span>Simulator only</span>}
        </div>
        <div className="simulator-canvas-scroll"><div className="simulator-canvas-frame" style={{ width: 400 * scale, height: 300 * scale }}>
          <canvas ref={canvas} width={400} height={300} role="img" aria-label="400 × 300 display simulator" aria-describedby="simulator-transcript"
            data-displayed-revision={state.displayed?.revision ?? ''} style={{ width: 400 * scale, height: 300 * scale }} />
          {mascot && appliedMascot && <div className="simulator-mascot-cover" aria-hidden="true"
            style={{ top: mascotTop * scale, right: mascotRight * scale, width: mascotSlotWidth * scale, height: mascotHeight * scale }} />}
          {mascot && <img key={mascot.id} ref={mascotImage} className="simulator-mascot" src={mascot.url} alt=""
            width={mascot.width * scale} height={mascotHeight * scale}
            style={{ right: mascotRight * scale, top: mascotTop * scale }} />}
          {!state.displayed && <div className="simulator-canvas-empty">Waiting for display data</div>}
        </div></div>
        <p id="simulator-transcript" className="sr-only">{[transcript || "Nothing rendered yet", mascot && `形象预览 ${mascot.label}`].filter(Boolean).join(' · ')}</p>
        <div className="simulator-status" role="status"><span className={!state.online || state.error ? 'simulator-status-dot is-paused' : 'simulator-status-dot'} /><strong>{status}</strong></div>
        {state.online && pending && state.mode === 'device' && <p className="simulator-wait">{guard > 0 ? `刷新保护还需约 ${guard} 秒；之后等待下一次成功读取。` : '刷新保护已结束，等待下一次成功读取。'} 立即读取也不会绕过保护。</p>}
        {!state.online && <p className="simulator-wait">已暂停读取。恢复网络后重新获取最新版本，保留已有刷新保护。</p>}
        {state.error && <p className="simulator-error" role="alert">{state.error} {state.displayed ? '保留上次已绘制画面。' : '暂无可显示画面。'}</p>}
        {exportError && <p className="simulator-error" role="alert">{exportError}</p>}
        <div className="simulator-read-times"><span>Last read:{timeLabel(state.receivedAt)}</span><span>Last rendered:{timeLabel(state.displayedAt)}</span>
          <span>{!state.online ? "Automatic reads paused" : busy ? "Requesting data" : `Next read in about ${nextRead} s`}</span></div>
      </section>

      <details className="simulator-details"><summary>Connection details</summary>
        <dl><div><dt>Source URL</dt><dd><code>{window.location.origin}{SNAPSHOT_ENDPOINT}</code></dd></div>
          <div><dt>Last read revision</dt><dd><code>{state.received?.revision ?? "Not read yet"}</code></dd></div>
          <div><dt>Rendered revision</dt><dd><code>{state.displayed?.revision ?? "Not rendered yet"}</code></dd></div>
          <div><dt>Consecutive failures</dt><dd>{state.failures}</dd></div></dl>
        <p>协议、尺寸、指令、字形边界与 4 KiB 内容上限按设备规则校验。错误响应不会清空画面。设备节奏下，失败重试间隔为 30、60、120、240、300 秒；合法但尚不能刷新的新版本等待后续成功读取。</p>
        <p>模拟器不复现物理屏幕的全刷耗时、闪烁、BUSY 信号、供电或 Wi-Fi 射频行为。浏览器在后台时也可能降低更新频率。PNG 始终导出原始 400 × 300 像素。</p>
      </details>
    </main>
  </div>;
}
