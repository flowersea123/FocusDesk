import { createHash } from 'node:crypto';
import { calendarDay } from '../../contracts/calendar.ts';
import { conversationEvidenceOnDay, conversationTurnHeading, groupAiConversations } from '../../contracts/ai-conversations.ts';
import type { ActivityStoryline, ActivityStorylineEvidence, MaterialSighting, ActivityStorylines, FocusReview, ReviewObservation } from '../../contracts/focus-review.ts';
import { materialSightingDescription, screenExcerptCaption, screenReviewObservations, validMaterialSighting } from '../../contracts/focus-review.ts';
import { observedScreenTopic } from '../../contracts/visible-topic.ts';
import { validReadingPosition, validScreenVisitId, SCREEN_VISIT_EVIDENCE_GAP_MS } from '../../contracts/screen-checkpoint.ts';
import { isBrowserChromeLabel, paperIdKey, paperWindowTitle } from './arxiv-paper.ts';
import { normalize } from './reading-attribution.ts';
import { materialWindowTitle } from './study-material.ts';
import { conversationTopicLinks, groundedTopicAction, storylineSubjectTerms } from './storyline-topics.ts';

type Review = Pick<FocusReview, 'observations' | 'aiSessions' | 'captureGaps'> & Partial<Pick<FocusReview,'date' | 'timezone'>>;
type Task = {id:string; title:string};
export type StorylineCandidate = {id:string; at:string; source:string; context:string; title:string; anchor:string; taskId?:string; manual?:boolean; conversation?:string; basis?:'visible-content'|'material'|'ai-turn'};
export type StorylineDecision = {title:string; evidenceIds:string[]};
type Decisions = readonly StorylineDecision[] | ((rows:StorylineCandidate[]) => readonly StorylineDecision[]);
type Fact = StorylineCandidate & {sourceRunId?:string;sourceFrom?:string;description:string; taskTitle?:string; aliases:string[]; paperId?:string; page?:string; textOnly?:true; conversationId?:string;
  screenVisit?:string; visibleText?:string; excerptLines?:string[]; excerptLabel?:string; excerptRepeatKey?:string; identifiedMaterial?:true; materialSeen?:true; material?:MaterialSighting; sourceHeading?:string; topic?:{question:string;reply:string;label:string}};
type Point = {id:string; at:string; fact?:Fact};

// Endpoints are evidence timestamps, never an estimate of attention or minutes worked.
const maxEvidenceGap = SCREEN_VISIT_EVIDENCE_GAP_MS;
const genericLabel = /^(?:(?:google )?chrome|chromium|safari|firefox|microsoft edge|codex|chatgpt|工作台|窗口|应用|未命名(?:对话|文档)?|新对话|网页对话|新标签页|首页|new (?:chat|tab)|untitled(?: chat)?|仅记录到对话时间)$/iu;
const weakScreen = /^(?:only (?:the )?(?:window|app)(?: title)?(?: is)? (?:visible|known)|opened (?:a )?window|(?:.{1,50} )?is (?:in the )?foreground)[.!]?$|(?:specific activity|page content|current activity) (?:is )?(?:unknown|unverified)|前台窗口部分可见|尚未核实具体活动|没有可核对的讲解内容|正文题名尚未核实|(?:当前|具体)(?:内容|活动|页面)(?:未知|不明|待确认)|^(?:仅知道|只知道).{0,80}(?:前台|窗口)|(?:位于|处于|在)前台[。.]?$|^打开(?:了)?(?:一个)?窗口[。.]?$/iu;
const digest = (...parts:string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24);
const abbreviated = (value:string,length:number) => value.length > length ? value.slice(0,length - 1) + '…' : value;

