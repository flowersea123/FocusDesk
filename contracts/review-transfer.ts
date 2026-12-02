import {joinAiParts, readAiParts, type AiTextParts, type ReviewMaterialRow} from './review-material.ts';

/** Lossless local transport for selections whose repeated excerpts exceed the request limit.
 * This representation stays between the dashboard and its own Hub. */
export function packReviewDay<T extends {records: ReviewMaterialRow[]}>(day: T) {
  if (!day.records.some(row => row.aiLayout)) return;
  const aiText: string[] = [];
  const dictionary = new Map<string, number>();
  function index(text: string) {
    let i = dictionary.get(text);
    if (i === undefined) {
      i = aiText.length;
      dictionary.set(text, i);
      aiText.push(text);
    }
    return i;
  }
  const records = day.records.map(row => {
    if (!row.aiLayout) return row;
    const parts = readAiParts(row.text, row.aiLayout);
    if (!parts) return row;
    const {text: _text, aiLayout, ...base} = row;
    return {...base, aiParts: {turn: aiLayout.turn, indexes: parts.map(index)}};
  });
  return {...day, aiText, records};
}

export function unpackReviewRow(parts: unknown, dictionary: readonly string[], used: Set<number>) {
  if (!parts || typeof parts !== 'object' || !('turn' in parts) || !('indexes' in parts) ||
      Object.keys(parts).length !== 2 || typeof parts.turn !== 'string' || !/^turn-[1-9]\d{0,8}$/.test(parts.turn) ||
      !Array.isArray(parts.indexes) || parts.indexes.length !== 5 ||
      !parts.indexes.every(i => Number.isInteger(i) && i >= 0 && i < dictionary.length)) return;
  const fields = parts.indexes.map(i => dictionary[i]) as AiTextParts;
  const size = fields.reduce((n, field) => n + field.length + (field ? 1 : 0), -1);
  if (size > 20_000) return;
  for (const i of parts.indexes) used.add(i);
  return joinAiParts(fields, parts.turn);
}
