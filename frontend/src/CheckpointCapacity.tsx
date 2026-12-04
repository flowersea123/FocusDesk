import { useState } from 'react';
import type { CheckpointHistory } from '../../contracts/screen-checkpoint';
import { checkpointRequest } from './data/checkpoints';
import { workspaceClock } from './data/workspace-clock';

interface Preview {
  key:string;
  count:number;
  firstAt?:string;
  lastAt?:string;
  examples:{at:string; summary:string}[];
}

export function CheckpointCapacity({capacity,timezone,onChange}:{
  capacity:NonNullable<CheckpointHistory['capacity']>; timezone:string|undefined; onChange:()=>void;
}) {
  const [preview,setPreview] = useState<Preview | null>(null);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const remaining = capacity.limit-capacity.used;
  const time = (date:string) => workspaceClock(timezone,true).format(new Date(date));
  async function perform(commit:boolean) {
    if (busy || (commit && !preview?.count)) return;
    setMessage('');
    setBusy(true);
    try {
      if (commit) {
        await checkpointRequest('/api/v1/checkpoints',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({action:'archive',key:preview!.key})});
        setMessage('已归档。历史活动和任务进度仍可查看。');
        setPreview(null);
        onChange();
      } else {
        setPreview(await checkpointRequest<Preview>('/api/v1/checkpoints?archive=preview'));
      }
    } catch(error) {
      setPreview(null);
      setMessage(error instanceof Error ? error.message : '读取归档记录失败。');
    } finally { setBusy(false); }
  }
  return <div className="checkpoint-capacity">
    <p>Remaining capacity {remaining} 条新记录（已用 {capacity.used}/{capacity.limit}）{capacity.archived>0 && " · Archived "+capacity.archived+" records"}</p>
    {remaining<=capacity.limit/5 && <p>达到上限后，新的屏幕记录会暂停保存。归档可腾出记录名额。</p>}
    {!preview && <button type="button" disabled={busy || !capacity.used} onClick={()=>void perform(false)}>Preview archive</button>}
    {preview && <div>
      {preview.count>0 ? <>
        <p>Will archive {preview.count} 条较早的自动记录（{time(preview.firstAt!)} to {time(preview.lastAt!)}）。保留人工记录、已确认的书签、已手动归属的记录及固定任务。</p>
        <ul>{preview.examples.map((item,i)=><li key={i}>{time(item.at)} · {item.summary}</li>)}</ul>
        <button type="button" disabled={busy} onClick={()=>void perform(true)}>Archive these {preview.count} records</button>
      </> : <p>当前没有适合归档的自动记录。</p>}
      <button type="button" disabled={busy} onClick={()=>setPreview(null)}>Close preview</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </div>;
}
