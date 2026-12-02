import { calendarDay } from './calendar.ts';
import type { AttributionInfo } from './activity-attribution.ts';
import type { AiSession, TurnSummary } from './focus-review.ts';

interface ActivityWindow { from:number; to:number }
export interface ConversationEvidence {
  kind:'question' | 'reply'; at:number; text:string; sourceRunId:string; sourceFrom:number; turnSummary?:TurnSummary;
}
export interface ConversationTurn extends ActivityWindow {
  evidence?:ConversationEvidence[];
  sourceRunId?: string; sourceRunIds?: string[]; attribution?: AttributionInfo; turnSummary?: TurnSummary;
  id:string; state:AiSession['state']; userExcerpt?:string; assistantExcerpt?:string; taskId?:string; taskTitle?:string;
}
export interface AiConversation extends ActivityWindow {
  key:string; appName:string; title:string; sourceTitle?:string; linked:boolean; turns:ConversationTurn[]; windows:ActivityWindow[];
  activeSeconds:number; state:AiSession['state'];
}

function mergeWindows(windows: ActivityWindow[]) {
  const result: ActivityWindow[] = [];
  for (const window of windows.sort((a,b) => a.from - b.from || a.to - b.to)) {
    const previous = result.at(-1);
    if (previous && window.from <= previous.to) previous.to = Math.max(previous.to,window.to);
    else result.push({...window});
  }
  return result;
}

function lastState<T extends {to:number; state:AiSession['state']}>(spans: T[]): AiSession['state'] {
  if (spans.some(s => s.state === 'running')) return 'running';
  return spans.reduce((a,b) => a.to > b.to ? a : b).state;
}

/** Pick a short source-backed topic when the user points to a slide or asks to continue a lesson. */
export function conversationTurnHeading(question?:string, answer?:string):string | undefined {
  const prompt = question?.trim() ?? '', reply = answer?.trim() ?? '';
  const followup = /^(?:请|可以|帮我|你)?\s*(?:继续|接着|下一[个节页步]|往下|解答|讲解|讲一下|解释一下|好的?|嗯|continue|go on|next|explain this)(?:[\s\S]{0,22})$/iu;
  const lesson = /(?:这些知识点|这(?:份|个|节)(?:课件|讲义|ppt|知识点)|这个问题|这道题)/iu;
  const short = (value:string) => {
    const chars = Array.from(value.replace(/\*\*|\\[()]/gu,'').replace(/\s+/gu,' ').trim());
    return chars.length > 88 ? chars.slice(0,88).join('') + '…' : chars.join('');
  };
  if (prompt && !(reply && (followup.test(prompt) || (prompt.length > 50 && lesson.test(prompt))))) return short(prompt);
  const quotedFile = /《([^《》\n]{1,180}\.(?:pdf|pptx?|docx?|xlsx?))》/iu.exec(prompt + ' ' + reply)?.[1];
  const filename = quotedFile || /:codex-file-citation\{[^}]*?path="([^"]+)"/u.exec(reply)?.[1]?.split(/[/\\]/u).at(-1);
  const body = reply.replace(/:{1,2}codex-file-citation\{[^}]*\}/gu,'').trim();
  let topic = '';
  if (/^\|/u.test(body)) {
    const header = body.split(/\|\s*\|\s*:?-{2,}/u)[0];
    topic = header.split('|').map(s => s.trim()).filter(Boolean).slice(0,4).join('、');
  } else {
    const heading = /^#{1,6}\s+([^\n。！？?!]+)/u.exec(body)?.[1];
    const focus = /\*\*([^*]{5,140})\*\*/u.exec(body)?.[1];
    topic = heading || focus || body.split(/[\n。！？?!]/u)[0];
  }
  return short([filename,topic].filter(Boolean).join(' · ')) || short(prompt) || undefined;
}

/** Only source titles distinct from the recorded request belong on the activity card. */
function sourceTitle(value:string | undefined, turns:ConversationTurn[]) {
  const title = value?.trim();
  if (!title || /^(?:未命名(?:对话)?|新对话|新聊天|untitled(?: chat)?|new chat|codex|chatgpt)$/iu.test(title)) return;
  if (/[?？]$/u.test(title) || /^(?:请(?:帮我|你|给我)|帮我|我想让你|can you |please help )/iu.test(title)) return;
  const normalize = (text:string) => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu,'');
  const label = normalize(title);
  if (label && !turns.some(turn => normalize(turn.userExcerpt ?? '').startsWith(label))) return title;
}

