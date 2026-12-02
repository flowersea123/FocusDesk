import { useRef, useState } from 'react';
import type { AttributionInfo, AttributionTarget } from '../../contracts/activity-attribution';
import type { Task } from '../../contracts/daily-overview';

type Props = {
  target: AttributionTarget; taskId?: string | null; attribution?: AttributionInfo;
  tasks: readonly Pick<Task,'id'|'title'>[]; onChange: () => void;
};
export default function ActivityAttribution({target,taskId,attribution,tasks,onChange}: Props) {
  const [draft,setDraft] = useState<{taskId:string; revision:string|null} | null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const sending = useRef(false);
  const revision = attribution?.revision ?? null;
  async function save(action:'assign'|'undo') {
    if (sending.current) return;
    sending.current = true; setBusy(true); setError('');
    try {
      const response = await fetch('/api/v1/activity-attribution',{method:'PATCH',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,target,revision:draft ? draft.revision : revision,
          ...(action === 'assign' ? {taskId:draft?.taskId || null} : {})})});
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409) { setDraft(null); onChange(); }
        throw new Error(result.error || '归属修改失败。');
      }
      setDraft(null); onChange();
    } catch (e) { setError(e instanceof Error ? e.message : '无法保存活动归属。'); }
    finally { sending.current = false; setBusy(false); }
  }
  return <div className="activity-attribution">
    {draft ? <>
      <label>归入待办 <select value={draft.taskId} disabled={busy} onChange={e=>setDraft({...draft,taskId:e.target.value})}>
        <option value="">不关联任务</option>
        {tasks.map(task=><option key={task.id} value={task.id}>{task.title}</option>)}
      </select></label>
      <button type="button" disabled={busy} onClick={()=>void save('assign')}>保存归属</button>
      <button type="button" disabled={busy} onClick={()=>{setDraft(null);setError('');}}>取消</button>
    </> : <>
      {attribution?.manual && <small>{taskId ? '手动归属' : '已手动取消归属'}</small>}
      <button type="button" disabled={busy} onClick={()=>{setError('');setDraft({taskId:tasks.some(t=>t.id===taskId) ? taskId! : '',revision});}}>更正归属</button>
      {attribution?.canUndo && <button type="button" disabled={busy} onClick={()=>void save('undo')}>撤销归属修改</button>}
    </>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
