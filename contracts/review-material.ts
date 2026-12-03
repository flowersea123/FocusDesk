/** The five fields in a locally prepared AI row can themselves contain newlines.
 * Store their line counts so user text is never parsed as a role marker. */
export type AiTextParts = [string, string, string, string, string];
export interface AiTextLayout { turn: string; lines: number[] }
export interface ReviewMaterialRow {
  id: string;
  at: string;
  source: string;
  kind: string;
  text: string;
  ref?: string;
  aiLayout?: AiTextLayout;
}

export const experimentReviewGuidance = 'experiment-plan 是用户写下的计划。experiment-outcome 是用户在标注日期填写的反馈，附有当前保存的计划。引用本人说的具体结果，说明下次可以保留或调整哪一步。只有计划时，把成效留待复查。日期精确到天，实际执行时间、长期成效和适用范围以所选证据为限。';

export function joinAiParts(parts: AiTextParts, turn?: string) {
  const text = parts.filter(Boolean).join('\n');
  if (!turn) return {text};
  return {text, aiLayout: {turn, lines: parts.map(part => part ? part.split('\n').length : 0)}};
}

/** Reconstruct the original selected fields exactly, including multiline quotations. */
export function readAiParts(text: string, layout: unknown): AiTextParts | undefined {
  if (!layout || typeof layout !== 'object' || !('turn' in layout) || !('lines' in layout) ||
      typeof layout.turn !== 'string' || !/^turn-[1-9]\d{0,8}$/.test(layout.turn) ||
      !Array.isArray(layout.lines) || layout.lines.length !== 5 || layout.lines[1] !== 1 ||
      !layout.lines.every(n => Number.isSafeInteger(n) && n >= 0)) return;
  const lines = text.split('\n');
  if (layout.lines.reduce((sum, n) => sum + n, 0) !== lines.length) return;
  let offset = 0;
  const parts = layout.lines.map(count => {
    const start = offset;
    offset += count;
    return lines.slice(start, offset).join('\n');
  }) as AiTextParts;
  if (!/^AI .+ · /u.test(parts[1]) || (parts[2] && !parts[2].startsWith('用户摘录：')) ||
      (parts[3] && !parts[3].startsWith('答复摘录：')) || (parts[4] && !parts[4].startsWith('已有摘要：'))) return;
  return parts;
}

const labels = ['标题', '', '提问', '答复', '摘要'];

/** The input is only the user's current selection. The returned v1 records retain every
 * source ID, timestamp and run state. Sources without upstream turn identity stand alone. */
export function reviewMaterials(rows: readonly ReviewMaterialRow[]) {
  const groups = new Map<string, {row: ReviewMaterialRow; parts: AiTextParts; end: number}[]>();
  const contentIds = new Set<string>();
  for (const row of rows) {
    const parts = row.kind === 'ai-turn' && row.aiLayout && readAiParts(row.text, row.aiLayout);
    if (parts && row.aiLayout) {
      const key = JSON.stringify([row.source, row.ref, row.aiLayout.turn]);
      let group = groups.get(key);
      if (!group) { group = []; groups.set(key, group); }
      const to = Date.parse(parts[1].slice(parts[1].lastIndexOf(' · ') + 3));
      group.push({row, parts, end: Number.isFinite(to) ? to : Date.parse(row.at)});
    } else if (row.text.trim() && !['ai-run', 'foreground-only', 'gap', 'focus-timer', 'window-title'].includes(row.kind) &&
        !(row.kind === 'ai-turn' && !row.text.includes('摘录：') && !row.text.includes('已有摘要：')) &&
        !row.text.startsWith('前台窗口部分可见')) contentIds.add(row.id);
  }
  const changes = new Map<string, Pick<ReviewMaterialRow, 'kind' | 'text'>>();
  const repeatedIds = new Set<string>();
  const previews = new Map<string, {at: string; text: string}>();
  const conversationTurns: {turn: string; evidence: string[]}[] = [];
  const grouped = [...groups.values()].some(group => group.length > 1);
  for (const group of groups.values()) {
    const owners = labels.map(() => new Map<string, string>());
    const evidence: string[] = [];
    group.sort((a, b) => a.end - b.end || Date.parse(a.row.at) - Date.parse(b.row.at));
    for (const {row, parts, end} of group) {
      const output: string[] = [];
      const fresh: string[] = [];
      const pointers = new Map<string, string[]>();
      let hasNewExcerpt = false;
      for (const [i, part] of parts.entries()) {
        if (!part) continue;
        if (i === 1) { output.push(part); continue; }
        const owner = owners[i].get(part);
        if (owner) {
          const types = pointers.get(owner) ?? [];
          types.push(labels[i]); pointers.set(owner, types);
        } else {
          owners[i].set(part, row.id);
          output.push(part);
          fresh.push(part);
          if (i >= 2) hasNewExcerpt = true;
        }
      }
      if (hasNewExcerpt) {
        contentIds.add(row.id);
        evidence.push(row.id);
        previews.set(row.id, {at: (parts[3] || parts[4]) && Number.isFinite(end) ? new Date(end).toISOString() : row.at, text: fresh.join('\n')});
      }
      const hasExcerpt = parts.slice(2).some(Boolean);
      if (hasExcerpt && !hasNewExcerpt) repeatedIds.add(row.id);
      if (group.length < 2) continue;
      for (const [owner, fields] of pointers) output.push(fields.join('、') + '同 ' + owner);
      changes.set(row.id, {text: '同轮 ' + row.aiLayout!.turn + '\n' + output.join('\n'),
        kind: hasNewExcerpt ? row.kind : 'ai-run'});
    }
    if (grouped && evidence.length) conversationTurns.push({turn: group[0].row.aiLayout!.turn, evidence});
  }
  const records = rows.map(({aiLayout: _layout, ...row}) => {
    const change = changes.get(row.id);
    return change ? {...row, ...change} : row;
  });
  return {records, contentIds, repeatedIds, conversationTurns, previews};
}

export function readableReviewDay<T extends {records: ReviewMaterialRow[]}>(day: T) {
  const {records: selected, ...header} = day;
  const {records, conversationTurns} = reviewMaterials(selected);
  return {...header, ...(conversationTurns.length ? {conversationTurns} : {}), records};
}
