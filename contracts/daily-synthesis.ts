import { dayActivityBlocks, dayActivityReading } from './day-activity.ts';
import { isScreenTextOnly, observedScreenTopic } from './visible-topic.ts';
import { screenReviewObservations, type DailyWorkActivity, type FocusReview, type ReviewObservation } from './focus-review.ts';

export interface SynthesisObservation extends ReviewObservation {
  sourceLabel?: string;
  /** Verbatim conversation excerpts, including answers longer than the timeline preview. */
  sourceQuote?: string;
  workEvent?: { group: number; kind: DailyWorkActivity['events'][number]['kind']; text: string };
  /** The group's daily, de-duplicated outcomes. Stored once so both clients hash the exact item identities. */
  workItems?: Pick<DailyWorkActivity,'completedItems' | 'answeredItems'>;
}

function workEvidence(review: Pick<FocusReview, 'observations' | 'workActivities'>): SynthesisObservation[] {
  if (!review.workActivities?.length) return review.observations;
  const records = new Map<string, SynthesisObservation>();
  const byTime = new Map<string, ReviewObservation[]>();
  for (const row of review.observations) {
    records.set(row.id, row);
    const at = byTime.get(row.at) ?? [];
    at.push(row);
    byTime.set(row.at, at);
  }
  for (const [group, activity] of review.workActivities.entries()) {
    let needsItems = Boolean(activity.completedItems.length || activity.answeredItems?.length);
    for (const event of activity.events) {
      const candidates = event.kind === 'discussion' ? [] : byTime.get(event.at) ?? [];
      const original = candidates.find(row => row.summary === event.evidence) ??
        (candidates.length === 1 ? candidates[0] : undefined);
      const screenTopic = original && observedScreenTopic(original);
      const id = original?.id ?? JSON.stringify([activity.title, event.at, event.kind, event.source, event.text]);
      records.set(id, {
        ...original, id, at: event.at, summary:screenTopic ? '画面文字 · ' + screenTopic : activity.title + ' · ' + event.text,
        ...(screenTopic && original?.activityEvidence ? {activityEvidence:{...original.activityEvidence,title:screenTopic}} : {}),
        source: original?.source ?? 'automatic', sourceLabel: event.source,
        ...(event.kind === 'discussion' ? { sourceQuote: event.evidence } : {}),
        workEvent: {group,kind:event.kind,text:event.text},
        ...(needsItems && event.kind === 'work' ? {workItems:{completedItems:activity.completedItems, answeredItems:activity.answeredItems}} : {}),
      });
      if (event.kind === 'work') needsItems = false;
    }
  }
  return [...records.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

type Review = Pick<FocusReview,'observations'|'workActivities'|'storylines'|'captureGaps'> & Partial<Pick<FocusReview,'sessions'|'date'|'timezone'>>;

/** The dashboard and Hub hash the same evidence. Archived reviews without a
 * storyline projection retain their original citations and revision. */
export function synthesisEvidence(review: Review): SynthesisObservation[] {
  review = {...review,observations:screenReviewObservations(review.observations,review)};
  const rows = workEvidence(review);
  if (!review.storylines) return rows;

  const supported = new Set<string>();
  const discussions: SynthesisObservation[] = [];
  for (const block of dayActivityBlocks(review.storylines,review.sessions,review.captureGaps)) {
    if (block.kind !== 'goal') continue;
    for (const segment of block.segments) {
      for (const point of segment.evidence) {
        if (supported.has(point.id)) continue;
        supported.add(point.id);
      }
    }
  }
  // A sourced question or finished reply is useful on its own. It need not
  // establish a sustained user-work interval to enter the local daily digest.
  const seenDiscussions = new Set<string>();
  const materialIds = new Set<string>();
  for (const goal of review.storylines.goals) for (const segment of goal.segments) for (const point of segment.evidence) {
    if (point.basis === 'observed-material') materialIds.add(point.id);
    if (point.origin !== 'ai-session' || seenDiscussions.has(point.id) || !point.source.trim() ||
        /^(?:仅记录到|讨论《[^》]+》[。.]?$|有(?:问答|提问)记录，(?:具体进展待核对|结果待确认))/u.test(point.description)) continue;
    seenDiscussions.add(point.id);
    discussions.push({id:point.id,at:point.at,source:'automatic',sourceLabel:point.source,
      // A role-labelled excerpt already identifies its source. An inherited chat title can describe a different turn.
      summary:point.basis === 'ai-question' || point.basis === 'ai-reply' ? point.description : goal.title + ' · ' + point.description});
  }
  const originals = new Map(review.observations.map(row=>[row.id,row]));
  const concrete = rows.filter(row=>{
    const original = originals.get(row.id);
    if (!original) return false;
    if (original.source !== 'automatic') return true;
    const detail = original.activityEvidence;
    if (isScreenTextOnly(original) || (original.detailSource === 'window-title' && !original.paper && !detail && !original.readingDocument)) return false;
    return (supported.has('o:' + row.id) && !materialIds.has('o:' + row.id)) || original.readingConfirmed || detail?.readingSource === 'ai-reply' ||
      original.paper?.position || original.readingPosition || detail?.position || original.readingSection || detail?.section ||
      detail?.completedItems?.length || detail?.answeredItems?.length || row.workItems;
  });
  const materials:SynthesisObservation[] = [];
  if (materialIds.size) {
    const stronger = new Set(concrete.map(row=>'o:' + row.id));
    for (const goal of dayActivityReading(review.storylines,review.sessions,review.captureGaps).goals) {
      for (const {evidence,copies} of goal.records) {
        if (!materialIds.has(evidence.id) || [evidence,...copies].some(point=>stronger.has(point.id))) continue;
        const original = originals.get(evidence.id.slice(2));
        const title = /^查看《(.+)》[。.]?$/u.exec(evidence.description)?.[1];
        if (!original || original.detailSource === 'window-title' || isScreenTextOnly(original) || !title) continue;
        materials.push({id:original.id,at:evidence.at,source:'automatic',sourceLabel:evidence.source,
          readingDocument:title,summary:'屏幕显示材料《' + title + '》'});
      }
    }
  }
  // Daily work groups are numbered in chronological order. An unrelated new
  // screen sighting must not renumber the retained groups in the cache key.
  const groupNumbers = new Map<number, number>();
  const retained = concrete.map(row=>{
    const event = row.workEvent;
    if (!event) return row;
    const group = groupNumbers.get(event.group) ?? groupNumbers.size;
    groupNumbers.set(event.group,group);
    return {...row,workEvent:{...event,group}};
  });
  return [...retained,...materials,...discussions].sort((a,b)=>a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