export function describeConversationTurn(turn:ConversationTurn, title?:string) {
  if (turn.turnSummary) return [turn.turnSummary.title,turn.turnSummary.summary].filter(Boolean).join(' · ');
  if (!turn.userExcerpt && !turn.assistantExcerpt) return title ? '对话《' + title + '》' : '仅记录到对话时间';
  const heading = /^#{1,6}\s+([^\n。！？?!]{2,70})(?:[\n。！？?!]|$)/u.exec(turn.assistantExcerpt?.trim() || '')?.[1];
  const topic = heading ? '回复标题《' + heading.trim() + '》' : title ? '讨论《' + title + '》' :
    turn.assistantExcerpt ? '已记录对话' : '已记录提问';
  return topic + ' · 待总结';
}

/** A resolved Codex child displays its parent turn's text, not a newly timed child message. */
export function isParentTurnContent(session:Pick<AiSession,'appName'> & Partial<Pick<AiSession,'runId' | 'conversationTurnId'>>):boolean {
  return session.appName === 'Codex' && /^codex-[a-f0-9]{24}$/u.test(session.runId ?? '') &&
    /^codex-[a-f0-9]{24}$/u.test(session.conversationTurnId ?? '') &&
    session.conversationTurnId !== session.runId;
}

/** Content points are separate from the union of background run windows. */
function sourceEvidence(parts:readonly AiSession[]):ConversationEvidence[] {
  const points = new Map<string,ConversationEvidence>();
  for (const part of parts) {
    if (isParentTurnContent(part)) continue;
    const from = Date.parse(part.sourceFrom ?? part.from), to = Date.parse(part.sourceTo ?? part.to);
    const start = Date.parse(part.from), end = Date.parse(part.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) continue;
    for (const kind of ['question','reply'] as const) {
      const text = (kind === 'question' ? part.userExcerpt : part.assistantExcerpt)?.trim();
      const at = kind === 'question' ? from : to;
      // The endpoint may equal the current observation instant. Day exclusion is
      // handled by the caller's [start,end) calendar filter, never by inventing 00:00.
      if (!text || at < start || at > end || (kind === 'reply' && part.state !== 'finished')) continue;
      const key = kind + '\0' + text.replace(/\s+/gu,' ');
      const prior = points.get(key);
      if (!prior || at < prior.at || (at === prior.at && part.runId.localeCompare(prior.sourceRunId) < 0)) {
        points.set(key,{kind,at,text,sourceRunId:part.runId,sourceFrom:from,turnSummary:part.turnSummary});
      }
    }
  }
  return [...points.values()].sort((a,b)=>a.at-b.at || (a.kind === b.kind ? 0 : a.kind === 'question' ? -1 : 1) || a.text.localeCompare(b.text));
}

export function conversationEvidenceOnDay(turn:ConversationTurn, day?:{date?:string;timezone?:string;now?:number}) {
  return (turn.evidence ?? []).filter(point => (day?.now === undefined || point.at <= day.now) &&
    (!day?.date || !day.timezone || calendarDay(point.at,day.timezone) === day.date));
}

/** Latest supported content for secondary summaries; never use a worker heartbeat as its date. */
export function conversationContentTurn(turn:ConversationTurn, day?:{date?:string;timezone?:string;now?:number}):ConversationTurn {
  const evidence = conversationEvidenceOnDay(turn,day);
  const question = evidence.filter(point=>point.kind === 'question').at(-1);
  const reply = evidence.filter(point=>point.kind === 'reply' && (!question || point.at >= question.at)).at(-1);
  return {...turn,evidence,from:question?.at ?? reply?.at ?? turn.from,to:reply?.at ?? question?.at ?? turn.from,
    userExcerpt:question?.text,assistantExcerpt:reply?.text,
    turnSummary:reply?.turnSummary ?? (question?.turnSummary && !question.turnSummary.summary ? question.turnSummary : undefined),
    state:reply ? 'finished' : turn.state === 'finished' ? 'interrupted' : turn.state};
}

/** A dated view only: retain raw private rows for backups and undated source lookup. */
export function conversationSessionOnDay<T extends AiSession>(part:T, day?:{date?:string;timezone?:string}):T {
  if (!day?.date || !day.timezone) return part;
  const from=Date.parse(part.sourceFrom ?? part.from), to=Date.parse(part.sourceTo ?? part.to);
  const borrowed=isParentTurnContent(part);
  const questionVisible=!borrowed && Number.isFinite(from) && from>=Date.parse(part.from) && calendarDay(from,day.timezone)===day.date;
  const replyVisible=!borrowed && Number.isFinite(to) && to<=Date.parse(part.to) && calendarDay(to,day.timezone)===day.date;
  const futureEnd=Number.isFinite(to) && calendarDay(to,day.timezone)>day.date;
  return {...part,userExcerpt:questionVisible ? part.userExcerpt : undefined,
    assistantExcerpt:replyVisible ? part.assistantExcerpt : undefined,
    turnSummary:replyVisible || (questionVisible && !part.turnSummary?.summary) ? part.turnSummary : undefined,
    state:futureEnd ? 'interrupted' : part.state};
}

