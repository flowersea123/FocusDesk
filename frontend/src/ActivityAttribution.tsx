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
      <label>Assign to task <select value={draft.taskId} disabled={busy} onChange={e=>setDraft({...draft,taskId:e.target.value})}>
        <option value="">No linked task</option>
        {tasks.map(task=><option key={task.id} value={task.id}>{task.title}</option>)}
      </select></label>
      <button type="button" disabled={busy} onClick={()=>void save('assign')}>Save assignment</button>
      <button type="button" disabled={busy} onClick={()=>{setDraft(null);setError('');}}>Cancel</button>
    </> : <>
      {attribution?.manual && <small>{taskId ? "Assigned manually" : "Assignment removed"}</small>}
      <button type="button" disabled={busy} onClick={()=>{setError('');setDraft({taskId:tasks.some(t=>t.id===taskId) ? taskId! : '',revision});}}>Edit assignment</button>
      {attribution?.canUndo && <button type="button" disabled={busy} onClick={()=>void save('undo')}>Undo assignment</button>}
    </>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
