import { isScreenTextOnly, observedScreenTopic } from '../../contracts/visible-topic.ts';
import { groupAiConversations, describeConversationTurn, conversationContentTurn } from '../../contracts/ai-conversations.ts';
import { screenExcerptCaption, screenReviewObservations, type AiSession, type DailyWorkActivity, type ReviewObservation } from '../../contracts/focus-review.ts';
import type { ActivityEvidence } from '../../contracts/screen-checkpoint.ts';
import { materialWindowTitle } from './study-material.ts';
import type { ObservationTask } from './reading-attribution.ts';
import { paperIdKey, paperWindowTitle } from './arxiv-paper.ts';

const key = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const generic = /^(?:chatgpt|codex|new chat|untitled|document|homework|assignment|slide[s]?|pptx?|pdf|work|introduction|background|summary|新对话|新聊天|未命名(?:对话|文档)?|作业|练习|课件|学习|复习|文档|目录|引言|总结|网页对话)$/iu;
const genericSection = /^(?:chapter|section|lesson|第)\s*(?:[\divx一二三四五六七八九十百]+|one|two|three|four|five)(?:\s*[章节课])?$/iu;
type WorkItem = DailyWorkActivity['completedItems'][number];
type Group = { activity: DailyWorkActivity; completed: Set<string>; answered: Map<string,WorkItem>; aliases: Set<string> };

