import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { VISIBLE_DESKTOP, desktopExcerptSummary, validActivityEvidence, validScreenVisitId, validArxivPaper, validReadingDocument, validReadingPosition, validReadingSection, type ScreenCheckpoint, type CheckpointHistory } from '../../contracts/screen-checkpoint.ts';
import { attributedStudyRecords, materialWindowTitle } from './study-material.ts';
import type { ObservationTask } from './reading-attribution.ts';

export const CHECKPOINT_LIMIT = 1000;
export const CHECKPOINT_OVERFLOW_CHUNK = 100;
export interface CheckpointRetention {
  protectedIds?:ReadonlySet<string>;
  pinned?:string|null;
  tasks?:readonly ObservationTask[];
  project?:typeof attributedStudyRecords;
}
export class CheckpointError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
/** A failed write is retryable only for transient resource/device conditions, never corrupt reads or permission denial. */
export class CheckpointWriteError extends CheckpointError {
  readonly retryable:boolean;
  constructor(cause:unknown) {
    const code=(cause as NodeJS.ErrnoException)?.code;
    const retryable=!!code && ['ENOSPC','EDQUOT','EBUSY','ETXTBSY','EAGAIN','EMFILE','ENFILE','EIO'].includes(code);
    super(503,retryable ? '本机暂时无法写入记录，请检查磁盘空间或存储设备；原记录仍保留。' : '检查点未能保存，请检查本机文件权限和磁盘后重试。');
    this.retryable=retryable;
  }
}
export class CheckpointCapacityError extends CheckpointError {
  constructor() { super(503, '本机记录暂时未能周转保存，请检查磁盘后重试。原记录仍保留。'); }
}
function inputError(): never { throw new CheckpointError(400, '检查点格式无效，请检查时间、摘要和进度依据。'); }
function text(value: unknown, limit: number, optional = false): string {
  if (typeof value !== 'string' || value.trim().length > limit || (!optional && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) inputError();
  return value.trim();
}
export function checkpointId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)) inputError();
  return value.toLowerCase();
}
function parseRecord(row: Partial<ScreenCheckpoint>): ScreenCheckpoint {
  if (!row || typeof row !== 'object') inputError();
  const id = checkpointId(row.id);
  const source = row.source === undefined ? 'manual' : row.source;
  const appName = row.appName === undefined ? undefined : text(row.appName, 120);
  const pageTitle = row.pageTitle === undefined ? undefined : text(row.pageTitle, 320);
  if (row.paper !== undefined && (source !== 'automatic' || !appName || !validArxivPaper(row.paper))) inputError();
  if (row.paperTitleContradicted !== undefined &&
      (row.paperTitleContradicted !== true || source !== 'automatic' || !appName || row.paper)) inputError();
  const paper = row.paper && { id:row.paper.id.toLowerCase(), view:row.paper.view,
    ...(row.paper.title ? {title:row.paper.title.trim()} : {}),
    ...(row.paper.position ? {position:{page:row.paper.position.page,total:row.paper.position.total}} : {}) };
  const activity = row.activityEvidence;
  if (appName===VISIBLE_DESKTOP && row.sourceScope!=='visible-desktop') inputError();
  if (row.sourceScope!==undefined && (row.sourceScope!=='visible-desktop' || source!=='automatic' || appName!==VISIBLE_DESKTOP ||
      row.taskId!==null || pageTitle || row.screenVisitId || row.paperTitleContradicted || activity?.titleSource!=='fragment-label' ||
      activity.kind!=='reading' || activity.readingSource!=='visible-content' || activity.title!=='画面摘录' || (activity.visibleLines?.length??0)<2 ||
      Object.keys(activity).some(k=>!['kind','title','titleSource','readingSource','visibleLines'].includes(k)))) inputError();
  if (row.screenVisitId !== undefined && (!validScreenVisitId(row.screenVisitId) || source!=='automatic' || !appName ||
      row.taskId!==null || row.paper || row.readingDocument || row.detailSource || activity?.readingSource!=='visible-content')) inputError();
  if (activity !== undefined && (source !== 'automatic' || !appName || row.detailSource || !validActivityEvidence(activity))) inputError();
  if ((activity?.readingSource === 'visible-topic' || activity?.readingSource === 'visible-content' || activity?.workSource) && row.nextStep) inputError();
  if (activity?.readingSource === 'visible-content' && row.taskId != null) inputError();
  if ((activity?.readingSource || activity?.workSource) && (row.progress || row.completedParts?.length || row.readingConfirmed ||
      row.readingDocument || row.readingPosition || row.readingSection || row.paper)) inputError();
  if (activity?.visibleFrames && (!row.screenVisitId || activity.visibleFrames.at(-1)?.capturedAt!==row.capturedAt)) inputError();
  const activityEvidence = activity && {kind:activity.kind, title:activity.title.trim(),
    ...(activity.readingSource ? {readingSource:activity.readingSource} : {}),
    ...(activity.titleSource ? {titleSource:activity.titleSource} : {}),
    ...(activity.visibleLines ? {visibleLines:activity.visibleLines.map(line=>line.trim())} : {}),
    ...(activity.visibleFrames ? {visibleFrames:activity.visibleFrames.map(frame=>({capturedAt:frame.capturedAt,lines:frame.lines.map(line=>line.trim())}))} : {}),
    ...(activity.workSource ? {workSource:activity.workSource} : {}),
    ...(activity.subject ? {subject:activity.subject.trim()} : {}), ...(activity.section ? {section:activity.section.trim()} : {}),
    ...(activity.position ? {position:{page:activity.position.page,total:activity.position.total}} : {}),
    ...(activity.answeredItems ? {answeredItems:[...new Set(activity.answeredItems.map(item => item.trim()))]} : {}),
    ...(activity.completedItems ? {completedItems:[...new Set(activity.completedItems.map(item => item.trim()))]} : {})};
  if (pageTitle && (!appName || [...pageTitle].length > 160 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(pageTitle))) inputError();
  if ((source !== 'manual' && source !== 'automatic') || (appName && (source !== 'automatic' || /\p{Cc}/u.test(appName))) ||
      (source === 'automatic' && !row.taskId && !appName)) inputError();
  if (row.detailSource !== undefined && (row.detailSource !== 'window-title' || !appName || row.nextStep || row.progress ||
    row.readingDocument || row.readingSection || row.readingPosition || row.completedParts?.length ||
    (row.taskId !== null && !materialWindowTitle(pageTitle,appName)))) inputError();
  if (typeof row.capturedAt !== 'string' || !Number.isFinite(Date.parse(row.capturedAt)) ||
      new Date(row.capturedAt).toISOString() !== row.capturedAt) inputError();
  if (row.taskId !== null && (typeof row.taskId !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(row.taskId))) inputError();
  let progress: ScreenCheckpoint['progress'] = null;
  if (row.progress !== null) {
    if (!row.taskId || !row.progress || !Number.isInteger(row.progress.percent) || row.progress.percent < 0 || row.progress.percent > 100) inputError();
    progress = { percent: row.progress.percent, evidence: text(row.progress.evidence, 300) };
  }
  const parts = row.completedParts ?? [];
  if (!Array.isArray(parts) || parts.length > 8) inputError();
  const completedParts = [...new Set(parts.map(part => text(part, 64)))];
  if (source === 'automatic' && !row.taskId && completedParts.length) inputError();
  if (row.readingSection !== undefined && (!row.taskId || !validReadingSection(row.readingSection))) inputError();
  if (row.readingPosition !== undefined && (!row.taskId || !validReadingDocument(row.readingDocument) || !validReadingPosition(row.readingPosition))) inputError();
  if (row.readingDocument !== undefined && ((!row.readingSection && !row.readingPosition) || !validReadingDocument(row.readingDocument))) inputError();
  if (row.readingConfirmed !== undefined && (row.readingConfirmed !== true || (!row.readingSection && !row.activityEvidence?.section))) inputError();
  const summary = text(row.summary, 500);
  return { completedParts, source, ...(appName ? {appName} : {}), ...(pageTitle ? {pageTitle} : {}), ...(paper ? {paper} : {}),
    ...(row.sourceScope ? {sourceScope:row.sourceScope} : {}),
    ...(row.paperTitleContradicted ? {paperTitleContradicted:true} : {}),
    ...(activityEvidence ? {activityEvidence} : {}), ...(row.screenVisitId ? {screenVisitId:row.screenVisitId.toLowerCase()} : {}), ...(row.detailSource ? {detailSource:row.detailSource} : {}),
    ...(row.readingSection ? {readingSection:row.readingSection.trim()} : {}),
    ...(row.readingDocument ? {readingDocument:row.readingDocument.trim()} : {}),
    ...(row.readingPosition ? {readingPosition:{page:row.readingPosition.page,total:row.readingPosition.total}} : {}),
    ...(row.readingConfirmed ? {readingConfirmed:true} : {}), id, capturedAt: row.capturedAt, taskId: row.taskId,
    summary: row.sourceScope && activityEvidence?.visibleLines ? desktopExcerptSummary(activityEvidence.visibleLines) : summary,
    nextStep: text(row.nextStep, 350, true), progress };
}

