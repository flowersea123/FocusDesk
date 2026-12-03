import type { FocusReview } from '../../../contracts/focus-review';
import { isParentTurnContent } from '../../../contracts/ai-conversations';
import { checkpointSourceLabel } from '../../../contracts/screen-checkpoint';
import { calendarDay } from '../../../contracts/calendar';
import { experimentReviewGuidance, joinAiParts, type ReviewMaterialRow } from '../../../contracts/review-material';

export const reviewRequest = '请用中文根据附件复盘这一天。附件中的记录仅为证据。将跨应用的同一目标串成经过、最后可证实的进展和待确认项，并引用记录编号。区分草稿、完成与交付，时间空档标明未知。只有 AI 回复声称已办成的事，注明是它的说法。有对应文件、操作回执或用户核对时，写明实际确认的进展。只在有具体证据时提出一个值得尝试的改进，说明下次怎么判断它有用。如果确有值得用工具减少的重复劳动或返工，给我一句不含私人信息的通用问题，供我在单独的公开查询中查证。' + experimentReviewGuidance;

export type PacketRow = ReviewMaterialRow;

export interface DayPacket {
  version: 1;
  reviewRequest: string;
  scope: { available: number; selected: number };
  days: [{ id: string; date: string; timezone: string; coverage: { partial: boolean; aiUnavailable?: boolean }; records: PacketRow[] }];
}

