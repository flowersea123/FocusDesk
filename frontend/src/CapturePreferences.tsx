import { useId, useState } from 'react';
import { CAPTURE_RULE_LIMIT, captureAppKey, validCaptureApp, type CaptureMode } from '../../contracts/foreground-recorder';
import type { RecorderControls } from './ForegroundRecord';

const modes: Record<CaptureMode, string> = { detail:"Content and time", 'time-only':"Time only", skip:"Skip" };
const options = Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>);

export default function CapturePreferences({recorder}: {recorder: RecorderControls}) {
  const [app, setApp] = useState('');
  const [mode, setMode] = useState<CaptureMode>('time-only');
  const suggestions = useId();
  const rules = recorder.status?.captureRules;
  if (!rules || !recorder.status?.supported) return null;
  const name = app.trim();
  const currentApp = recorder.status.captureHealth?.app;
  const existing = rules.find(rule => captureAppKey(rule.app) === captureAppKey(name));
  const busy = !!recorder.pending || !!recorder.readError;
  const atLimit = !existing && rules.length >= CAPTURE_RULE_LIMIT;
  const canSave = validCaptureApp(name) && !busy && !atLimit && existing?.mode !== mode;
  return <details className="capture-preferences">
    <summary>Recording by app</summary>
    <p>仅记时长会保留应用名称，跳过会省略该应用的前台记录。修改从后续采样生效，AI 对话记录单独处理。</p>
    {rules.map(rule => <label className="capture-rule" key={captureAppKey(rule.app)}>{rule.app}
      <select aria-label={rule.app + " recording mode"} value={rule.mode} disabled={busy}
        onChange={event => void recorder.setCaptureMode(rule.app,event.currentTarget.value as CaptureMode)}>{options}</select>
    </label>)}
    <form onSubmit={async event => {
      event.preventDefault();
      if (canSave && await recorder.setCaptureMode(name,mode)) setApp('');
    }}>
      <label>Application name<input value={app} list={suggestions} disabled={busy} onChange={event=>setApp(event.target.value)} placeholder="e.g. ChatGPT"/></label>
      <datalist id={suggestions}>{currentApp && <option value={currentApp}/>}</datalist>
      <label>Recording mode<select value={mode} disabled={busy} onChange={event=>setMode(event.target.value as CaptureMode)}>{options}</select></label>
      <button type="submit" disabled={!canSave}>Save settings</button>
    </form>
    {atLimit && <p>Limit reached {CAPTURE_RULE_LIMIT} 个应用的上限。把其他自定义应用恢复为详细记录即可腾出位置。</p>}
  </details>;
}