/** Strip common secret-bearing fields before using text in either a card or a local model request. */
export function safeStorylineText(value:string) {
  return value.replace(/\*\*|__|^#{1,6}\s+/gu,'')
    .replace(/`{3,}(?:plaintext|text|txt|sh|bash|json)?[^\S\r\n]*\r?\n/giu,' ').replace(/`+/gu,'')
    .replace(/(?:https?|file):\/\/[^\s<>《》「」，。；）)]+/giu,'[链接]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu,'[邮箱]')
    .replace(/\b(?:[a-f\d]{16,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\b/giu,'[已隐藏]')
    .replace(/\b(?:sk-[a-z\d_-]{8,}|gh[pousr]_[a-z\d]{12,}|Bearer\s+[a-z\d._~+/-]+=*)/giu,'[已隐藏]')
    .replace(/((?:兑换码|邀请码|验证码|密码|密钥|(?:api[ _-]?key|password|passcode|voucher(?:\s+code)?|redemption\s+code|access[ _-]?token)\b)\s*(?:(?:如下|是|为|is)\s*)?[:：=]?\s*(?:[-*>]\s+)?)['"“「]*[a-z\d][a-z\d_.+/=-]{3,}[`"'”」]*/giu,'$1[已隐藏]')
    .replace(/\b(?=[A-Za-z\d-]{10,}\b)(?=[A-Za-z\d-]*\d)(?:[A-Z\d]{3,}-){2,}[A-Z\d]{3,}\b/gu,'[已隐藏]')
    .replace(/\s+/gu,' ').trim();
}

function usableTitle(raw?:string, app?:string) {
  const title = safeStorylineText(raw ?? '');
  const bare = normalize(title).replace(/\s+[-–—|]\s+(?:(?:google|microsoft) )?(?:chrome|edge|firefox|safari|chromium)$/iu,'').replace(/\.exe$/iu,'');
  if (!title || genericLabel.test(bare) || isBrowserChromeLabel(title) || normalize(title) === normalize(app ?? '') || title === '[链接]') return '';
  return abbreviated(title,160);
}
const observedAt = (input:string) => {
  const at = Date.parse(input);
  return Number.isFinite(at) ? new Date(at).toISOString() : '';
};

function observationFact(row:ReviewObservation, id:string, at:string, task:Task | undefined, paperTitles:Map<string,string>):Fact | undefined {
  const source = safeStorylineText(row.appName || (row.source === 'automatic' ? '屏幕观察' : '手动记录'));
  const detail = row.activityEvidence, paperId = row.paper && paperIdKey(row.paper.id);
  // A line of text can be a link, citation, menu, or a repeated mention of a paper.
  // Keep it independently searchable without borrowing the identity or page of another document.
  const owner = row.taskId ?? (row.attribution?.manual ? 'manually-unassigned' : '');
  const position = row.paper?.position ?? row.readingPosition ?? detail?.position;
  const page = validReadingPosition(position) ? '第 ' + position.page + ' / ' + position.total + ' 页' : undefined;
  const identifiedMaterial = !!(paperId || usableTitle(row.readingDocument));
  if (detail?.readingSource === 'visible-content' && detail.visibleLines?.length) {
    const title=usableTitle(detail.title,source);
    if (!title) return;
    const document=usableTitle(row.readingDocument || (paperId && paperTitles.get(paperId)) || row.paper?.title || (paperId && 'arXiv '+paperId));
    const visibleText=detail.visibleLines.map(safeStorylineText).join(' · ');
    const caption=screenExcerptCaption(detail);
    if (caption.weak && !identifiedMaterial) {
      const description=caption.text+' · '+visibleText;
      return {id,at,source,title:source+' 画面摘录',description,context:description,textOnly:true,
        excerptLines:detail.visibleLines.map(safeStorylineText),excerptLabel:caption.text,
        ...(row.source==='automatic'&&!row.taskId&&!row.attribution?.manual?{excerptRepeatKey:digest('unassigned-excerpt',source)}:{}),aliases:[],anchor:'excerpt:'+digest(id),
        ...(row.taskId ? {taskId:row.taskId,taskTitle:usableTitle(task?.title)} : {}),manual:row.attribution?.manual};
    }
    const description=[safeStorylineText(caption.text),page,visibleText,
      document && normalize(document)!==normalize(title) ? '材料《'+document+'》' : ''].filter(Boolean).join(' · ');
    const visit=row.source==='automatic' && row.taskId==null && !row.attribution?.manual && !paperId && !row.readingDocument && validScreenVisitId(row.screenVisitId)
      ? 'visit:'+digest(normalize(source),row.screenVisitId.toLowerCase()) : undefined;
    return {id,at,source,title:caption.weak ? document : title,description:abbreviated(description,400),context:abbreviated(description,700),
      anchor:paperId ? 'paper:'+digest(paperId,owner) : document ? 'doc:'+digest(normalize(document),'',owner) :
        visit ?? 'visible:'+digest(normalize(source),normalize(title),owner),basis:'visible-content',
      visibleText,page,paperId,...(identifiedMaterial ? {identifiedMaterial:true} : {}),
      ...(visit ? {screenVisit:visit} : {}),aliases:[document,paperId].filter((value):value is string=>Boolean(value)),
      ...(row.taskId ? {taskId:row.taskId,taskTitle:usableTitle(task?.title)} : {}),manual:row.attribution?.manual};
  }
  if (detail?.workSource === 'visible-draft' && !row.taskId) {
    // A bilingual layout describes this observation, but cannot identify the same draft in another chat.
    const title = usableTitle(detail.title);
    if (!title) return;
    return {id,at,source,title:'查看' + title,description:safeStorylineText(row.summary),context:title,
      textOnly:true,aliases:[],anchor:'event:' + digest(id),manual:row.attribution?.manual};
  }
  const captionOnly = row.detailSource === 'window-title' && !paperId && !row.readingDocument && !detail;
  const sighting = captionOnly ? row.pageTitle ?? '' : observedScreenTopic(row);
  if (sighting !== undefined) {
    const topic = usableTitle(sighting,row.appName);
    if (!topic) return;
    const label = captionOnly ? '窗口标题' : '画面文字';
    const description = label + ' · ' + topic;
    return {id,at,source,description,title:description,context:description,textOnly:true,aliases:[],
      anchor:(captionOnly ? 'caption:' : 'text:') + digest(normalize(topic),owner),
      ...(row.taskId ? {taskId:row.taskId,taskTitle:usableTitle(task?.title)} : {}),manual:row.attribution?.manual};
  }
  const document = usableTitle(paperId && (paperTitles.get(paperId) || 'arXiv ' + paperId)) ||
    usableTitle(row.readingDocument || detail?.title || materialWindowTitle(row.pageTitle,row.appName) || paperWindowTitle(row));
  const window = usableTitle(row.pageTitle,row.appName);
  const summary = safeStorylineText(row.summary);
  const useful = !weakScreen.test(summary) && !genericLabel.test(summary) && normalize(summary) !== normalize(source);
  if (!document && !window && (!useful || !summary || row.detailSource === 'window-title')) return;
  const section = safeStorylineText(row.readingSection ?? detail?.section ?? '');
  const locator = [row.paper?.view === 'abstract' ? '摘要' : '',section,page].filter(Boolean).join(' · ');
  // A named document from the reader or screen evidence is useful even without a page number.
  // A filename parsed only from a window caption does not establish a document sighting.
  const materialSeen = !locator && !detail?.completedItems?.length && !detail?.answeredItems?.length &&
    detail?.readingSource !== 'ai-reply' && !!(paperId || usableTitle(row.readingDocument) || (detail?.kind === 'reading' && usableTitle(detail.title)));
  const action = detail?.readingSource === 'ai-reply' ? (summary.startsWith('查看 AI 讲解') ? '查看 AI 讲解' : '查看 AI 回复') : '查看';
  let description = document ? action + '《' + document + '》' + (locator ? ' · ' + locator : '') :
    row.detailSource === 'window-title' || !useful || !summary ? '窗口标题《' + window + '》' : summary;
  // Deterministic OCR summaries retain a short supporting sentence. It describes
  // the visible text, never an inferred edit, completion or amount read.
  const excerpt = detail?.kind === 'reading' && /正文提到“(.+)”。$/u.exec(summary)?.[1];
  const candidate = materialSeen ? {title:document,...(excerpt ? {excerpt:abbreviated(excerpt,120)} : {})} : undefined;
  const material = validMaterialSighting(candidate) ? candidate : undefined;
  if (material) description = materialSightingDescription(material);
  else if (document && excerpt) {
    // Keep the supporting quote inside the stored description budget, including
    // its closing delimiter, so long titles retain the same readable grammar.
    const prefix = ' · 正文提到“';
    const budget = Math.min(120,240-description.length-prefix.length-1);
    if (budget > 0) description += prefix + abbreviated(excerpt,budget) + '”';
  }
  if (!row.paper && detail?.kind === 'work' && useful && summary) description = summary;
  if (detail?.completedItems?.length) description += ' · 可见完成标记 ' + detail.completedItems.map(safeStorylineText).join('、');
  if (detail?.answeredItems?.length) description += ' · 可见作答 ' + detail.answeredItems.map(safeStorylineText).join('、');
  const taskTitle = usableTitle(task?.title);
  const title = document ? action + '《' + document + '》' : window ? '查看《' + window + '》' : abbreviated(summary,60);
  const aliases = [document,paperId].filter((s):s is string => Boolean(s));
  const anchor = paperId ? 'paper:' + digest(paperId, owner) :
    document ? 'doc:' + digest(normalize(document),normalize(detail?.subject ?? ''),owner) : 'event:' + digest(id);
  return {id,at,source,description:abbreviated(description,240),title:taskTitle && document ? taskTitle : title,
    context:abbreviated([description,window,detail?.subject,taskTitle].filter(Boolean).map(x=>safeStorylineText(x!)).join(' · '),700),
    anchor,aliases,paperId,page,...(identifiedMaterial ? {identifiedMaterial:true} : {}),
    ...(material ? {material} : {}),...(materialSeen ? {materialSeen:true} : {}),...(row.taskId ? {taskId:row.taskId, taskTitle} : {}),manual:row.attribution?.manual};
}

// An answer can report several side effects. Only elevate a negative status that answers this turn.
function replyStatus(reply:string, request:string) {
  // A short, direct answer can clarify an underspecified follow-up such as “进度如何？”.
  const direct = /^(?:我(?:们)?|目前|现在|回答[：:]|答[：:]|I |we )?(?:尚未|还没|仍未|并未|没有|暂未|未能|not |haven['’]t |didn['’]t )[^。！？!?；;]{0,50}[。.!]?$/iu.test(reply);
  const scoped = (action:string) => {
    const addressed = request.includes(action) ||
      (action === '提交' && /兑换|充值|注册|申请|余额|到账|\b(?:submit|redeem|voucher|application|register|balance)\b/iu.test(request)) ||
      (action === '兑换' && /充值|到账|\b(?:redeem|voucher|redemption)\b/iu.test(request)) ||
      (action === '注册' && /\bregister\b/iu.test(request)) ||
      (action === '上传' && /\bupload\b/iu.test(request)) ||
      (action === '发送' && /\bsend\b/iu.test(request));
    return addressed || direct ? '答复说明尚未' + action : '';
  };
  const clauses = reply.split(/[。！？!?；;，,]/u).filter(Boolean);
  // A conditional instruction or an earlier unsuccessful attempt is not final status.
  for (const clause of clauses.reverse()) {
    if (/如果|假如|若(?:是|还|没有)|是否|能否|如何|怎么|之前|最初|此前|原来|当时|按钮|入口|选项|\b(?:if|whether|initially|previously)\b/iu.test(clause)) continue;
    if (/→|(?:示例|例如|例子|举例|验收样例)|\b(?:example|sample)\b/iu.test(clause)) continue;
    if (/(?:已(?:经)?|成功)[^，。]{0,5}(?:提交|兑换|注册|付款|支付|发送|安装|上传|到账|完成)/u.test(clause)) return '';
    const negative = /(?:尚未|还没(?:有)?|仍未|并未|没有|未曾|暂未|未能)(?:实际|正式|帮你|替你|向[^，。；]{1,10})?(?:点击.{0,4})?(提交|兑换|注册|付款|支付|发送|安装|上传|到账|完成)/u.exec(clause);
    if (negative) {
      const status = scoped(negative[1]);
      if (status) return status;
    }
    const english = /\b(?:not(?: yet)?|never|(?:have|has|did)n['’]t) (?:been |successfully )?(submit(?:ted)?|redeem(?:ed)?|register(?:ed)?|upload(?:ed)?|sent|send)\b/iu.exec(clause);
    if (english) {
      const actions = {submit:'提交',redeem:'兑换',register:'注册',upload:'上传',sent:'发送',send:'发送'};
      const action = Object.entries(actions).find(([key])=>english[1].toLowerCase().startsWith(key));
      const status = action && scoped(action[1]);
      if (status) return status;
    }
    if (/\b(?:submitted|redeemed|registered|uploaded|sent)\b/iu.test(clause)) return '';
  }
  return '';
}

// Select the object from both the search request and the reply's finding, so
// “found a notice, still looking for the email” cannot turn into a found email.
const searchObjects = [
  [/邮件|\b(?:e-?mail|message)\b/iu,'邮件'], [/回执|收据|\breceipt\b/iu,'回执'],
  [/文件|文档|\b(?:file|document)\b/iu,'文档'], [/论文|\b(?:paper|article)\b/iu,'论文'],
] as const;
function replyFinding(question:string,reply:string) {
  if (/(?:查|找|搜|检索|定位|\b(?:find|locate|search|look up)\b)/iu.test(question) &&
      !/(?:还未|尚未|并未|没(?:有)?|未能|无法)(?:找到|查到|定位到)|找不到|\b(?:not|never) (?:yet )?(?:found|located)\b/iu.test(reply)) {
    const clause = reply.split(/[。！？!?；;，,]|但是|不过|然而|\bbut\b/iu).find(s=>
      /^(?:\s*(?:我(?:已经|已)?|现已|已经|已)?(?:找到|查到|检索到|定位到)了?|\s*(?:I (?:have )?)?found\b)/iu.test(s) &&
      !/(?:后(?:再|请|就|$)|时(?:请|再|$)|的话|[吗麼么]$|是(?:不可能|假的)|如果|假如|是否|\bif\b)/iu.test(s));
    const object = clause && searchObjects.find(([pattern])=>pattern.test(question) && pattern.test(clause));
    if (object) {
      const redemptionMail = object[1] === '邮件' && /兑换|redemption|voucher/iu.test(question) && /兑换|redemption|voucher/iu.test(reply);
      return '答复称已找到' + (redemptionMail ? '兑换邮件' : object[1]);
    }
  }
  const note = reply.split(/[。！？!?；;，,]/u).map(s=>s.trim()).find(s=>s.length >= 4 && s.length <= 40 &&
    /(?:显示|提示|不足|失败|\b(?:shows|missing|failed)\b)/iu.test(s) &&
    !/(?:如果|假如|是否|计划|预计|准备|可以|例如|\b(?:if|may|could|whether)\b)/iu.test(s));
  return note ? '答复提到「' + note + '」' : '';
}

function excerptDescription(question:string,reply:string,topic?:string) {
  const concrete = (text:string) => !!text.trim() && !/^(?:继续|好的?|谢谢|是|否|嗯|收到|continue|ok(?:ay)?|yes|no|thanks)[。.!！?？\s]*$/iu.test(text.trim());
  const request = concrete(question) ? abbreviated(question,80) : '';
  if (concrete(reply)) return [request && '提问摘录「' + request + '」','答复摘录「' + abbreviated(reply,130) + '」'].filter(Boolean).join('；');
  if (request) return '提问摘录「' + request + '」；结果待确认';
  return topic ? '讨论《' + topic + '》' : reply ? '有问答记录，具体进展待核对' : '有提问记录，结果待确认';
}

// A conversation's name can predate the current activity by weeks. While inference is offline,
// choose a short, substantive clause from this specific turn. Keep the full excerpts as evidence.
function turnSubject(question:string,reply:string) {
  const shortFollowup = /^(?:请|可以|帮我|你)?\s*(?:继续|接着|往下|好的?|谢谢|嗯|是的|这个呢|go on|continue|ok(?:ay)?|next|thanks)[。.!！?？\s]*$/iu;
  const fromQuestion = !!question && !shortFollowup.test(question);
  const input = fromQuestion ? question : conversationTurnHeading('',reply) ?? '';
  const asks = /请|帮我|给我|我想|需要|为什么|能不能|是不是|^(?:比较|查询|上传|设计|整理|检查|核对|分析|解释|研究|改进|讨论|compare\b|check\b|review\b|explain\b|find\b|design\b|upload\b)/iu;
  const parts = input.split(/[。！？!?；;，,：:\n]/u);
  const namedObjects = [...new Set(parts.flatMap(part=>{
    const found = /(?:这个|那个|这份|这项|当前的|现在的)([\p{L}\p{N} _-]{1,18}?)(?:太|不太|不好|有点|很难|无法)/u.exec(part)?.[1]?.trim();
    return found ? [found] : [];
  }))];
  const clauses = parts.map((original,index)=>{
    const phrase = original.trim().replace(/^(?:\s*(?:而是|就是说|最重要的是|我的目的是|请(?:问|你)?|帮我|麻烦(?:你)?|我想(?:要|请你)?|你能不能|能不能|你看看|请帮忙|could you |can you |please )\s*)+/iu,'')
      .replace(/一下(?=到|这|该|目前|当前|$)/gu,'').replace(/[呢呀啊嘛吧]+$/u,'').trim();
    const status = /^(?:你|它|现在|目前|还|是否|有没有|是不是|没|有|在|已经|正在|正常)*(录制|记录|运行|同步|备份)(?:了|中|吗|没|没有|正常)*$/u.exec(phrase);
    if (fromQuestion && status && /[吗没否还]|是不是/u.test(phrase)) return {phrase:'核对' + status[1] + '状态',score:10,index};
    const subjects = storylineSubjectTerms(phrase);
    if (!subjects.size || /^(?:我觉得应该是这样的|反正|就是说|比如|例如|说实话|for example)$/iu.test(phrase)) return;
    const unqualifiedAction = /^((?:重新)?[\p{Script=Han}]{2,6})(?:一遍|一次)$/u.exec(phrase);
    if (unqualifiedAction && namedObjects.length) return {phrase:unqualifiedAction[1] + namedObjects.slice(0,2).join('与'),score:11,index};
    const preferred = /^而是|最重要的是|目的是/u.test(original.trim());
    const rejected = /(?:并不|不)是(?:要|让|说)/u.test(phrase) && parts.some(part=>/^\s*而是/u.test(part));
    const score = (preferred ? 8 : 0) + (asks.test(original) ? 4 : 0) + Math.min(5,subjects.size) -
      (rejected ? 12 : 0) - (phrase.length>75 ? 3 : 0);
    return {phrase,score,index};
  }).filter(item=>item!==undefined).sort((a,b)=>b.score-a.score || a.index-b.index);
  const best = clauses[0]?.phrase;
  if (!best) return '';
  const heading = usableTitle(best);
  return heading ? (fromQuestion ? '' : '答复涉及 · ') + abbreviated(heading,48) : '';
}

function collect(review:Review,tasks:readonly Task[]) {
  const owners = new Map(tasks.map(t=>[t.id,t])), titles = new Map<string,string>();
  const points:Point[] = [], seen = new Set<string>();
  for (const o of review.observations) if (o.paper?.title) titles.set(paperIdKey(o.paper.id),o.paper.title);
  for (const o of screenReviewObservations(review.observations,review)) {
    const at = observedAt(o.at), id = 'o:' + o.id;
    if (!at || seen.has(id)) continue;
    seen.add(id);
    points.push({id,at,fact:observationFact(o,id,at,owners.get(o.taskId ?? ''),titles)});
  }
  for (const chat of groupAiConversations(review.aiSessions ?? [],review)) {
    for (const turn of chat.turns) {
      const evidence = conversationEvidenceOnDay(turn,review);
      if (!evidence.length) {
        points.push({id:'a:' + digest(chat.key,turn.id),at:new Date(turn.from).toISOString()});
        continue;
      }
      for (const item of evidence) {
        const isReply = item.kind === 'reply';
        const question = safeStorylineText((isReply ? evidence.filter(point=>point.kind === 'question' && point.at <= item.at).at(-1)?.text : item.text) ?? '');
        const reply = isReply ? safeStorylineText(item.text) : '';
        // A question-only summary may name an open request. An answer from a later day cannot.
        const answerTitle = isReply || item.turnSummary?.summary === '' ? usableTitle(item.turnSummary?.title) : '';
        const at = new Date(item.at).toISOString();
        const id = 'a:' + (isReply ? 'r:' : 'q:') + digest(chat.key,turn.id,item.text.replace(/\s+/gu,' '));
        const sourceHeading = usableTitle(chat.sourceTitle);
        const taskTitle = usableTitle(owners.get(turn.taskId ?? '')?.title ?? turn.taskTitle);
        const topic = answerTitle || turnSubject(question,reply);
        const title = topic || taskTitle || '对话内容待归纳';
        const summary = reply && safeStorylineText(item.turnSummary?.summary ?? '');
        const description = replyStatus(reply,question + ' ' + answerTitle) || (summary && '对话摘要 · ' + summary) || replyFinding(question,reply) ||
          excerptDescription(isReply ? '' : question,reply,topic);
        const context = [question && '提问 ' + abbreviated(question,320),reply && '答复 ' + abbreviated(reply,460),topic,taskTitle].filter(Boolean).join(' · ');
        points.push({id,at,fact:{id,at,title,context,source:safeStorylineText(chat.appName),description:abbreviated(description,240),
          sourceRunId:item.sourceRunId,sourceFrom:new Date(item.sourceFrom).toISOString(),
          anchor:'turn:' + digest(chat.key,turn.id),aliases:[],conversationId:chat.linked ? chat.key : undefined,
          sourceHeading,topic:{question,reply,label:answerTitle},
          ...(turn.taskId ? {taskId:turn.taskId,taskTitle} : {}),manual:turn.attribution?.manual}});
      }
    }
  }
  const ordered=points.sort((a,b)=>a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const visits=new Map<string,{at:number;anchor:string}>();
  const gaps=(review.captureGaps ?? []).map(gap=>[Date.parse(gap.from),Date.parse(gap.to)]);
  for (const point of ordered) {
    const fact=point.fact;
    if (!fact?.screenVisit) continue;
    const key=fact.screenVisit,at=Date.parse(fact.at),prior=visits.get(key);
    const interrupted=prior && (at-prior.at>SCREEN_VISIT_EVIDENCE_GAP_MS || gaps.some(([from,to])=>from<at && to>prior.at));
    const anchor=interrupted ? 'visit:'+digest(key,fact.id) : prior?.anchor ?? key;
    fact.anchor=anchor;fact.screenVisit=anchor;
    visits.set(key,{at,anchor});
  }
  return ordered;
}

function semanticInput(fact:Fact):StorylineCandidate {
  const {id,at,source,title,context,anchor,taskId,manual} = fact;
  return {id,at,source,title,context,anchor,taskId,manual,conversation:fact.conversationId && digest(fact.conversationId),
    ...(fact.basis === 'visible-content' ? {basis:'visible-content' as const} : fact.topic ? {basis:'ai-turn' as const} : fact.aliases.length ? {basis:'material' as const} : {})};
}

function semanticFacts(facts:readonly Fact[]) {
  // Question and reply are two dated sources for one turn, not two independent
  // votes that can corroborate a common topic or expand a model request.
  const turns = new Map<string,Fact>();
  for (const fact of facts) if (fact.topic) turns.set(fact.anchor,fact);
  return facts.filter(fact=>!fact.topic || turns.get(fact.anchor) === fact);
}

export function storylineCandidates(review:Review,tasks:readonly Task[] = []):StorylineCandidate[] {
  return semanticFacts(collect(review,tasks).flatMap(p=>p.fact && !p.fact.textOnly ? [p.fact] : [])).map(semanticInput);
}

const testTask = /(?:实测|验收|(?:测试|验证).{0,24}(?:功能|记录|采集|时间轴|页面|匹配|系统|接口|原型)|\bQA\b|^(?:test(?:ing)?|verif(?:y|ying)|validat(?:e|ing))\s)/iu;
const verifyRequest = /(?:实测|验证|测试|核[对实]|检[查验]|测一下|新开.{0,10}窗口|\b(?:test|verify|check|validate|reproduce)\b)/iu;
const readingRequest = /(?:这篇论文|这(?:篇|份)(?:文章|材料|课件)|(?:论文|课件|讲义|文档).{0,8}(?:窗口|读到|记录|页码|第.{1,4}页)|(?:读|打开|讲解|解释).{0,10}(?:论文|课件|材料)|\b(?:this|the) (?:paper|article|document|lecture|pdf)\b)/iu;
const exampleOrDesign = /(?:举(?:个|一个)?例|例如|比如|以.{0,16}为例|碎片化|重新设计|参考.{0,20}开源|\b(?:for example|for instance|e\.g\.|redesign)\b)/iu;

function supportsMaterial(row:Fact,material:Fact) {
  const refers = (value:string) => material.aliases.some(alias=>references(value,alias));
  if (!row.topic) return refers(row.context);
  const {question,reply} = row.topic;
  if (exampleOrDesign.test(question)) return false;
  if (refers(question)) return true;
  // The answer may supply a title omitted in “explain this paper”. An example in
  // an answer to a different question never transfers that material's ownership.
  return readingRequest.test(question) && refers(reply);
}

function compatible(facts:Fact[], semantic = false) {
  const visits=new Set(facts.map(f=>f.screenVisit).filter(Boolean));
  if (!semantic && visits.size && (visits.size>1 || facts.some(f=>!f.screenVisit))) return false;
  const tasks = new Set(facts.map(r=>r.taskId).filter(Boolean));
  if (tasks.size && facts.some(row=>row.manual) && facts.some(row=>!row.taskId)) return false;
  if (tasks.size > 1 || new Set(facts.map(r=>r.paperId).filter(Boolean)).size > 1) return false;
  // OCR alone supplies neither a document identity nor the evidence for another task.
  if (facts.some(f=>f.textOnly && !f.taskId) && facts.some(f=>f.aliases.length || f.page || f.taskId)) return false;
  const testMaterial = facts.find(f=>f.aliases.length && f.taskId && testTask.test(f.taskTitle ?? ''));
  if (!testMaterial) return true;
  return semanticFacts(facts).every(f=>!f.topic || f.taskId === testMaterial.taskId ||
    (verifyRequest.test(f.topic.question) && supportsMaterial(f,testMaterial)));

}

// Visit continuity proves only that these frames belong together. A semantic
// link needs the same concrete subject in every independent source bucket, and
// must not import a stale conversation heading or an example from an answer.
function supportedVisibleThread(groups:Fact[][], title:string) {
  const subject = title.replace(/^(?:查看|阅读|查阅|讨论|核对|了解|理解|学习|研究)\s*/u,'');
  const terms = [...storylineSubjectTerms(subject)];
  if (!terms.length) return false;
  const texts = groups.map(rows=>rows.map(row=>row.topic ? row.topic.question : row.context).join(' ').toLowerCase());
  if (!terms.every(term=>texts.every(text=>text.includes(term)))) return false;
  if (groups.length > 1 && groups.every(rows=>rows.every(row=>row.basis === 'visible-content' && !row.aliases.length))) {
    // Two unnamed materials can share a chapter heading. Require another
    // concrete connection in their bodies, excluding headings and capture prose.
    const bodyTerms = groups.map(rows=>{
      const words = new Set<string>();
      for (const row of rows) {
        let body=(row.visibleText ?? '').toLowerCase();
        for (const heading of [row.title.toLowerCase(),...storylineSubjectTerms(row.title)]) body=body.split(heading).join(' ');
        body=body.replace(/公开|示例|说明|本页|可见|信息|画面|正文|页面|显示|图示|内容|\b(?:visible|page|diagram|shows|content|public|example|information)\b/giu,' ');
        for (const term of storylineSubjectTerms(body)) words.add(term);
      }
      return words;
    });
    if (![...bodyTerms[0]].some(term=>bodyTerms.every(words=>words.has(term)))) return false;
  }
  if (groups.flat().some(row=>row.topic && exampleOrDesign.test(row.topic.question))) return false;
  // Viewing evidence does not establish creation, execution or a completed result.
  // Other actions need the user's own current request, never an assistant's claim.
  const action = /^(?:创建|生成|编写|撰写|编辑|修改|修复|发送|提交|发布|导出|保存|安装|配置|build|create|write|edit|fix|send|submit|publish|export|save|install|configure)/iu.exec(title)?.[0];
  return !action || groups.flat().some(row=>row.topic?.question.split(/[。！？!?；;，,\n]/u).some(clause=>
    clause.toLowerCase().includes(action.toLowerCase()) &&
    !/(?:不要|不用|无需|不必|不需要|暂不|别|假设|假如|如果|例如|比如|\b(?:if|whether|do not|don['’]t|without|example)\b)/iu.test(clause)));
}

const subjectWords = new Intl.Segmenter('zh',{granularity:'word'});
const subjectFraming = /^(?:的|在|中|和|与|及|或|与本|本|页|本页|本节|章节|小节|公开|示例|可见|信息|画面|正文|页面|显示|图示|内容|the|this|that|of|in|on|and|or|a|an|for|with|public|visible|example|information)$/iu;

// A visit hint establishes continuity, not its subject. Find a literal phrase
// independently repeated in different section bodies, without relying on a
// separator, a model paraphrase, the window caption, or a repeated chapter name.
function commonVisitObject(rows:Fact[]):string|undefined {
  if (rows.length<2 || !rows.every(row=>row.screenVisit && row.visibleText && !row.manual && !row.taskId) ||
      new Set(rows.map(row=>normalize(row.title))).size<2) return;
  const first=rows[0].visibleText!;
  const tokens=[...subjectWords.segment(first)];
  const barrier=(token:typeof tokens[number])=>token.isWordLike ? subjectFraming.test(token.segment) ||
    (token.segment.length>1 && !storylineSubjectTerms(token.segment).size) : !/^\s*$/u.test(token.segment);
  const possible=new Set<string>();
  for (let start=0;start<tokens.length;start++) {
    if (!tokens[start].isWordLike || barrier(tokens[start])) continue;
    for (let end=start;end<Math.min(tokens.length,start+12);end++) {
      if (barrier(tokens[end])) break;
      if (!tokens[end].isWordLike) continue;
      const phrase=first.slice(tokens[start].index,tokens[end].index+tokens[end].segment.length).trim();
      if (phrase.length>52) break;
      if (phrase.length<4 || storylineSubjectTerms(phrase).size<2 || safeStorylineText(phrase)!==phrase ||
          /\[(?:已隐藏|链接|邮箱)\]/u.test(phrase) || rows.some(row=>normalize(row.source)===normalize(phrase))) continue;
      if (rows.every(row=>references(row.visibleText!,phrase))) possible.add(phrase);
    }
  }
  // Nested names are one object. Two unrelated maximal phrases are ambiguous,
  // even when one of them would make an attractive headline.
  const maximal=[...possible].filter(phrase=>![...possible].some(other=>other!==phrase && normalize(other).includes(normalize(phrase))));
  return maximal.length===1 ? maximal[0] : undefined;
}

type VisitObject = {subject:string;rows:Fact[]};
function sourceVisitDecision(keys:string[],buckets:Map<string,Fact[]>,objects:Map<string,VisitObject>) {
  const visits=keys.filter(key=>objects.has(key));
  if (visits.length!==1) return;
  const visit=visits[0],{subject,rows}=objects.get(visit)!;
  const close=(a:Fact,b:Fact)=>Math.abs(Date.parse(a.at)-Date.parse(b.at))<=maxEvidenceGap;
  const current=(fact:Fact)=>{
    if (!fact.topic || fact.manual || fact.taskId || exampleOrDesign.test(fact.topic.question) ||
        /\[(?:已隐藏|链接|邮箱)\]/u.test(fact.topic.question)) return false;
    const request=fact.topic.question.split(/[。！？!?；;，,\n]/u).some(clause=>references(clause,subject) &&
      !/(?:不要|不用|无需|不必|不需要|不讨论|不处理|不涉及|无关|假设|假如|如果|此前|之前|\b(?:not|unrelated|if|previously)\b)/iu.test(clause));
    if (!request || !rows.some(row=>close(row,fact))) return false;
    // A current request cannot choose between two nearby visits to different
    // unnamed materials merely because both repeat the same words.
    return [...objects.values()].filter(other=>normalize(other.subject)===normalize(subject) &&
      other.rows.some(row=>close(row,fact))).length===1;
  };
  return {title:'查看'+subject,keys:keys.filter(key=>key===visit || buckets.get(key)!.every(current))};
}

function references(text:string,alias:string) {
  if (alias.length < 4 || genericLabel.test(alias) || /^(?:lecture|chapter|section|notes|slide|作业|讲义|笔记)[\s._\d-]*(?:pdf|pptx?)?$/iu.test(alias)) return false;
  if (!text.toLowerCase().includes(alias.toLowerCase())) return false;
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
  const left = /^[a-z\d]/iu.test(alias) ? '(?<![a-z\\d])' : '', right = /[a-z\d]$/iu.test(alias) ? '(?![a-z\\d])' : '';
  return new RegExp(left + escaped + right,'iu').test(text);
}

// Prefer a checked turn heading to a copied request. With no heading, a short,
// complete statement from a reply can still establish an intermediate step.
function earlierStep(f:Fact) {
  if (!f.topic) return f.page ? '' : f.description;
  const {label,question,reply} = f.topic;
  const finding = replyFinding(question,reply);
  if (finding.startsWith('答复称已找到')) return finding;
  if (label && normalize(label) !== normalize(question) && !/[?？]|(?:已完成|已提交|已兑换|成功注册)/u.test(label)) return label;
  return /^(?:答复称已找到|答复提到「)/u.test(f.description) ? f.description : '';
}

// A request to click or operate a window identifies an interaction, not its purpose.
// Reuse a specific heading from the same group only when another turn backs its subject.
function groupHeading(title:string, facts:Fact[]) {
  const bare = /^讨论「([^」]+)」$/u.exec(title)?.[1];
  if (!bare && !/(?:操作|点击|打开).{0,30}(?:界面|窗口|页面)$|\b(?:operate|click|open)\b.{0,30}\b(?:window|page|interface)$/iu.test(title)) return title;
  const entities = bare ? [bare] : [...storylineSubjectTerms(title)].filter(term=>!/^(?:界面|窗口|页面|点击|打开|interface|window|page|open|click|operate)$/iu.test(term));
  const concrete = /^(?:配置|连接|接入|安装|修复|导入|申请|设置|注册|诊断|校验|\b(?:configure|connect|install|repair|import|register|diagnose)\b)/iu;
  for (const f of facts) {
    const label = f.topic?.label;
    if (!label || !concrete.test(label)) continue;
    const terms = storylineSubjectTerms(label);
    if (!entities.some(term=>terms.has(term))) continue;
    const subjects = [...terms].filter(term=>!entities.includes(term));
    if (facts.some(other=>other!==f && subjects.some(term=>other.context.toLowerCase().includes(term)))) return label;
  }
  const turns = facts.flatMap(f=>f.topic ? [f.topic] : []);
  return groundedTopicAction(entities[0],turns) ?? title;
}

function storylineProgress(rows:Fact[]) {
  const latest = rows.at(-1)!;
  if (rows.length === 1) return abbreviated(latest.description,150);
  const steps = new Map<Fact,string>();
  const lastPage = rows.findLast(f=>f.page);
  if (lastPage) {
    // Compare only positions of the same material. A displayed position does
    // not establish that intervening pages were viewed or finished.
    const first = rows.find(f=>f.anchor === lastPage.anchor && f.page)!;
    if (first.page !== lastPage.page) steps.set(first,'显示' + first.page);
    steps.set(lastPage,'最近显示' + lastPage.page);
  }
  // Keep long assistant answers in the evidence drawer. A turn's own concise topic
  // says which part of the activity happened without making advice sound like a user decision.
  const topic = latest.description.startsWith('对话摘要 · ') && latest.description.length > 60 ? earlierStep(latest) : '';
  const endpoint = steps.get(latest) ?? (topic || abbreviated(latest.description,95));
  steps.set(latest,endpoint);
  const seen = new Set([normalize(endpoint),normalize(latest.topic?.label ?? '')]);
  const limit = lastPage ? 1 : 2;
  let added = 0;
  for (const f of rows) {
    if (f === latest || steps.has(f)) continue;
    const step = earlierStep(f);
    if (!step || seen.has(normalize(step)) || step === latest.description || step.includes('[已隐藏]')) continue;
    steps.set(f,abbreviated(step,36));
    seen.add(normalize(step));
    if (++added === limit) break;
  }
  return rows.filter(f=>steps.has(f)).map(f=>steps.get(f)!).join(' → ');
}

export function buildActivityStorylines(review:Review,tasks:readonly Task[] = [], decisions:Decisions = []):ActivityStorylines {
  const points = collect(review,tasks), facts = points.flatMap(p=>p.fact ? [p.fact] : []);
  const byId = new Map(facts.map(f=>[f.id,f]));
  // Screen text may be a tab label, sidebar or quotation. Keep it searchable
  // without spending inference on guesses about why it was visible.
  const proposed = typeof decisions === 'function' ? decisions(semanticFacts(facts.filter(f=>!f.textOnly)).map(semanticInput)) : decisions;
  const groupIds = new Map(facts.map(f=>[f.id,f.anchor])), labels = new Map<string,string>();
  const buckets = new Map<string,Fact[]>();
  for (const f of facts) {
    const bucket = buckets.get(f.anchor);
    if (bucket) bucket.push(f); else buckets.set(f.anchor,[f]);
  }
  // Move whole buckets. A model window can only see part of a paper, and must
  // never strand the other pages or override a task correction on an unseen row.
  function merge(keys:string[],target:string, semantic = false) {
    const members = keys.flatMap(k=>buckets.get(k) ?? []);
    if (!compatible(members,semantic)) return false;
    for (const k of keys) buckets.delete(k);
    buckets.set(target,members);
    for (const f of members) groupIds.set(f.id,target);
    return true;
  }

  // Editing and resending a long request can fork the conversation. Match both ends and
  // allow only a small edit between them. Keep every question and answer at its own time.
  const recentRequests = new Map<string,{text:string;fact:Fact}>();
  for (const fact of facts) {
    const question = fact.topic?.question;
    if (!question || fact.topic?.reply || !fact.conversationId || /\[(?:链接|邮箱|已隐藏)\]/u.test(question)) continue;
    const text = question.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu,'');
    if (text.length < 80) continue;
    const key = digest(fact.source,text.slice(0,36),text.slice(-30));
    const prior = recentRequests.get(key);
    recentRequests.set(key,{text,fact});
    if (!prior || prior.fact.conversationId === fact.conversationId || Date.parse(fact.at)-Date.parse(prior.fact.at)>60_000) continue;
    let prefix=0, suffix=0;
    const shorter=Math.min(prior.text.length,text.length);
    while (prefix<shorter && prior.text[prefix]===text[prefix]) prefix++;
    while (suffix<shorter-prefix && prior.text.at(-suffix-1)===text.at(-suffix-1)) suffix++;
    if (prefix+suffix < 0.92*Math.max(text.length,prior.text.length)) continue;
    const original=groupIds.get(prior.fact.id)!;
    merge([original,fact.anchor],original);
  }

  const documents = [...buckets].filter(([,rows])=>rows[0].aliases.length);
  const papers = documents.filter(([,rows])=>rows[0].paperId);
  for (const [anchor,rows] of documents) {
    const document = rows[0];
    if (document.paperId) continue;
    const alias = normalize(document.aliases[0]);
    const matches = papers.filter(([key,group])=>normalize(group[0].aliases[0]) === alias && references(alias,alias) && compatible([...rows,...buckets.get(key)!]));
    if (matches.length === 1) merge([anchor,matches[0][0]],matches[0][0]);
  }
  const materials = new Map([...buckets].flatMap(([key,members])=>{
    const seed = members.find(f=>f.paperId) ?? members.find(f=>f.aliases.length);
    return seed ? [[key,seed] as const] : [];
  }));
  for (const f of facts) {
    if (f.aliases.length || f.textOnly) continue;
    const matches = [...materials].filter(([key,m])=>supportsMaterial(f,m) &&
      compatible([f,...buckets.get(key)!]));
    if (matches.length === 1) merge([groupIds.get(f.id)!,matches[0][0]],matches[0][0]);
  }

  // Corroborate an unassigned visit with a known document AND a recent request
  // explicitly naming it. A citation or common section title alone is insufficient.
  const identified = [...materials].flatMap(([key])=>{
    const members=buckets.get(key) ?? [];
    const document=members.find(row=>row.identifiedMaterial);
    return document ? [{key,document,members}] : [];
  });
  for (const [visit,rows] of [...buckets]) {
    if (!rows.every(row=>row.screenVisit===visit && row.visibleText && !row.manual && !row.taskId)) continue;
    const matches=identified.filter(({document})=>rows.some(row=>document.aliases.some(alias=>references(row.visibleText!,alias))));
    if (matches.length!==1) continue;
    const {key,document,members}=matches[0];
    const mentions=(text:string)=>document.aliases.some(alias=>references(text,alias));
    const close=(a:Fact,b:Fact)=>Math.abs(Date.parse(a.at)-Date.parse(b.at))<=maxEvidenceGap;
    if (members.some(row=>row.manual || row.taskId) || !rows.every(row=>mentions(row.visibleText!))) continue;
    const namedRequest=members.some(row=>row.topic && !exampleOrDesign.test(row.topic.question) && mentions(row.topic.question) &&
      rows.some(sample=>close(row,sample)));
    const observedDocument=members.some(row=>row.identifiedMaterial && rows.some(sample=>close(row,sample)));
    if (namedRequest && observedDocument) merge([key,visit],key,true);
  }

  const visitObjects = new Map<string,VisitObject>();
  for (const [key,rows] of buckets) {
    const subject=commonVisitObject(rows);
    if (subject) {visitObjects.set(key,{subject,rows});labels.set(key,'查看'+subject);}
  }

  const claimed = new Set<string>();
  const corroborated = new Map<string,{subject:string;title?:string}>();
  const local = conversationTopicLinks(semanticFacts(facts.filter(f=>!f.screenVisit)));
  for (const [index,decision] of [...local,...proposed].entries()) {
    let ids = [...new Set(decision.evidenceIds)];
    if (!ids.length || ids.some(id=>!byId.has(id) || byId.get(id)!.textOnly) ||
        (ids.length === 1 && byId.get(ids[0])!.basis !== 'visible-content')) continue;
    let keys = [...new Set(ids.map(id=>groupIds.get(id)!))];
    // Two independently unnamed visits are not one stable identity, even if
    // both expose the same topic. Do not resolve an ambiguous request by merging them.
    if (keys.filter(key=>visitObjects.has(key)).length>1) continue;
    const grounded=index>=local.length ? sourceVisitDecision(keys,buckets,visitObjects) : undefined;
    // Member support is independent of whether the proposed wording is valid.
    if (grounded) {keys=grounded.keys;ids=ids.filter(id=>keys.includes(groupIds.get(id)!));}
    const suggested=usableTitle(decision.title);
    // A single visit establishes viewing. A supported current request can add
    // a goal, while unsupported model modifiers never enter the source facts.
    const title=grounded && (keys.length===1 || !supportedVisibleThread(keys.map(key=>buckets.get(key)!),suggested ?? '')) ? grounded.title : suggested;
    const includesVisit = keys.some(key=>buckets.get(key)?.some(f=>f.screenVisit));
    const includesVisibleContent = keys.some(key=>buckets.get(key)?.some(f=>f.basis === 'visible-content'));
    if (includesVisibleContent && (index < local.length || !supportedVisibleThread(keys.map(key=>buckets.get(key)!),title ?? ''))) continue;
    // A recurring topic inside a chat may discuss the tracker itself. Material already
    // attributed by a source reference needs independent evidence to extend across apps.
    if (index < local.length && keys.some(key=>materials.has(key))) continue;
    if (keys.some(key=>claimed.has(key))) continue;
    if (!title || /(?:读完|学完|已(?:经)?(?:完成|读|提交|注册|兑换|解决|通过)|成功(?:完成|提交|注册|兑换)|\b(?:completed|finished|submitted|successfully)\b)/iu.test(title)) continue;
    // An existing thread heading is not independent evidence of a new goal.
    // Keep the narrower topic when the model simply repeats that heading.
    if (index >= local.length && keys.some(key=>labels.has(key)) &&
        ids.some(id=>normalize(byId.get(id)?.sourceHeading ?? '') === normalize(title))) continue;
    // A short model window may see only one stage of a directly requested, multi-turn goal.
    // Keep its heading and require each new source to refer to the same object independently.
    const protectedKeys = keys.filter(key=>corroborated.has(key));
    const confirmed = protectedKeys.length ? corroborated.get(protectedKeys[0]) : undefined;
    if (confirmed && keys.length > 1) {
      if (protectedKeys.length > 1) continue;
      const namedIn = (f:Fact) => normalize(f.topic ? f.topic.question + ' ' + f.topic.label : f.context);
      const established = semanticFacts(buckets.get(protectedKeys[0])!).map(namedIn);
      // A bilingual group may use a different name for the object in the proposed
      // caption. Accept it only when two existing requests also use that term.
      const terms = [confirmed.subject];
      if (!confirmed.title) {
        for (const term of storylineSubjectTerms(title)) {
          if (established.filter(text=>text.includes(term)).length >= 2) terms.push(term);
        }
      }
      if (keys.some(key=>key!==protectedKeys[0] &&
          !semanticFacts(buckets.get(key)!).every(f=>terms.some(term=>namedIn(f).includes(term))))) continue;
    }
    const ordered = keys.sort((a,b)=>buckets.get(a)![0].at.localeCompare(buckets.get(b)![0].at));
    const target = ordered.find(key=>key.startsWith('paper:')) ?? ordered.find(key=>key.startsWith('doc:')) ?? ordered[0];
    if (merge(keys,target,includesVisit)) {
      const members = buckets.get(target)!;
      const heading = confirmed?.title ?? groupHeading(title,members);
      labels.set(target,heading);
      const localSubject = index<local.length ? local[index].subject : undefined;
      if (confirmed) corroborated.set(target,confirmed);
      else if (localSubject) {
        const action = groundedTopicAction(localSubject,members.flatMap(f=>f.topic ? [f.topic] : []));
        // A specific common subject protects the membership even when a better
        // group caption can still be proposed for those same turns.
        corroborated.set(target,{subject:localSubject,...(action ? {title:heading} : {})});
      }
      if (index >= local.length) claimed.add(target);
    }
  }

  // A verified owner can connect different tools and materials offline. Keep
  // incompatible paper identities and text-only sightings in their own groups.
  const taskGroups = new Map<string,string[]>();
  for (const [key,members] of buckets) {
    if (members.some(f=>f.textOnly)) continue;
    const owner = members.find(f=>f.taskId)?.taskId;
    if (!owner) continue;
    const keys = taskGroups.get(owner) ?? [];
    keys.push(key);
    taskGroups.set(owner,keys);
  }
  for (const [owner,keys] of taskGroups) {
    if (keys.length < 2) continue;
    const target = 'task:' + digest(owner);
    const title = usableTitle(tasks.find(t=>t.id===owner)?.title);
    if (title && merge(keys,target)) labels.set(target,title);
  }

  const goals = new Map<string,ActivityStoryline>();
  let previousGroup = '', previousAt = 0, previousVisit:string | undefined;
  const gaps = (review.captureGaps ?? []).map(g=>[Date.parse(g.from),Date.parse(g.to)]).sort((a,b)=>a[0]-b[0]);
  let gap = 0;
  for (const point of points) {
    const f = point.fact;
    if (!f) { previousGroup = ''; previousVisit = undefined; continue; }
    const group = groupIds.get(f.id)!;
    let goal = goals.get(group);
    if (!goal) {
      const members = buckets.get(group)!;
      const seed = materials.get(group) ?? members.findLast(member=>member.topic?.label) ??
        members.find(member=>member.title !== '对话内容待归纳') ?? f;
      const testMaterial = seed.taskId && testTask.test(seed.taskTitle ?? '') && seed.aliases.length;
      goal = {id:group,title:testMaterial ? seed.title : labels.get(group) ?? seed.title,progress:'',segments:[],
        ...(seed.textOnly && buckets.get(group)!.every(member=>member.textOnly) ? {evidenceKind:'screen-text' as const} : {})};
      goals.set(group,goal);
    }
    if (f.taskId) { goal.taskId = f.taskId; goal.taskTitle = f.taskTitle; }
    const at = Date.parse(f.at);
    while (gap < gaps.length && gaps[gap][1] <= previousAt) gap++;
    const interrupted = gap < gaps.length && gaps[gap][0] < at && gaps[gap][1] > previousAt;
    if (previousGroup !== group || (f.screenVisit !== previousVisit && (f.screenVisit || previousVisit)) || at - previousAt > maxEvidenceGap || interrupted || !goal.segments.length) {
      goal.segments.push({from:f.at,to:f.at,evidence:[]});
    }
    const segment = goal.segments.at(-1)!;
    const evidence:ActivityStorylineEvidence = {id:f.id,at:f.at,source:f.source,description:f.description,
      ...(f.excerptLines ? {excerptLines:f.excerptLines,...(f.excerptLabel?{excerptLabel:f.excerptLabel}:{}),...(f.excerptRepeatKey?{excerptRepeatKey:f.excerptRepeatKey}:{})} : {}),
      ...(f.sourceRunId ? {sourceRunId:f.sourceRunId,sourceFrom:f.sourceFrom} : {}),
      ...(f.topic ? {origin:'ai-session' as const,basis:f.topic.reply ? 'ai-reply' as const : 'ai-question' as const} :
        {basis:f.materialSeen ? 'observed-material' as const : 'observed' as const,...(f.material ? {material:f.material} : {})})};
    segment.to = f.at;
    segment.evidence.push(evidence);
    previousGroup = group;
    previousAt = at;
    previousVisit = f.screenVisit;
  }
  for (const goal of goals.values()) {
    const rows = goal.segments.flatMap(segment=>segment.evidence.map(e=>byId.get(e.id)!));
    goal.progress = storylineProgress(rows);
  }
  return {goals:[...goals.values()], unknownCount:points.length - facts.length};
}
