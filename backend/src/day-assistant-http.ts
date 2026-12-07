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
import type { createDayConversations } from './day-assistant-conversations.ts';
import type {DayConversation} from '../../contracts/day-model-provider.ts';
import type { createDayModelSettings } from './day-model-settings.ts';
import { WriteRequestError } from './write-policy.ts';
const memberConflict=()=>Object.assign(new DayModelError(409,'会员账户暂时无法核对或已变更。请重新读取接收者；未核对身份时只能发送不带历史的单次问题。'),{code:'MODEL_CONNECTION_CHANGED'});

export interface DayAssistantOptions {
  model?: DayModel;
  models?:ReturnType<typeof createDayModelSettings>;
  conversations?:ReturnType<typeof createDayConversations>;
  signal?: AbortSignal;
  taskContext?: (overview: DailyOverview, records: ScreenCheckpoint[]) => Promise<{projects:ProjectStatus[]; calendar:CalendarEntry[]}>;
}

import { answerDay } from './day-assistant-batches.ts';
export { answerDay } from './day-assistant-batches.ts';

function readQuestion(input: Record<string, unknown>) {
  if (!validCalendarDay(input.date) || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 4000 ||
    Object.keys(input).some(k=>!['date','question','history','modelRevision','conversationScope'].includes(k))) throw new DayModelError(400,'请选择日期并输入 1 至 4000 字的问题。');
  if (input.modelRevision!==undefined && (typeof input.modelRevision!=='string' || !input.modelRevision || input.modelRevision.length>100))
    throw new DayModelError(400,'请重新读取模型设置。');
  const history = input.history ?? [];
  if (!Array.isArray(history) || history.length > 12 || history.length % 2 !== 0 ||
    history.some((m,i)=> !m || Object.keys(m).some(k=>k!=='role' && k!=='text') || m.role !== (i%2 ? 'assistant' : 'user') || typeof m.text !== 'string' || !m.text.trim() || m.text.length > 4000)) {
    throw new DayModelError(400,'这段对话过长或不完整，请重新打开对话。');
  }
  return {date:input.date,question:input.question.trim(),history:history as DayChatMessage[],modelRevision:input.modelRevision as string|undefined,conversationScope:input.conversationScope as string|undefined};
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
      if (path==='/api/v1/day-assistant/conversation') {
        if (!options.models || !options.conversations) throw new DayModelError(503,'本机无法加载对话记录。');
        const url=new URL(request.url!,'http://localhost');
        const input=request.method==='PUT' ? await privateInput(request,8*1024*1024) : Object.fromEntries(url.searchParams);
        if (request.method!=='GET' && request.method!=='PUT') throw new DayModelError(405,'此入口只支持读取或保存对话。');
        try {await options.models.checkBinding(input.modelRevision as string,input.conversationScope as string);}
        catch(error) {if (error instanceof DayModelError && error.status===409) {privateJson(response,409,{error:error.message,code:'MODEL_CONNECTION_CHANGED'});return;}throw error;}
        const result=request.method==='GET' ? await options.conversations.read(input.date as string,input.conversationScope as string)
          : await (input.recover===true ? options.conversations.recover : options.conversations.update)(input.date as string,input.conversationScope as string,input.conversation as DayConversation);
        await options.models.checkBinding(input.modelRevision as string,input.conversationScope as string);
        privateJson(response,200,result);return;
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
      const {date,question,history,modelRevision,conversationScope}=readQuestion(input);
      let model:DayModel;
      if (modelRevision!==undefined && options.models) {
        const settings=await options.models.read();
        const selected=settings.profiles.find(p=>p.id===settings.selected)!;
        if(selected.provider==='codex' && selected.memberIdentity==='unverified') {
          if(history.length || conversationScope!==undefined)throw memberConflict();
        } else if (conversationScope!==undefined || selected.provider!=='codex') await options.models.checkBinding(modelRevision,conversationScope ?? '');
        else if(history.length && !options.models.fixedMember)throw memberConflict();
        model=await options.models.resolve(modelRevision);
      } else {
        if(modelRevision!==undefined)throw new DayModelError(503,'本机无法加载模型设置。');
        // An unbound legacy history has no trustworthy member provenance. Only
        // explicitly injected fixed receivers can retain legacy test semantics.
        if((history.length || conversationScope!==undefined) && !(options.models ? options.models.fixedMember : options.model))throw memberConflict();
        if(options.models) {
          const settings=await options.models.read();
          model=await options.models.resolve(settings.revision,'codex');
        } else model=options.model ?? askDayModel;
      }
      const day = await read(date);
      const answer = await answerDay(day,question,history,model,signal);
      if (!response.destroyed) privateJson(response,200,answer);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof WriteRequestError || error instanceof DayModelError || error instanceof ReviewInputError || error instanceof CheckpointError) privateJson(response,error.status,{error:error.message,
        ...('code' in error && error.code==='MODEL_CONNECTION_CHANGED' ? {code:'MODEL_CONNECTION_CHANGED'} : {})});
      else privateJson(response,503,{error:'暂时无法读取当天资料，请稍后重试。'});
    } finally {
      if (counted) active--;
      response.off('close',close);
    }
  };
}