// Normalize simple question labels without collapsing subparts or other kinds of numbered items.
function itemId(document: string, label: string) {
  const text = key(label);
  const number = /^(?:q(?:uestion)?\.?\s*#?\s*(\d+(?:\.\d+)*)|第\s*(\d+(?:\.\d+)*)\s*题)$/u.exec(text);
  return JSON.stringify([document, number ? 'question ' + (number[1] ?? number[2]) : text]);
}

function material(row: ReviewObservation, paperTitles: Map<string,string>): ActivityEvidence | undefined {
  if (row.activityEvidence) return row.activityEvidence;
  if (row.paper) return { kind:'reading',
    title:paperTitles.get(paperIdKey(row.paper.id)) ?? 'arXiv:' + row.paper.id, section:row.readingSection };
  if (row.readingDocument && (row.readingSection || row.readingPosition)) {
    return { kind:'reading', title:row.readingDocument, section:row.readingSection };
  }
}

// Match a quoted name or topic, without matching e.g. "art" inside "Cartesian".
function mentions(text: string, alias: string): boolean {
  if (!alias || generic.test(alias) || !/[\p{L}]/u.test(alias) || alias.length < 2) return false;
  for (let at=text.indexOf(alias); at !== -1; at=text.indexOf(alias, at + alias.length)) {
    const left = !/[a-z0-9]/u.test(alias[0]) || !/[a-z0-9]/u.test(text[at-1] ?? '');
    const right = !/[a-z0-9]/u.test(alias.at(-1)!) || !/[a-z0-9]/u.test(text[at+alias.length] ?? '');
    if (left && right) return true;
  }
  return false;
}

function matchingGroup(groups: Group[], text: string): Group | undefined {
  const normalized = key(text);
  const matches = groups.filter(group => [...group.aliases].some(alias => mentions(normalized,alias)));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Deduplicated daily outcomes and a chronology of the material and actual conversation excerpts supporting them. */
export function dailyWork(observations: ReviewObservation[], sessions: AiSession[], tasks: readonly ObservationTask[] = [], day?:{date?:string;timezone?:string}): DailyWorkActivity[] {
  observations=screenReviewObservations(observations,day ?? {});
  const groups = new Map<string,Group>();
  function group(id: string, title: string): Group {
    if (!groups.has(id)) groups.set(id, {activity:{title,completedItems:[],events:[]},
      completed:new Set(), answered:new Map(), aliases:new Set()});
    return groups.get(id)!;
  }

  const titles = new Map<string,string>();
  for (const row of observations) if (row.paper?.title) titles.set(paperIdKey(row.paper.id), row.paper.title);
  const materials = observations.flatMap(row => {
    if (isScreenTextOnly(row) || row.activityEvidence?.readingSource === 'visible-content') return [];
    const filename = row.taskId && (materialWindowTitle(row.pageTitle,row.appName) ?? paperWindowTitle(row));
    const detail: ActivityEvidence | undefined = material(row,titles) ?? (filename ? {kind:'reading' as const, title:filename} : undefined);
    return detail ? [{row, detail}] : [];
  });
  // An unlabelled later observation may reuse the same document. Only carry the
  // subject across if this title identifies exactly one subject that day.
  const subjects = new Map<string,Map<string,string>>();
  for (const {detail} of materials) {
    if (!detail.subject) continue;
    const doc = key(detail.title);
    if (!subjects.has(doc)) subjects.set(doc,new Map());
    subjects.get(doc)!.set(key(detail.subject), detail.subject);
  }
  for (const {row, detail} of materials) {
    const doc = key(detail.title), known = subjects.get(doc);
    const subject = detail.subject ?? (known?.size === 1 ? known.values().next().value : undefined);
    const task = tasks.find(t => t.id === row.taskId);
    const g = task ? group('task:' + task.id,task.title) : group(subject ? 'subject:' + key(subject) : 'document:' + doc, subject ?? detail.title);
    if (!genericSection.test(doc)) g.aliases.add(doc);
    // An explicit filename remains matchable even when the bare stem is only "Chapter One".
    const stem = doc.replace(/\.(?:pptx?|pdf|docx?|xlsx?|md|txt)$/u,'');
    if (!genericSection.test(stem)) g.aliases.add(stem);
    if (subject) g.aliases.add(key(subject));
    if (detail.section && !genericSection.test(detail.section)) g.aliases.add(key(detail.section));

    const labels = detail.kind === 'work' ? detail.completedItems ?? [] : [];
    for (const label of labels) {
      const id = itemId(doc,label);
      if (!g.completed.has(id)) {
        g.completed.add(id);
        g.answered.delete(id);
        g.activity.completedItems.push({document:detail.title,label});
      }
    }
    const markedHere = new Set(labels.map(label => itemId(doc,label)));
    const answered = detail.kind === 'work' ? (detail.answeredItems ?? []).filter(label => !markedHere.has(itemId(doc,label))) : [];
    for (const label of answered) {
      const id = itemId(doc,label);
      if (!g.completed.has(id) && !g.answered.has(id)) g.answered.set(id,{document:detail.title,label});
    }
    const location = row.paper?.position ?? row.readingPosition ?? detail.position;
    const text = (row.detailSource === 'window-title' ? '打开《' + detail.title + '》' :
      detail.readingSource === 'ai-reply' ? '查看 AI 讲解 · ' + detail.title :
      detail.readingSource === 'visible-topic' ? '查看学习内容 · ' + detail.title : '查看《' + detail.title + '》') + (row.paper?.view === 'abstract' ? '的摘要' : '') +
      (detail.section ? ' · ' + detail.section : '') +
      (location ? ' · 第 ' + location.page + ' / ' + location.total + ' 页' : '') +
      (labels.length ? ' · 有完成标记：' + labels.join('、') : '') +
      (answered.length ? ' · 可见作答：' + answered.join('、') : '');
    g.activity.events.push({at:row.at, kind:detail.kind, text,
      source:row.source === 'automatic' ? '屏幕记录' : '手动确认', evidence:row.summary});
  }

  const materialGroups = [...groups].filter(([id]) => !id.startsWith('task:')).map(([,group]) => group);
  for (const row of observations) {
    const detail=row.activityEvidence;
    if (detail?.readingSource==='visible-content' && detail.visibleLines?.length) {
      const caption=screenExcerptCaption(detail);
      const task=tasks.find(t=>t.id===row.taskId);
      if (caption.weak && !task) continue;
      const g=task ? group('task:'+task.id,task.title) : group('screen:'+JSON.stringify([row.appName,detail.title]),detail.title);
      g.activity.events.push({at:row.at,kind:'reading',source:row.appName ?? '屏幕记录',
        text:[caption.text,...detail.visibleLines].join(' · '),evidence:row.summary});
      continue;
    }
    const topic = observedScreenTopic(row);
    if (topic !== undefined) {
      if (topic) {
        const task = tasks.find(t => t.id === row.taskId);
        const g = task ? group('task:' + task.id,task.title) : group('text:' + key(topic),topic);
        g.activity.events.push({at:row.at,kind:'reading',text:'画面文字 · ' + topic,source:row.appName || '屏幕记录',evidence:row.summary});
      }
      continue;
    }
    const explicit = row.attribution?.manual && tasks.find(t => t.id === row.taskId);
    if (explicit && !materials.some(m => m.row === row)) {
      group('task:' + explicit.id,explicit.title).activity.events.push({at:row.at,kind:'work',text:row.summary,source:row.appName ?? '手动记录',evidence:row.summary});
      continue;
    }
    if (row.taskId || row.source === 'automatic' || material(row,titles)) continue;
    group('manual','手动记录').activity.events.push({at:row.at,kind:'work',text:row.summary,source:'手动确认',evidence:row.summary});
  }
  for (const chat of groupAiConversations(sessions,day)) {
    const explicitTitle = chat.sourceTitle && !generic.test(chat.sourceTitle) ? chat.sourceTitle : '';
    for (const raw of chat.turns) {
      const turn = conversationContentTurn(raw,day);
      const question = turn.userExcerpt?.trim(), answer = turn.assistantExcerpt?.trim();
      // Inherited or out-of-day excerpts remain available in the conversation,
      // but an empty run cannot give them a new date in the daily chronology.
      if (!question && !answer && (!explicitTitle || raw.userExcerpt || raw.assistantExcerpt)) continue;
      const excerpt = [question,answer].filter(Boolean).join(' ');
      const task = tasks.find(t => t.id === turn.taskId);
      const target = turn.taskId ? group('task:' + turn.taskId,task?.title ?? turn.taskTitle ?? '已移除的任务') : turn.attribution?.manual ? undefined : matchingGroup(materialGroups,[excerpt,explicitTitle].join(' '));
      const title = explicitTitle || turn.turnSummary?.title || chat.appName + ' 对话';
      const ownKey = chat.linked ? chat.key : chat.key + ':' + turn.id;
      const g = target ?? group('conversation:' + ownKey,title);
      const evidence = [explicitTitle && '对话《' + explicitTitle + '》', question && '提问：' + question, answer && '回复：' + answer].filter(Boolean).join('\n');
      const text = describeConversationTurn(turn,explicitTitle);
      g.activity.events.push({at:new Date(turn.assistantExcerpt ? turn.to : turn.from).toISOString(),kind:'discussion', text,
        source:chat.appName, evidence});
    }
  }
  const activities = [...groups.values()].map(g => {
    const a = g.activity;
    if (g.answered.size) a.answeredItems = [...g.answered.values()];
    a.events.sort((x,y) => x.at.localeCompare(y.at));
    // Keep the first source when the same material stays on screen. A new page,
    // completion mark or intervening discussion starts a separate timeline entry.
    a.events = a.events.filter((e,i,events) => i === 0 || e.kind === 'discussion' ||
      e.source !== events[i-1].source || e.text !== events[i-1].text || e.kind !== events[i-1].kind);
    return a;
  });
  return activities.sort((a,b) => a.events[0].at.localeCompare(b.events[0].at));
}
