import type { TimelineEntry, TimelineTrack } from './ActivityTimeline';
import { isPartialWindowFallback } from '../../contracts/focus-review';
import { observedScreenTopic } from '../../contracts/visible-topic';
import type { ConversationTurn } from '../../contracts/ai-conversations';
import { isReaderObservation, readerPageSummary } from '../../contracts/screen-checkpoint';

export function pageIdentity(title:string) {
  const clean = title.replace(/\s+(?:[-–—|])\s+(Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Chromium|Safari)(?:\s.*)?$/i,'').trim();
  const parts = clean.split(/\s+[|｜–—-]\s+|\s*[|｜]\s*/u);
  const suffix = parts.at(-1)?.trim() ?? '';
  const domain = /^(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?::\d+)?(?:[/?#][^\s]*)?$/i;
  const site = /^alphaxiv$/i.test(suffix) ? 'alphaxiv.org' : domain.exec(suffix)?.[1]?.toLowerCase().replace(/^www\./,'');
  return {site, title:site && parts.length > 1 ? parts.slice(0,-1).join(' · ') : clean};
}

export function usefulPageTitle(title:string, app:string) {
  return title && title.toLowerCase() !== app.toLowerCase() &&
    !/^(?:(?:codex|chatgpt)\s*[-|·:]?\s*)?(?:new tab|untitled(?: chat)?|new chat|新标签页|未命名(?:对话)?|新对话|about:blank)$/iu.test(title) ? title : '';
}

export function sourceOf(point:TimelineEntry, app:string) {
  const prefix = app + ' 的前台页面标题为「';
  const archived = point.detail.startsWith(prefix) && point.detail.endsWith('」。') ? point.detail.slice(prefix.length,-2) : '';
  const tagged = /^(?:窗口标题|页面标题|Window title)\s*[：:]\s*(.+)$/i.exec(point.detail)?.[1];
  return {...pageIdentity(point.pageTitle || archived || tagged || ''), titleOnly:Boolean(point.observation?.detailSource === 'window-title' || archived || tagged || point.detail === app + ' 位于前台。')};
}

// This is a recorder-generated fallback stored by older Hubs. A manually written note stays visible.
export function onlyPartialObservation(entry:TimelineEntry) {
  const o = entry.observation;
  return o?.source === 'automatic' && !o.activityEvidence && !o.paper && !o.readingDocument && !o.pageTitle &&
    isPartialWindowFallback(o.summary);
}

export type ActivityContent = {
  title:string; detail:string; source:string; task?:string; at:number; until:number;
  row:TimelineTrack; entry?:TimelineEntry; turnId?:string; identity:string; keywords:string;
};

function observationContent(row:TimelineTrack, e:TimelineEntry, taskNames:Map<string,string>):ActivityContent | undefined {
  const o = e.observation;
  if (!o || onlyPartialObservation(e)) return;
  const material = o.activityEvidence;
  const document = material?.title || o.readingDocument || o.paper?.title || (o.paper && 'arXiv:' + o.paper.id);
  const section = material?.section || o.readingSection;
  const position = o.paper?.position || o.readingPosition || material?.position;
  const page = sourceOf(e,row.name);
  const pageName = usefulPageTitle(page.title,row.name);
  const task = o.taskId ? taskNames.get(o.taskId) : undefined;
  let title = '', detail = '';
  const done = material?.completedItems ?? [], answered = material?.answeredItems ?? [];
  if (material?.readingSource === 'visible-content' && material.visibleLines?.length) {
    title = material.title;
    detail = material.visibleLines.join(' · ');
  } else if (material?.readingSource === 'visible-topic') {
    const topic = observedScreenTopic(o);
    if (!topic) return;
    title = '画面文字 · ' + topic;
  } else if (document) {
    const where = [section, position && ('第 ' + position.page + ' / ' + position.total + ' 页')].filter(Boolean).join(' · ');
    title = (page.titleOnly ? '打开《' : '查看《') + document + '》' + (where ? ' · ' + where : '');
    if (material?.readingSource === 'ai-reply') title = '查看 AI 讲解 · ' + document;
    if (answered.length || done.length) {
      const action = [answered.length && '可见作答 ' + answered.join('、'), done.length && '带完成标记 ' + done.join('、')].filter(Boolean).join('；');
      title = '《' + document + '》 · ' + action;
    }
    detail = page.titleOnly || title === o.summary ? '' : o.summary;
    if (position && isReaderObservation(o)) {
      const repeated = readerPageSummary(document, position);
      if (detail.startsWith(repeated)) detail = detail.slice(repeated.length).trim();
    }
  } else if (page.titleOnly) {
    if (!pageName) return;
    title = '打开「' + pageName + '」';
  } else {
    title = o.summary.trim() || pageName;
    detail = pageName && !title.includes(pageName) ? pageName : '';
  }
  if (!title) return;
  const source = [o.appName, page.titleOnly ? '窗口标题' : e.source].filter(Boolean).join(' · ');
  const subject = material?.readingSource === 'visible-topic' ? title : document || pageName || title;
  return {row,entry:e,title,detail,at:e.start,until:e.end,task,source,
    identity:'observation:' + JSON.stringify([row.id,task,material?.readingSource,subject,section,position?.page,position?.total,[...answered].sort(),[...done].sort()]),
    keywords:[title,detail,document,material?.subject,o.summary,o.pageTitle,task,source].filter(Boolean).join(' ')};
}

function turnContent(row:TimelineTrack, turn:ConversationTurn, taskNames:Map<string,string>):ActivityContent | undefined {
  const chat = row.conversation!;
  const task = turn.taskTitle || (turn.taskId ? taskNames.get(turn.taskId) : undefined);
  const summary = turn.turnSummary;
  const conversationSummary = chat.turns.length === 1 ? row.summary : undefined;
  const hasText = Boolean(turn.userExcerpt || turn.assistantExcerpt);
  const named = chat.sourceTitle;
  if (!summary && !conversationSummary && !hasText && !named) return;
  const title = summary?.title || conversationSummary || (named ? '对话「' + named + '」' : 'AI 对话');
  const detail = summary ? summary.summary || (turn.assistantExcerpt ? '暂无答复小结' : '仅记录到提问，暂无答复小结') :
    conversationSummary ? '' : hasText ? '本轮待总结' : '仅记录到 AI 运行，暂无消息内容';
  return {row,turnId:turn.id,title,detail,at:turn.from,until:turn.to,task,source:chat.appName,
    identity:'chat:' + JSON.stringify([chat.key,turn.id]),
    keywords:[title,detail,turn.userExcerpt,turn.assistantExcerpt,chat.title,task,chat.appName].filter(Boolean).join(' ')};
}

export function activityContents(rows:TimelineTrack[], taskNames:Map<string,string>) {
  const items: ActivityContent[] = [];
  for (const row of rows) {
    if (row.conversation) {
      for (const turn of row.conversation.turns) {
        const content = turnContent(row,turn,taskNames);
        if (content) items.push(content);
      }
      continue;
    }
    if (row.kind !== 'app') continue;
    const observations = row.entries.flatMap(entry => observationContent(row,entry,taskNames) ?? []);
    items.push(...observations);
    let point = 0;
    for (const entry of row.entries) {
      if (entry.kind !== 'app') continue;
      while (point < observations.length && observations[point].at < entry.start) point++;
      if (point < observations.length && observations[point].at <= entry.end) continue;
      const title = row.name + ' 位于前台';
      items.push({row,entry,title,detail:'仅记录到前台时长，未取得页面内容',source:row.name,at:entry.start,until:entry.end,
        identity:'app:' + row.id,keywords:title});
    }
  }
  return items.sort((a,b) => b.at-a.at || b.until-a.until);
}

export function latestTopics(items:ActivityContent[]) {
  return items.filter((item,i) => i === 0 || item.identity !== items[i-1].identity ||
    items[i-1].at - item.until > 5 * 60_000);
}

// Match either language of common statistics terms while keeping the original excerpt intact.
const terminology = [
  ['应用统计','applied statistics'],
  ['参数估计','parameter estimation'],
  ['点估计','point estimation','point estimator'],
  ['区间估计','interval estimation'],
  ['置信区间','confidence intervals','confidence interval'],
  ['抽样分布','sampling distributions','sampling distribution'],
  ['抽样偏差','抽样偏倚','sampling bias'],
  ['样本均值','sample mean'],
  ['样本方差','sample variance'],
  ['标准误','standard error'],
  ['假设检验','hypothesis testing','hypothesis test'],
  ['无偏估计','unbiased estimator','unbiased estimation'],
  ['极大似然估计','maximum likelihood estimation'],
  ['方差分析','analysis of variance','anova'],
];
const normalized = (value:string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();

export function matchActivityText(text:string, query:string):string | undefined {
  const source = normalized(text), terms = normalized(query);
  if (!terms) return;
  // Replace complete phrases in the query before splitting words so English multiword searches work in Chinese records as well.
  const hints:string[] = [];
  let remaining = terms;
  for (const group of terminology) {
    const asked = group.find(name => remaining.includes(name));
    if (!asked) continue;
    const found = group.find(name => source.includes(name));
    if (!found) continue;
    if (!source.includes(asked)) hints.push(asked + '（' + found + '）');
    remaining = remaining.replaceAll(asked,' ');
  }
  const words = remaining.trim().split(/\s+/u).filter(Boolean);
  return words.every(w => source.includes(w)) ? hints.join(' · ') : undefined;
}
