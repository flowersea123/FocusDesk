import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DailyOverview } from '../../contracts/daily-overview.ts';
import { validCalendarDay, type CalendarEntry } from '../../contracts/calendar.ts';
import type { DayAnswer, DayAnswerParagraph, DayChatMessage, DayContext, DayEvidencePage, DaySource } from '../../contracts/day-assistant.ts';
import type { ProjectStatus } from '../../contracts/project-progress.ts';
import type { ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { checkPrivateRequest, privateInput, privateJson } from './checkpoint-http.ts';
import { ReviewInputError } from './focus-review.ts';
import { CheckpointError } from './checkpoint-store.ts';
import { askDayModel, DayModelError, type DayModel, type DayModelInput } from './day-assistant-model.ts';
import type { createDayModelSettings } from './day-model-settings.ts';
import { WriteRequestError } from './write-policy.ts';

export interface DayAssistantOptions {
  model?: DayModel;
  models?:ReturnType<typeof createDayModelSettings>;
  signal?: AbortSignal;
  taskContext?: (overview: DailyOverview, records: ScreenCheckpoint[]) => Promise<{projects:ProjectStatus[]; calendar:CalendarEntry[]}>;
}

function groupBySize<T>(values: readonly T[], budget: number) {
  const groups: T[][] = [];
  let group: T[] = [], bytes = 0;
  for (const value of values) {
    const size = Buffer.byteLength(JSON.stringify(value)) + 1;
    if (group.length && bytes + size > budget) { groups.push(group); group = []; bytes = 0; }
    group.push(value);
    bytes += size;
  }
  if (group.length) groups.push(group);
  return groups;
}

function checkParagraphs(paragraphs: DayAnswerParagraph[], visible: ReadonlySet<string>) {
  if (!Array.isArray(paragraphs) || !paragraphs.length || paragraphs.some(p => !p?.text?.trim() || !Array.isArray(p.sourceIds) ||
    p.sourceIds.some(id => !visible.has(id)))) throw new DayModelError(502,'模型返回的依据无法在这份资料中核对，请重试。');
  return paragraphs;
}

// Long days are read in chronological batches. Every batch is read even when the
// question uses different words from the records. A final pass joins their findings.
export async function answerDay(day: DayContext, question: string, history: DayChatMessage[], model: DayModel, signal: AbortSignal, budget = 260_000): Promise<DayAnswer> {
  const evidence = new Map(day.pages.flatMap(page => page.evidence.map(row => [row.id,row] as const)));
  const ids = new Set(evidence.keys());
  async function ask(context: string, visible: ReadonlySet<string>, phase?: DayModelInput['phase']) {
    signal.throwIfAborted();
    return checkParagraphs((await model({context,question,history,signal,phase})).paragraphs, visible);
  }
  const serialized = JSON.stringify(day);
  let paragraphs: DayAnswerParagraph[];
  if (Buffer.byteLength(serialized) <= budget) {
    paragraphs = await ask(serialized, ids);
  } else {
    const {pages,topics,...header} = day;
    const coverage = evidence.get(day.coverage.evidenceId);
    type Note = {text:string; sources:{id:string}[]};
    const note = (p: DayAnswerParagraph): Note => ({text:p.text,sources:p.sourceIds.map(id => ({id}))});
    const chapter = (batch:DayEvidencePage[]) => {
      const visible = new Set(batch.flatMap(page => page.evidence.map(r => r.id)));
      if (coverage) visible.add(coverage.id);
      const groups = new Set(batch.flatMap(page=>page.evidence.map(r=>r.topicId)));
      const context = {...header,readScope:'chronological-section', dayCoverage:coverage,
        topics:topics.filter(topic=>groups.has(topic.id)).map(({id,title,support})=>({id,title,support})),pages:batch};
      return {visible,context};
    };
    let notes: Note[] = [];
    for (const batch of groupBySize(pages, budget / 2)) {
      const {visible,context} = chapter(batch);
      notes.push(...(await ask(JSON.stringify(context),visible,'chapter')).filter(p=>p.sourceIds.length).map(note));
    }
    const toSources = (rows: Note[]) => new Set([...(coverage ? [coverage.id] : []), ...rows.flatMap(n=>n.sources.map(s=>s.id))]);
    const merge = (rows:Note[], final:boolean) => {
      const visible = toSources(rows);
      const excerpts = [...visible].map(id=>evidence.get(id)!);
      const originals = Buffer.byteLength(JSON.stringify(excerpts)) < budget / 2 ? excerpts : [];
      const context = {...header,readScope:final ? 'all-sections-reviewed' : 'section-notes',
        dayCoverage:coverage,notes:rows,pages:originals.length ? [{evidence:originals}] : []};
      return ask(JSON.stringify(context),visible,final ? 'answer' : 'combine');
    };
    while (Buffer.byteLength(JSON.stringify(notes)) > budget / 2) {
      const shorter: Note[] = [];
      for (const group of groupBySize(notes,budget/3)) shorter.push(...(await merge(group,false)).filter(p=>p.sourceIds.length).map(note));
      if (Buffer.byteLength(JSON.stringify(shorter)) >= Buffer.byteLength(JSON.stringify(notes))) {
        throw new DayModelError(502,'模型未能在一次回答中汇总这一天的记录，请重新提问。');
      }
      notes = shorter;
    }
    paragraphs = await merge(notes,true);
  }
  const sources: DaySource[] = [...new Set(paragraphs.flatMap(p => p.sourceIds))].map(id => {
    const {kind,source,text,at,to,localTime,localEnd} = evidence.get(id)!;
    return {id,kind,source,text,at,to,localTime,localEnd};
  });
  return {date:day.date,paragraphs,sources};
}

function readQuestion(input: Record<string, unknown>) {
  if (!validCalendarDay(input.date) || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 4000 ||
    Object.keys(input).some(k=>!['date','question','history','modelRevision'].includes(k))) throw new DayModelError(400,'请选择日期并输入 1 至 4000 字的问题。');
  if (input.modelRevision!==undefined && (typeof input.modelRevision!=='string' || !input.modelRevision || input.modelRevision.length>100))
    throw new DayModelError(400,'请重新读取模型设置。');
  const history = input.history ?? [];
  if (!Array.isArray(history) || history.length > 12 || history.length % 2 !== 0 ||
    history.some((m,i)=> !m || Object.keys(m).some(k=>k!=='role' && k!=='text') || m.role !== (i%2 ? 'assistant' : 'user') || typeof m.text !== 'string' || !m.text.trim() || m.text.length > 4000)) {
    throw new DayModelError(400,'这段对话过长或不完整，请重新打开对话。');
  }
  return {date:input.date,question:input.question.trim(),history:history as DayChatMessage[],modelRevision:input.modelRevision as string|undefined};
}

export function createDayAssistantHttp(read: (date?:string)=>Promise<DayContext>, options:DayAssistantOptions) {
  let active = 0;
  return async (request:IncomingMessage,response:ServerResponse) => {
    const disconnected = new AbortController();
    const close = () => disconnected.abort();
    let counted = false;
    response.once('close',close);
    try {
      checkPrivateRequest(request);
      const path=new URL(request.url!,'http://localhost').pathname;
      if (path==='/api/v1/day-assistant/models') {
        if (!options.models) throw new DayModelError(503,'本机无法加载模型设置。');
        if (request.method==='GET') privateJson(response,200,await options.models.read());
        else if (request.method==='PUT' || request.method==='DELETE') {
          privateJson(response,200,await options.models.update(await privateInput(request),request.method==='DELETE'));
        } else {
          response.setHeader('Allow','GET, PUT, DELETE'); throw new DayModelError(405,'此操作不支持。');
        }
        return;
      }
      const probing=path==='/api/v1/day-assistant/models/test';
      if (!probing && request.method === 'GET') {
        const date = new URL(request.url!, 'http://localhost').searchParams.get('date');
        if (date !== null && !validCalendarDay(date)) throw new DayModelError(400,'请选择有效日期。');
        privateJson(response,200,await read(date ?? undefined));
        return;
      }
      if (request.method !== 'POST') {
        response.setHeader('Allow',probing ? 'POST' : 'GET, POST');
        throw new DayModelError(405,'此入口只支持查看资料或发送问题。');
      }
      const input=await privateInput(request,probing ? 4096 : 192 * 1024);
      if (active >= 2) throw new DayModelError(429,'已有问题正在回答，请稍后再发。');
      counted = true;
      active++;
      const signal = options.signal ? AbortSignal.any([options.signal,disconnected.signal]) : disconnected.signal;
      if (probing) {
        if (!options.models || typeof input.revision!=='string' || typeof input.id!=='string' ||
            Object.keys(input).some(k=>k!=='revision' && k!=='id')) throw new DayModelError(400,'请选择已保存的模型连接。');
        const model=await options.models.resolve(input.revision,input.id);
        await model({context:'{"purpose":"connection-test","pages":[]}',question:'这是连接测试。请回答「连接成功」，无需引用。',history:[],signal});
        if (!response.destroyed) privateJson(response,200,{ok:true});
        return;
      }
      const {date,question,history,modelRevision}=readQuestion(input);
      if (modelRevision!==undefined && !options.models) throw new DayModelError(503,'本机无法加载模型设置。');
      // Clients predating model selection promised the user a Codex member request.
      // Capture the route once, including credentials, before reading any private day data.
      const model=modelRevision!==undefined ? await options.models!.resolve(modelRevision) : options.model ?? askDayModel;
      const day = await read(date);
      const answer = await answerDay(day,question,history,model,signal);
      if (!response.destroyed) privateJson(response,200,answer);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof WriteRequestError || error instanceof DayModelError || error instanceof ReviewInputError || error instanceof CheckpointError) privateJson(response,error.status,{error:error.message});
      else privateJson(response,503,{error:'暂时无法读取当天资料，请稍后重试。'});
    } finally {
      if (counted) active--;
      response.off('close',close);
    }
  };
}