/** Use source identities for related work. Unknown old runs share a labelled collection, never an inferred conversation. */
export function groupAiConversations(sessions: readonly AiSession[], day?:{date?:string;timezone?:string}): AiConversation[] {
  type Timed = AiSession & { start:number; end:number };
  const groups = new Map<string,Timed[]>();
  // A new web chat can receive its canonical URL after its first activity was recorded.
  const assigned = new Map<string, string>();
  const turnIds = new Map<string, string>();
  for (const s of sessions) {
    const runKey = s.appName + ':' + s.runId;
    if (s.conversationId && (!assigned.has(runKey) || !s.conversationId.startsWith('chatgpt-local-'))) assigned.set(runKey,s.conversationId);
    if (s.conversationTurnId) turnIds.set(runKey,s.conversationTurnId);
  }
  for (const session of sessions) {
    const start = Date.parse(session.from), end = Date.parse(session.to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const runKey = session.appName + ':' + session.runId;
    const conversationId = assigned.get(runKey);
    const legacyLabel = /^(?:轮次 [a-f0-9]{6}|网页生成 [a-f0-9]{4}|网页对话)$/i.test(session.title);
    const identity = conversationId ? 'chat:' + conversationId : legacyLabel ? 'unlinked' : 'run:' + session.runId;
    const key = session.appName + ':' + identity;
    const bucket = groups.get(key) ?? [];
    bucket.push({...session,conversationId,conversationTurnId:turnIds.get(runKey),start,end});
    groups.set(key,bucket);
  }
  const conversations: AiConversation[] = [];
  for (const [key,spans] of groups) {
    spans.sort((a,b) => a.end - b.end || a.start - b.start);
    const byTurn = new Map<string,Timed[]>();
    for (const s of spans) {
      const id = s.conversationTurnId || s.runId;
      const bucket = byTurn.get(id) ?? [];
      bucket.push(s); byTurn.set(id,bucket);
    }
    const turns: ConversationTurn[] = [];
    for (const [id,rawParts] of byTurn) {
      const parts=rawParts.map(part=>conversationSessionOnDay(part,day));
      const newest = [...parts].reverse();
      const task = newest.find(p => p.taskId);
      const turnSummary = newest.find(p => p.turnSummary)?.turnSummary;
      turns.push({
      id, evidence:sourceEvidence(parts), sourceRunId:parts[0].runId, sourceRunIds:[...new Set(parts.map(s=>s.runId))],
      ...(turnSummary ? {turnSummary} : {}), ...(newest[0].attribution ? {attribution:newest[0].attribution} : {}),
      from:Math.min(...parts.map(p => p.start)), to:parts.at(-1)!.end,
      state:lastState(parts.map(p => ({to:p.end,state:p.state}))),
      userExcerpt:newest.find(p => p.userExcerpt)?.userExcerpt,
      assistantExcerpt:newest.find(p => p.assistantExcerpt)?.assistantExcerpt,
      ...(task ? {taskId:task.taskId, taskTitle:task.taskTitle} : {}),
      });
    }
    turns.sort((a,b) => a.from - b.from || a.to - b.to);
    const windows = mergeWindows(spans.map(s => ({from:s.start,to:s.end})));
    const linked = Boolean(spans[0].conversationId);
    const titles = new Set([...spans].reverse().map(s => s.conversationTitle));
    const named = [...titles].find(title => sourceTitle(title,turns))?.trim();
    const title = named || turns.find(t => t.turnSummary)?.turnSummary?.title ||
      (linked ? turns.some(t => t.userExcerpt || t.assistantExcerpt) ? '未命名对话' : '仅记录到对话时间' :
        key.endsWith(':unlinked') ? '未关联到对话的旧活动' : sourceTitle(spans[0].title,turns) || '未命名对话');
    conversations.push({key, linked, title, ...(named ? {sourceTitle:named} : {}), appName:spans[0].appName, turns, windows, from:windows[0].from,
      to:windows.at(-1)!.to, activeSeconds:windows.reduce((sum,w) => sum + (w.to - w.from) / 1000,0), state:lastState(turns)});
  }
  return conversations;
}