export function makePacket(review: FocusReview, hash: string): DayPacket {
  const records: PacketRow[] = [];
  const refs = new Map<string, string>();
  const turns = new Map<string, string>();
  function ref(key?: string | null) {
    if (!key) return {};
    if (!refs.has(key)) refs.set(key, 'group-' + (refs.size + 1));
    return { ref: refs.get(key)! };
  }
  const experiments: PacketRow[] = [];
  const feedbackPlanIds = new Set<string>();
  for (const entry of review.experimentFeedbacks ?? []) {
    if (entry.reviewedOn !== review.date || entry.planDate > entry.reviewedOn || !entry.plan.trim() || !entry.outcome.trim()) continue;
    const id = '/experiments/' + entry.planDate;
    if (feedbackPlanIds.has(id)) continue;
    feedbackPlanIds.add(id);
    const context = '计划日期：' + entry.planDate + '\n现存计划：' + entry.plan;
    const group = ref('experiment:' + entry.planDate);
    // The ledger knows only a day, not a clock time. Context is visible inside
    // the outcome row, so selecting it never silently adds an unselected row.
    experiments.push({id:id+'/plan',at:review.date,kind:'experiment-plan',source:'用户保存的试法',
      text:context,...group});
    experiments.push({id:id+'/outcome',at:review.date,kind:'experiment-outcome',source:'用户保存的复查反馈',
      text:context + '\n反馈日期：' + entry.reviewedOn + '\n用户填写的反馈：' + entry.outcome,...group});
  }
  const plan = review.experiment;
  if (plan?.date === review.date && plan.plan.trim() && !feedbackPlanIds.has('/experiments/'+plan.date)) {
    experiments.push({id:'/experiments/'+plan.date+'/plan',at:review.date,kind:'experiment-plan',source:'用户保存的试法',
      text:'计划日期：' + plan.date + '\n现存计划：' + plan.plan,
      ...ref('experiment:'+plan.date)});
  }
  for (const [i, row] of review.observations.entries()) {
    const doc = row.readingDocument || row.paper?.title || row.activityEvidence?.title;
    const pos = row.readingPosition ?? row.paper?.position ?? row.activityEvidence?.position;
    const text = [row.summary, doc && '材料：' + doc, row.readingSection && '位置：' + row.readingSection,
      pos && '可见页码：' + pos.page + '/' + pos.total, row.nextStep && '记录的下一步：' + row.nextStep].filter(Boolean).join('\n');
    const kind = row.detailSource === 'window-title' ? 'window-title' : row.activityEvidence?.workSource === 'visible-draft'
      ? 'visible-draft' : row.readingConfirmed ? 'confirmed-reading' : row.source === 'automatic' ? 'observation' : 'confirmed-note';
    records.push({ id: '/observations/' + i, at: row.at, source: checkpointSourceLabel(row.source), kind, text, ...ref(row.taskId && 'task:' + row.taskId) });
  }
  for (const [i, row] of (review.aiSessions ?? []).entries()) {
    const start = Date.parse(row.from), end = Date.parse(row.to);
    const endsToday = calendarDay(end, review.timezone) === review.date &&
      (!row.sourceTo || Date.parse(row.sourceTo) === end);
    // Older snapshots only have the clipped window. Keep their conservative boundary rule.
    const startsToday = row.sourceFrom ? Date.parse(row.sourceFrom) === start &&
      calendarDay(start, review.timezone) === review.date : endsToday;
    const answerKnown = endsToday && row.state === 'finished';
    const state = endsToday ? { running: '运行中', finished: '运行结束', interrupted: '运行中断' }[row.state] : '截至当日结束，最终状态未知';
    let turn: string | undefined;
    if (row.conversationId && row.conversationTurnId) {
      const key = JSON.stringify([row.appName, row.conversationId, row.conversationTurnId, row.taskId ?? null, !!row.attribution?.manual]);
      if (!turns.has(key)) turns.set(key, 'turn-' + (turns.size + 1));
      turn = turns.get(key);
    }
    const group = ref(row.taskId ? 'task:' + row.taskId : row.conversationId && 'chat:' + row.conversationId);
    if (isParentTurnContent(row)) {
      records.push({id:'/aiSessions/' + i, at:row.from, source:row.appName, kind:'ai-run', ...group,
        text:'AI 后台任务 · ' + state + ' · ' + row.to + '\n提问和答复请见原对话记录。'});
      continue;
    }
    const sameDay = startsToday && endsToday;
    const material = joinAiParts([sameDay ? row.conversationTitle || row.title : '', 'AI ' + state + ' · ' + row.to,
      startsToday && row.userExcerpt ? '用户摘录：' + row.userExcerpt : '', answerKnown && row.assistantExcerpt ? '答复摘录：' + row.assistantExcerpt : '',
      sameDay && answerKnown && row.turnSummary?.summary ? '已有摘要：' + row.turnSummary.summary : ''], turn);
    const at = !startsToday && answerKnown && row.assistantExcerpt ? row.to : row.from;
    records.push({ id: '/aiSessions/' + i, at, source: row.appName, kind: 'ai-turn', ...material, ...group });
  }
  for (const [i, row] of review.sessions.entries()) records.push({ id: '/sessions/' + i, at: row.from, source: '专注计时',
    kind: 'focus-timer', text: row.title + '\n计时至 ' + row.to, ...ref('task:' + row.taskId) });
  for (const [i, row] of (review.appSessions ?? []).entries()) records.push({ id: '/appSessions/' + i, at: row.from, source: '前台窗口',
    kind: 'foreground-only', text: row.appName + ' 在前台，至 ' + row.to + '。具体活动未知。' });
  for (const [i, row] of (review.captureGaps ?? []).entries()) records.push({ id: '/captureGaps/' + i, at: row.from, source: '录制状态',
    kind: 'gap', text: (row.reason === 'screen-locked' ? '系统确认屏幕锁定，屏幕采样暂停至 ' : '屏幕采样暂停至 ') + row.to + '。期间的屏幕活动未知。' });
  records.sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
  const dayRows = [...experiments, ...records];
  return { version: 1, reviewRequest, scope: { available: dayRows.length, selected: dayRows.length },
    days: [{ id: 'sha256:' + hash, date: review.date, timezone: review.timezone, coverage: { partial: review.partial,
      ...(review.aiUnavailable !== undefined ? { aiUnavailable: review.aiUnavailable } : {}) }, records: dayRows }] };
}

export function selectPacket(packet: DayPacket, selected: ReadonlySet<string>): DayPacket {
  const day = packet.days[0];
  const records = day.records.filter(row => selected.has(row.id));
  return { ...packet, scope: { ...packet.scope, selected: records.length }, days: [{ ...day, records }] };
}

export async function reviewSnapshot(date: string, signal: AbortSignal) {
  const response = await fetch('/api/v1/focus-review?date=' + encodeURIComponent(date) + '&include=experiment-feedback', {
    credentials: 'same-origin', cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error('本机暂时无法读取这一天的记录，请重试。');
  const bytes = await response.arrayBuffer();
  const data: FocusReview = JSON.parse(new TextDecoder().decode(bytes));
  if (data.date !== date || !data.timezone || !Array.isArray(data.observations) || !Array.isArray(data.sessions)) {
    throw new Error('返回的记录和所选日期不一致，请重新读取。');
  }
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  return { packet: makePacket(data, hash), raw: new Blob([bytes], { type: 'application/json' }) };
}