export function createCheckpointStore(dataPath: string) {
  const filename = dataPath + '.checkpoints.json';
  let tail: Promise<void> = Promise.resolve();
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const pending = tail.then(run, run);
    tail = pending.then(() => {}, () => {});
    return pending;
  }
  type Active = { records: ScreenCheckpoint[]; archives: string[]; overflow:string[] };
  const batchId = /^[0-9a-f]{64}$/;
  function batchFile(key: string, overflow=false) { return filename + (overflow ? '.overflow-' : '.archive-') + key + '.json'; }
  async function readActive(): Promise<Active> {
    try {
      const raw = JSON.parse(await readFile(filename, 'utf8'));
      const archives = raw.archives ?? [], overflow=raw.overflow ?? [];
      if (raw.version !== 1 || !Array.isArray(raw.records) || raw.records.length > CHECKPOINT_LIMIT ||
          !Array.isArray(archives) || archives.some(key => typeof key !== 'string' || !batchId.test(key)) ||
          new Set(archives).size !== archives.length || !Array.isArray(overflow) || overflow.some(key=>typeof key!=='string'||!batchId.test(key)) || new Set(overflow).size!==overflow.length) throw new Error('format');
      return {records:raw.records.map(parseRecord),archives,overflow};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {records:[],archives:[],overflow:[]};
      throw new CheckpointError(503, '无法读取本机检查点。请检查任务数据目录。');
    }
  }
  const cache = new Map<string,{version:string; records:ScreenCheckpoint[]}>();
  async function archived(key: string, overflow=false) {
    try {
      const path = batchFile(key,overflow), info = await stat(path, {bigint:true});
      const version = [info.ino,info.mtimeNs,info.size].join('/');
      const saved = cache.get(path);
      if (saved?.version === version) return saved.records;
      const raw = JSON.parse(await readFile(path,'utf8'));
      if (raw.version !== 1 || !Array.isArray(raw.records) || raw.records.length > (overflow ? CHECKPOINT_OVERFLOW_CHUNK : CHECKPOINT_LIMIT)) throw Error();
      const records:ScreenCheckpoint[] = raw.records.map(parseRecord);
      cache.set(path,{version,records});
      if (cache.size > 12) cache.delete(cache.keys().next().value!);
      return records;
    } catch { throw new CheckpointError(503,'无法读取一批已归档记录，请检查本机数据目录。'); }
  }
  async function read(): Promise<CheckpointHistory> {
    const state = await readActive();
    if (!state.archives.length && !state.overflow.length) return {records:state.records};
    const past = await Promise.all([...state.archives.map(key=>archived(key)),...state.overflow.map(key=>archived(key,true))]);
    return {records:[...past.flat(), ...state.records].sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt))};
  }
  async function write(path: string, data: object) {
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      const file = await open(temp, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({version:1,...data})); await file.sync(); } finally { await file.close(); }
      await rename(temp,path);
    } catch(error) { throw new CheckpointWriteError(error); }
    finally { await rm(temp,{force:true}).catch(()=>{}); }
  }
  function persist(state:Active) {
    return write(filename,{records:state.records,...(state.archives.length ? {archives:state.archives} : {}),...(state.overflow.length ? {overflow:state.overflow} : {})});
  }
  async function location(state:Active, id:string) {
    const active = state.records.findIndex(row=>row.id===id);
    if (active>=0) return {records:state.records,index:active,save:()=>persist(state)};
    for (const [key,overflow] of [...state.archives.map(key=>[key,false] as const),...state.overflow.map(key=>[key,true] as const)]) {
      const records = await archived(key,overflow);
      const index = records.findIndex(row=>row.id===id);
      if (index>=0) {
        const copy = [...records];
        return {records:copy,index,save:()=>write(batchFile(key,overflow),{records:copy})};
      }
    }
  }
  function candidates(state:Active, protectedIds:ReadonlySet<string>, pinned:string|null, tasks:readonly ObservationTask[], project:typeof attributedStudyRecords) {
    const rows = [...state.records].sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt)||a.id.localeCompare(b.id));
    const projected = project(rows,tasks);
    const last = new Map<string,string>();
    for (const row of projected) if (row.taskId) last.set(row.taskId,row.id);
    const eligible = new Set(projected.filter(row=>row.source==='automatic' && !row.readingConfirmed &&
      !protectedIds.has(row.id) && (!row.taskId || (row.taskId!==pinned && last.get(row.taskId)!==row.id))).map(row=>row.id));
    return rows.filter(row=>eligible.has(row.id)).slice(0,100);
  }
  function digest(rows:unknown) {
    return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  }
  return {
    read: () => serial(read),
    history: () => serial(async () => {
      const state=await readActive();
      const past=(await Promise.all(state.archives.map(key=>archived(key)))).flat();
      const overflow=(await Promise.all(state.overflow.map(key=>archived(key,true)))).flat();
      return {records:[...state.records,...past,...overflow],capacity:{used:state.records.length,limit:CHECKPOINT_LIMIT,archived:past.length,...(overflow.length ? {overflow:overflow.length} : {})}};
    }),
    previewArchive: (protectedIds:ReadonlySet<string>, pinned:string|null, tasks:readonly ObservationTask[], project = attributedStudyRecords) => serial(async () => {
      const rows=candidates(await readActive(),protectedIds,pinned,tasks,project);
      return {key:digest(rows),count:rows.length,firstAt:rows[0]?.capturedAt,lastAt:rows.at(-1)?.capturedAt,
        examples:rows.slice(0,3).map(row=>({at:row.capturedAt,summary:row.summary}))};
    }),
    archive: (key:unknown, protectedIds:ReadonlySet<string>, pinned:string|null, tasks:readonly ObservationTask[], project = attributedStudyRecords) => serial(async () => {
      if (typeof key!=='string' || !batchId.test(key)) throw new CheckpointError(400,'请先预览归档记录。');
      const state=await readActive();
      if (state.archives.includes(key)) return;
      const rows=candidates(state,protectedIds,pinned,tasks,project);
      if (!rows.length || key!==digest(rows)) throw new CheckpointError(409,'记录已有变化，请重新预览归档。');
      const ids=new Set(rows.map(row=>row.id));
      // The batch is durable before the atomic switch. A retry after interruption reuses its name.
      await write(batchFile(key),{records:rows});
      await persist({...state,records:state.records.filter(row=>!ids.has(row.id)), archives:[...state.archives,key]});
    }),
    reviewedDocuments(taskId: string) {
      return serial(async () => {
        const { records } = await read();
        return [...new Set(records.flatMap(row => row.taskId === taskId && row.source !== 'automatic' && row.readingDocument ? [row.readingDocument] : []))];
      });
    },
    add(input: ScreenCheckpoint, signal?: AbortSignal, retention:CheckpointRetention = {}) {
      const record = parseRecord(input);
      if (record.readingConfirmed) inputError();
      return serial(async () => {
        signal?.throwIfAborted();
        const state = await readActive();
        const found = await location(state,record.id);
        const existing = found?.records[found.index];
        if (existing) {
          const savedObservation = { ...existing };
          delete savedObservation.readingConfirmed;
          if (JSON.stringify(savedObservation) !== JSON.stringify(record)) throw new CheckpointError(409, '该检查点的内容已变化，请刷新后重试。');
          return;
        }
        if (state.records.length >= CHECKPOINT_LIMIT) {
          const rows=candidates(state,retention.protectedIds ?? new Set(),retention.pinned ?? null,retention.tasks ?? [],retention.project ?? attributedStudyRecords);
          if (rows.length) {
            const key=digest({records:rows,archives:state.archives}),ids=new Set(rows.map(row=>row.id));
            // The old active file remains authoritative until the complete new state commits.
            await write(batchFile(key),{records:rows});
            signal?.throwIfAborted();
            await persist({...state,records:[...state.records.filter(row=>!ids.has(row.id)),record],archives:[...state.archives,key]});
          } else {
            // Protected active rows stay in place. Additional records continue in durable,
            // bounded pages, without turning protection into an unbounded active JSON file.
            const last=state.overflow.at(-1),tail=last ? await archived(last,true) : [];
            signal?.throwIfAborted();
            if (last && tail.length<CHECKPOINT_OVERFLOW_CHUNK) await write(batchFile(last,true),{records:[...tail,record]});
            else {
              const key=digest({record,overflow:state.overflow});
              await write(batchFile(key,true),{records:[record]});
              await persist({...state,overflow:[...state.overflow,key]});
            }
          }
        } else {
          signal?.throwIfAborted();state.records.push(record);await persist(state);
        }
      });
    },
    confirmReading(value: unknown, section: unknown, tasks: readonly ObservationTask[] = [],
      project?: (record:ScreenCheckpoint)=>ScreenCheckpoint) {
      const id = checkpointId(value);
      if (!validReadingSection(section)) inputError();
      return serial(async () => {
        const found = await location(await readActive(),id);
        const original = found?.records[found.index];
        const row = original && (project ? project(original) : attributedStudyRecords([original],tasks)[0]);
        if (!found || !row || !row.taskId || row.readingSection !== section) throw new CheckpointError(409, '阅读书签已变化，请重新载入。');
        if (!row.readingConfirmed) {
          // A derived manual owner lives in its own reversible history. Confirm the
          // evidence without overwriting the record that undo should recover.
          const saved = row.attribution?.manual ? original! : row;
          const {attribution: ignored, ...raw} = saved;
          found.records[found.index] = {...raw, readingConfirmed:true};
          await found.save();
        }
      });
    },
    remove(value: unknown) {
      const id = checkpointId(value);
      return serial(async () => {
        const found = await location(await readActive(),id);
        if (found) {
          found.records.splice(found.index,1);
          await found.save();
        }
      });
    },
  };
}
