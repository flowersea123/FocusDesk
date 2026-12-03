import type { AiSession } from '../../contracts/focus-review.ts';
import { isScreenTextOnly, screenActivitySummary } from '../../contracts/visible-topic.ts';
import type { ProjectStatus } from '../../contracts/project-progress.ts';
import type { ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';
import { groupAiConversations, describeConversationTurn, conversationContentTurn } from '../../contracts/ai-conversations.ts';
import type { ObservationTask } from './reading-attribution.ts';
import { publicFileCitations } from './codex-conversations.ts';
import { compatibleStudyChapter, isStudyTask, materialWindowTitle, studyTaskCandidates, supportsStudySubject } from './study-material.ts';

// Topic words alone occur in product feedback, debugging and repo discussions.
const implementation = /(?:修复|优化|修改|测试|实现|反馈).{0,18}(?:时间[轴线]|功能|应用程序|匹配|工作台|仓库|软件|代码|接口)|任务.{0,12}(?:匹配|关联不到|自动添加)|(?:focusdesk|git(?:hub)?(?: 仓库)?|pull request|\bcommit\b|codebase|bug report)/iu;
const learning = /(?:讲解|讲一[下讲]|讲第|讲知识点|继续讲|上课|课件|课堂|考试|练习|复习|学习|举例|知识点|理解|解释|例题|做题|解答|算出|怎么.{0,8}(?:算|求|理解)|对吗|为什么|teach|explain|understand|lecture|lesson|exercise|exam|am i (?:right|correct)|homework|quiz)/iu;
const continuation = /^(?:(?:请|帮我|麻烦|可以|能不能|请你)\s*)?(?:继续(?:讲(?:解|下去)?|说|解释|学习|复习)?|接着(?:讲(?:解)?|说|解释)?|往下(?:讲|说)?|(?:然后|接下来|这(?:一[题页节]|道题))呢|(?:讲解|讲|解答|解释|看)(?:一下)?(?:这(?:一[题页节]|道题|个(?:问题|知识点)?)|下一[题页节]|下一个知识点)|下一[题页节]|下一个知识点|(?:please\s+)?(?:continue(?:\s+(?:the lesson|explaining))?|go on|next(?:\s+(?:slide|page|example))?|explain this))[\s。！!？?，,]*$/iu;
const courseFileReference = /\.(?:pdf|pptx?|ppsx?|odp|key)\b/iu;
const short = (s: string, length: number) => [...s].length > length ? [...s].slice(0,length-1).join('') + '…' : s;
const clean = (s?: string) => publicFileCitations(s ?? '').replace(/\*\*|^#{1,6}\s+/gu,'').trim();

export function attributeStudyDiscussions(sessions: AiSession[], tasks: readonly ObservationTask[], records: readonly ScreenCheckpoint[]) {
  if (!sessions.length || !tasks.some(isStudyTask)) return sessions;
  // An actual filename can connect a bilingual chapter to another subject even
  // when the question never repeats the course name. Never join by timing alone.
  const owners = new Map<string,Set<string>>();
  for (const row of records) {
    if (!row.taskId || isScreenTextOnly(row)) continue;
    const file = row.activityEvidence?.title ?? row.readingDocument ?? materialWindowTitle(row.pageTitle,row.appName);
    if (!file || !file.includes('.') || file.length < 5) continue;
    const name = file.normalize('NFKC').toLowerCase();
    const ids = owners.get(name) ?? new Set();
    owners.set(name,ids.add(row.taskId));
  }
  const pending = new Map(tasks.filter(task => task.status !== 'done' && isStudyTask(task)).map(task => [task.id,task]));
  const conversationForRun = new Map<string,string>();
  const runKey = (s: AiSession) => s.appName + '\0' + s.runId;
  for (const session of sessions) {
    const id = session.conversationId;
    if (id && (!conversationForRun.has(runKey(session)) || !id.startsWith('chatgpt-local-'))) {
      conversationForRun.set(runKey(session),id);
    }
  }
  type Part = { session: AiSession; index: number };
  const conversations = new Map<string,Map<string,Part[]>>();
  for (const [index, session] of sessions.entries()) {
    const conversation = conversationForRun.get(runKey(session));
    const key = session.appName + (conversation ? '\0chat\0' + conversation : '\0run\0' + session.runId);
    const turns = conversations.get(key) ?? new Map<string,Part[]>();
    const turn = session.conversationTurnId ?? session.runId;
    const parts = turns.get(turn) ?? [];
    parts.push({session,index});
    turns.set(turn,parts);
    conversations.set(key,turns);
  }
  const attributed = [...sessions];
  for (const turns of conversations.values()) {
    const ordered = [...turns.values()].map(parts =>
      parts.sort((a,b) => a.session.from.localeCompare(b.session.from) || a.session.to.localeCompare(b.session.to)));
    ordered.sort((a,b) => a[0].session.from.localeCompare(b[0].session.from));
    let preceding: ObservationTask | undefined;
    for (const parts of ordered) {
      const latest = [...parts].reverse();
      const question = clean(latest.find(part => part.session.userExcerpt)?.session.userExcerpt);
      const answer = clean(latest.find(part => part.session.assistantExcerpt)?.session.assistantExcerpt);
      const title = latest.find(part => part.session.conversationTitle)?.session.conversationTitle ?? '';
      const followup = continuation.test(question);
      if (!question) continue;
      const evidence = [question,answer];
      const ongoingLesson = preceding && answer && compatibleStudyChapter(preceding,evidence) &&
        !evidence.some(line => courseFileReference.test(line)) && (followup || supportsStudySubject(preceding,evidence));
      if (implementation.test(question) || implementation.test(answer) ||
          (!ongoingLesson && !followup && !learning.test(question) && !learning.test(answer) && !learning.test(title))) {
        preceding = undefined;
        continue;
      }
      const candidates = new Map(studyTaskCandidates(tasks,evidence).map(task => [task.id,task]));
      const text = evidence.join(' ').normalize('NFKC').toLowerCase();
      for (const [filename, matches] of owners) {
        if (!text.includes(filename)) continue;
        for (const id of matches) {
          const owner = pending.get(id);
          if (owner && compatibleStudyChapter(owner,evidence)) candidates.set(id,owner);
        }
      }
      const task = candidates.size === 1 ? candidates.values().next().value :
        !candidates.size && ongoingLesson ? preceding : undefined;
      preceding = task;
      if (!task) continue;
      for (const {session,index} of parts) attributed[index] = {...session,taskId:task.id,taskTitle:task.title};
    }
  }
  return attributed;
}

// A reply can verify a student's concrete answer. A question, request to solve
// a problem, or a tutor's worked example never establishes a completed exercise.
function acknowledgedAnswer(question: string, answer: string) {
  if (/(?:不完全正确|不够准确|不正确|答错|还需纠正|not (?:quite |entirely )?(?:right|correct))/iu.test(answer)) return;
  if (!/^(?:完全正确(?=[，。！\s]|$)|正确(?=[，。！\s]|$)|你(?:说|算|理解|答)[得的]?对|你的.{0,12}(?:正确|对了)|对[。，！]|答对了|(?:yes[,!] (?:that['’]s|you['’]re) (?:right|correct)|(?:that['’]s |you['’]re )?(?:correct|exactly)[.!]))/iu.test(answer)) return;
  const statement = question.replace(/(?:[，。！？\s]+(?:我(?:的)?(?:这[样么])?(?:理解|算|解|说|答)(?:得|的)?对吗|[这那]样对吗|对吗)|[.?\s]+(?:am i (?:right|correct)|is that (?:right|correct)))[？?]?$/iu,'').trim();
  // Ask for corroboration or explicitly submit an answer; agreeing to study is not answering.
  if (statement === question && !/(?:我的(?:解答|答案|计算)|我算[得出]|my (?:answer|solution) is)/iu.test(question)) return;
  if (!statement || [...statement].length < 8 || /[?？]|(?:请问|解答|帮我|请你|能否|能不能|怎么|是否|为什么)/iu.test(statement)) return;
  return '已作答（助手反馈正确）：「' + short(statement,85) + '」';
}

export function addStudyActivities(statuses: ProjectStatus[], tasks: readonly ObservationTask[], records: ScreenCheckpoint[], sessions: AiSession[], now: number) {
  const selected = new Set([...records.filter(row=>row.attribution?.manual),...sessions].map(row=>row.taskId));
  const study = new Map(statuses.filter(s => selected.has(s.taskId) || tasks.some(t => t.id === s.taskId && isStudyTask(t))).map(s => [s.taskId,s]));
  if (!study.size) return;
  const discussions = new Set<NonNullable<ProjectStatus['studyActivities']>[number]>();
  const activity = (status: ProjectStatus, at: string, text: string, source: string) => {
    const row = {at,text,source};
    (status.studyActivities ??= []).push(row);
    return row;
  };
  for (const row of records) {
    const status = row.taskId && study.get(row.taskId);
    if (!status || Date.parse(row.capturedAt) > now) continue;
    if (!row.attribution?.manual && (row.source !== 'automatic' || !(row.activityEvidence || row.readingDocument || materialWindowTitle(row.pageTitle,row.appName)))) continue;
    activity(status,row.capturedAt,screenActivitySummary(row),row.detailSource === 'window-title' ? '窗口标题' : '屏幕记录');
  }
  for (const chat of groupAiConversations(sessions)) {
    for (const raw of chat.turns) {
      const turn = conversationContentTurn(raw,{now});
      const status = turn.taskId && study.get(turn.taskId);
      if (!status || !turn.userExcerpt) continue;
      const question = clean(turn.userExcerpt), answer = clean(turn.assistantExcerpt);
      const note = acknowledgedAnswer(question,answer);
      const text = turn.turnSummary || !note ? describeConversationTurn(turn,chat.sourceTitle) : note;
      discussions.add(activity(status,new Date(turn.assistantExcerpt ? turn.to : turn.from).toISOString(),text,chat.appName));
      if (note && !status.accomplishments?.some(a => a.text === note)) {
        (status.accomplishments ??= []).push({text:note,source:'automatic',removable:false});
      }
    }
  }
  for (const status of study.values()) {
    if (!status.studyActivities) continue;
    const sorted = status.studyActivities.sort((a,b) => b.at.localeCompare(a.at));
    status.studyActivities = sorted.filter((row,i) => !i || discussions.has(row) || row.text !== sorted[i-1].text || row.source !== sorted[i-1].source).slice(0,40);
  }
}
