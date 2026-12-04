import type {CaptureGapReason} from '../../contracts/foreground-recorder';
import type {FocusReview} from '../../contracts/focus-review';
import {formatActivityDuration} from './timeline-scale';

export interface LiveCaptureGap {reason: CaptureGapReason; since: string}

export default function CaptureCoverage({gaps,live,time,hasReader}:{gaps:NonNullable<FocusReview['captureGaps']>;
  live?:LiveCaptureGap; time:(at:string)=>string; hasReader:boolean}) {
  const last = gaps.at(-1);
  if (!last && !live) return null;
  const locked = (live?.reason ?? last?.reason) === 'screen-locked';
  return <aside className="activity-capture-gap" aria-label="Recording gaps">
    <strong>{live ? "Screen recording paused" : "Screen recording was paused"}</strong>
    <p>{live ? <>{time(live.since)} since</> : last && <>{time(last.from)}–{time(last.to)}</>}
      {' · '}{locked ? '系统确认屏幕已锁定，暂停屏幕采样。' : 'macOS 安全输入期间暂停读取屏幕内容。'}
      {hasReader && !locked ? '论文阅读器已单独记录题名和页码。' : 'AI 可独立运行。'}</p>
    {live?.reason === 'secure-input' && <p>安全输入结束后会自动恢复屏幕记录。<a href="/?paper=" target="_blank" rel="noopener">Open arXiv paper in reader</a>可在暂停期间记录页码。</p>}
    {gaps.length > (live ? 0 : 1) && <details>
      <summary>View recording gaps ({gaps.length}）</summary>
      <ul>{gaps.map(gap=><li key={gap.reason+gap.from}>{time(gap.from)}–{time(gap.to)} · {gap.reason==='screen-locked' ? "Screen locked" : "Secure input"} · {formatActivityDuration(gap.seconds)}</li>)}</ul>
    </details>}
  </aside>;
}
