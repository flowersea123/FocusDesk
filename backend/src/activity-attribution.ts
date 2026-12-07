import { isScreenTextOnly } from '../../contracts/visible-topic.ts';
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import type { AttributionInfo, AttributionTarget } from '../../contracts/activity-attribution.ts';
import type { AiSession } from '../../contracts/focus-review.ts';
import type { ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { paperVisitOwner, type ObservationTask } from './reading-attribution.ts';
import { paperIdKey, paperWindowTitle, recordedPaper } from './arxiv-paper.ts';
import { CheckpointError, CheckpointWriteError } from './checkpoint-store.ts';
import { attributedStudyRecords } from './study-material.ts';

type Choice = { taskId?: string | null };
type Edit = Choice & { keys: string[]; revision?: string; previous?: Choice; automatic?: string; title?: string };
type Automatic = {keys:string[];taskId?:string;title?:string};
export type AttributionState = Map<string, Edit>;
export type AttributionStore = ReturnType<typeof createActivityAttribution>;
const keyFor = (target: AttributionTarget) => target.kind === 'checkpoint'
  ? JSON.stringify(['checkpoint',target.id.toLowerCase()]) : JSON.stringify(['run',target.appName,target.runId]);
const turnKey = (row: AiSession) => row.conversationId && row.conversationTurnId
  ? JSON.stringify(['turn',row.appName,row.conversationId,row.conversationTurnId]) : undefined;
const runKey = (row: AiSession) => keyFor({kind:'ai',appName:row.appName,runId:row.runId});
const validId = (value: unknown) => typeof value === 'string' && /^[\x21-\x7e]{1,64}$/u.test(value);
const validChoice = (value: Choice) => value && typeof value === 'object' &&
  (value.taskId === undefined || value.taskId === null || validId(value.taskId));
function info(edit: Edit): AttributionInfo {
  return {revision:edit.revision!, manual:edit.taskId !== undefined, canUndo:edit.previous !== undefined};
}

export function parseAttributionTarget(input: unknown): AttributionTarget {
  if (input && typeof input === 'object') {
    const raw = input as Partial<{kind:string; id:string; appName:string; runId:string}>;
    if (raw.kind === 'checkpoint' && typeof raw.id === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(raw.id))
      return {kind:'checkpoint',id:raw.id.toLowerCase()};
    if (raw.kind === 'ai' && typeof raw.appName === 'string' && raw.appName.length > 0 && raw.appName.length <= 60 &&
        !/\p{Cc}/u.test(raw.appName) && typeof raw.runId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/u.test(raw.runId))
      return {kind:'ai',appName:raw.appName,runId:raw.runId};
  }
  throw new CheckpointError(400,'请选择已有的活动记录。');
}

export function aiAttributionKeys(target: Extract<AttributionTarget,{kind:'ai'}>, sessions: readonly AiSession[]) {
  const sourceKey = keyFor(target);
  const matches = sessions.filter(row => runKey(row) === sourceKey);
  if (!matches.length) throw new CheckpointError(409,'这轮对话已不在保留的活动记录中。');
  const turns = new Set(matches.map(turnKey).filter((key):key is string => !!key));
  const keys = new Set([sourceKey,...turns]);
  for (const row of sessions) if (turns.has(turnKey(row) ?? '')) keys.add(runKey(row));
  return [...keys];
}

function matchCheckpoints(records:readonly ScreenCheckpoint[], tasks:readonly ObservationTask[]) {
  const paperNames = new Map<string,string>();
  const active = tasks.filter(task => task.status !== 'done');
  for (const row of records) {
    const paper = recordedPaper(row);
    if (paper?.title) paperNames.set(paperIdKey(paper.id),paper.title);
  }
  // Older automatic observations sometimes suggested clicking a control before
  // identifying any task. A later assignment cannot establish that past intent.
  const observations = records.map(row => row.source === 'automatic' && !row.taskId && row.nextStep
    ? {...row,nextStep:''} : row);
  return attributedStudyRecords(observations,tasks).map(row => {
    if (row.taskId || row.source !== 'automatic' || row.activityEvidence?.kind === 'work') return row;
    const paper = recordedPaper(row);
    if (!paper && isScreenTextOnly(row)) return row;
    const identity = paper ? {id:paper.id,title:paperNames.get(paperIdKey(paper.id))} : paperWindowTitle(row);
    const owner = identity && paperVisitOwner(identity,active);
    // A title identifies an opened paper. It supplies no page, minutes spent, or achievement.
    return owner ? {...row,taskId:owner.id} : row;
  });
}

function applyCheckpointEdits(records:readonly ScreenCheckpoint[], edits:AttributionState) {
  return records.map(row => {
    const edit = edits.get(keyFor({kind:'checkpoint',id:row.id}));
    if (!edit) return row;
    const projection = edit.revision ? {...row,attribution:info(edit)} : row;
    // Old caches could assign an owner from the OCR heading alone. Keep explicit corrections and captured owners.
    if (edit.taskId === undefined && !row.taskId && isScreenTextOnly(row)) return projection;
    const owner = edit.taskId !== undefined ? edit.taskId : edit.automatic;
    if (owner === undefined) return projection;
    const value = {...projection, taskId:owner};
    // A percentage calculated against the previous task does not measure the newly selected task.
    if (row.taskId !== owner) {
      value.progress = null;
      if (row.source === 'automatic') value.nextStep = '';
    }
    if (owner && row.activityEvidence?.kind === 'reading' && !row.readingDocument) {
      const reading = row.activityEvidence;
      if (reading.section || reading.position) value.readingDocument = reading.title;
      if (reading.section) value.readingSection = reading.section;
      if (reading.position) value.readingPosition = reading.position;
    }
    if (owner && !value.completedParts?.length && row.activityEvidence?.kind === 'work')
      value.completedParts = row.activityEvidence.completedItems ?? [];
    return value;
  });
}

export function projectCheckpointAttributions(records:readonly ScreenCheckpoint[], tasks:readonly ObservationTask[], edits:AttributionState) {
  return applyCheckpointEdits(matchCheckpoints(records,tasks),edits);
}

/** Apply the user's choice after automatic inference, including an explicit unmatched choice. */
export function projectAiAttributions(sessions: AiSession[], tasks: readonly ObservationTask[], edits: AttributionState) {
  const byRun = new Map<string,Edit>();
  for (const row of sessions) {
    const id = runKey(row);
    const edit = edits.get(id) ?? edits.get(turnKey(row) ?? '');
    if (edit) byRun.set(id, edit);
  }
  return sessions.map(row => {
    const edit = byRun.get(runKey(row));
    if (!edit) return row;
    const value = {...row,...(edit.revision ? {attribution:info(edit)} : {})};
    const owner = edit.taskId !== undefined ? edit.taskId : edit.automatic;
    if (owner === undefined) return value;
    delete value.taskId;
    delete value.taskTitle;
    if (owner) {
      value.taskId = owner;
      value.taskTitle = tasks.find(t => t.id === owner)?.title ?? (owner === edit.automatic ? edit.title : undefined) ?? '已移除的任务';
    }
    return value;
  });
}

export function createActivityAttribution(dataPath: string) {
  const filename = dataPath + '.attribution.json';
  let tail: Promise<void> = Promise.resolve();
  function serial<T>(action:()=>Promise<T>) {
    const result = tail.then(action,action);
    tail = result.then(()=>{},()=>{});
    return result;
  }
  async function read(): Promise<AttributionState> {
    const state: AttributionState = new Map();
    try {
      const raw = JSON.parse(await readFile(filename,'utf8'));
      if (raw.version !== 1 || !Array.isArray(raw.edits)) throw Error();
      for (const edit of raw.edits as Edit[]) {
        if (!validChoice(edit) || (edit.previous !== undefined && !validChoice(edit.previous)) ||
            (edit.revision !== undefined && typeof edit.revision !== 'string') || (edit.automatic !== undefined && !validId(edit.automatic)) ||
            (!edit.revision && !edit.automatic) || !Array.isArray(edit.keys) || !edit.keys.length) throw Error();
        for (const key of edit.keys) {
          if (typeof key !== 'string' || state.has(key)) throw Error();
          state.set(key,edit);
        }
      }
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return state;
      throw new CheckpointError(503,'无法读取手动活动归属。');
    }
  }
  async function persist(state: AttributionState) {
    const tmp = filename+'.'+randomUUID()+'.tmp';
    try {
      const file = await open(tmp,'wx',0o600);
      try { await file.writeFile(JSON.stringify({version:1,edits:[...new Set(state.values())]})); await file.sync(); }
      finally { await file.close(); }
      await rename(tmp,filename);
    } catch(error) { throw new CheckpointWriteError(error); }
    finally { await rm(tmp,{force:true}).catch(()=>{}); }
  }
  function protectedIds(state: AttributionState) {
    const ids = new Set<string>();
    for (const [key,edit] of state) {
      if (edit.taskId === undefined) continue;
      const [kind,id] = JSON.parse(key);
      if (kind === 'checkpoint') ids.add(id);
    }
    return ids;
  }
  return {
    read: () => serial(read),
    remember(candidates: Automatic[]) {
      return serial(async () => {
        const state = await read();
        let changed = false;
        for (const candidate of candidates) {
          const found = new Set(candidate.keys.flatMap(key=>state.has(key) ? [state.get(key)!] : []));
          const [existing] = found;
          if (found.size > 1 || (!existing && !candidate.taskId) || (existing && candidate.keys.every(key=>state.has(key)))) continue;
          const entry:Edit = existing ?? {keys:[],automatic:candidate.taskId, ...(candidate.title ? {title:candidate.title} : {})};
          for (const key of candidate.keys) if (!state.has(key)) {
            entry.keys.push(key); state.set(key,entry); changed = true;
          }
        }
        if (changed) await persist(state);
        return state;
      });
    },
    removeCheckpoint(id:string,remove:()=>Promise<void>) {
      return serial(async () => {
        const state = await read();
        await remove();
        if (state.delete(keyFor({kind:'checkpoint',id:id.toLowerCase()}))) await persist(state);
      });
    },
    protectedCheckpointIds: () => serial(async () => protectedIds(await read())),
    withProtectedCheckpoints<T>(fn: (ids:Set<string>, state:AttributionState)=>Promise<T>) {
      return serial(async () => {
        const state = await read();
        return fn(protectedIds(state),state);
      });
    },
    change(input: Record<string,unknown>, validate: (target:AttributionTarget,taskId?:string|null)=>Promise<string[]>) {
      const target = parseAttributionTarget(input.target);
      const {action,revision,taskId} = input;
      if ((action !== 'assign' && action !== 'undo') || (revision !== null && typeof revision !== 'string') ||
          (action === 'assign' && taskId !== null && !validId(taskId)))
        throw new CheckpointError(400,'归属修改格式无效。');
      return serial(async () => {
        const keys = await validate(target,action === 'assign' ? taskId as string|null : undefined);
        const state = await read();
        const current = keys.map(key => state.get(key)).find(Boolean);
        if ((current?.revision ?? null) !== revision) throw new CheckpointError(409,'这条活动的归属已变更，请刷新后重试。');
        if (action === 'undo' && !current?.previous) throw new CheckpointError(409,'没有可撤销的归属修改。');
        if (action === 'assign' && current && current.taskId === taskId) return info(current);
        const aliases = new Set(keys);
        for (const key of keys) {
          const edit = state.get(key);
          if (!edit) continue;
          if (edit.revision !== current?.revision) throw new CheckpointError(409,'同一轮对话存在不同归属，请刷新后重试。');
          for (const alias of edit.keys) aliases.add(alias);
        }
        const replacement: Edit = {keys:[...aliases],revision:randomUUID(),
          ...(current?.automatic ? {automatic:current.automatic,title:current.title} : {}), ...(action === 'undo'
          ? current!.previous : {taskId:taskId as string|null,previous:current?.taskId === undefined ? {} : {taskId:current.taskId}})};
        for (const key of aliases) state.set(key,replacement);
        await persist(state);
        return info(replacement);
      });
    },
  };
}
export const checkpointAttributionKey = (id:string) => keyFor({kind:'checkpoint',id});

// Legacy raw journals can be backfilled on their first visit. New observations
// should retain the task list from capture even if the next page load is tomorrow.
export async function rememberCapturedCheckpoint(row:ScreenCheckpoint,tasks:readonly ObservationTask[],store:AttributionStore) {
  if (row.source !== 'automatic' || row.taskId) return;
  const [matched] = matchCheckpoints([row],tasks);
  if (matched.taskId) await store.remember([{keys:[checkpointAttributionKey(row.id)],taskId:matched.taskId,
    title:tasks.find(task=>task.id===matched.taskId)?.title}]);
}

/** Old journals may not contain an owner. Freeze only a newly established match, then reuse its stable task ID. */
export async function resolveCheckpointAttributions(records: readonly ScreenCheckpoint[], tasks:readonly ObservationTask[], store?:AttributionStore) {
  const automatic = matchCheckpoints(records,tasks);
  if (!store) return automatic;
  const candidates = automatic.flatMap((row,i) => row.taskId && !records[i].taskId ?
    [{keys:[keyFor({kind:'checkpoint',id:row.id})],taskId:row.taskId,title:tasks.find(t=>t.id===row.taskId)?.title}] : []);
  const state = candidates.length ? await store.remember(candidates) : await store.read();
  return applyCheckpointEdits(automatic,state);
}

export async function resolveAiAttributions(sessions: AiSession[],tasks:readonly ObservationTask[],store?:AttributionStore) {
  if (!store) return sessions;
  // A source can learn the canonical turn identity after the first capture. Join all
  // source run IDs for the turn so an earlier manual correction follows new segments.
  const canonical = new Map<string,string>();
  for (const row of sessions) {
    const turn = turnKey(row);
    if (turn) canonical.set(runKey(row),turn);
  }
  const groups = new Map<string,{keys:Set<string>; taskId?:string; title?:string}>();
  for (const row of sessions) {
    const run = runKey(row), key = canonical.get(run) ?? run;
    const group = groups.get(key) ?? {keys:new Set([key])};
    group.keys.add(run);
    if (row.taskId) { group.taskId = row.taskId; group.title = row.taskTitle; }
    groups.set(key,group);
  }
  const candidates = [...groups.values()].map(group=>({...group,keys:[...group.keys]}));
  return projectAiAttributions(sessions,tasks,candidates.length ? await store.remember(candidates) : await store.read());
}
