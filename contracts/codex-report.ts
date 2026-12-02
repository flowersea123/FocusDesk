import { parseToolFacets, toolSearchTerms, type FileNameOperation, type ToolCategory, type ToolFacet } from './review-tools.ts';

export type ReviewClaim = { text: string; ids: string[] };
export type CodexReport = {
  facts: ReviewClaim[];
  advice: ReviewClaim | null;
  limits: ReviewClaim | null;
  toolNeed?: ReviewClaim & { category: ToolCategory; operation?: FileNameOperation; check?: string; searchFacets?:ToolFacet[]; lookupDraft?:string };
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseClaim(value: unknown, ids: ReadonlySet<string>, allowEmpty = false): ReviewClaim | null {
  if (!object(value) || Object.keys(value).some(key => key !== 'text' && key !== 'ids') ||
      typeof value.text !== 'string' || !value.text.trim() || value.text.length > 8000 ||
      !Array.isArray(value.ids) || value.ids.length > 1000 || (!allowEmpty && !value.ids.length) ||
      !value.ids.every(id => typeof id === 'string' && ids.has(id))) return null;
  return { text: value.text, ids: [...new Set<string>(value.ids)] };
}

function parseToolNeed(value: unknown, ids: ReadonlySet<string>): CodexReport['toolNeed'] {
  if (!object(value) || Object.keys(value).some(key => !['category','text','ids','operation','check','searchFacets','lookupDraft'].includes(key)) ||
      typeof value.category !== 'string' || !Object.hasOwn(toolSearchTerms, value.category) ||
      typeof value.text !== 'string' || value.text.length > 320 || /(?:https?:\/\/|www\.)/i.test(value.text)) return;
  const reason = parseClaim({ text: value.text, ids: value.ids }, ids);
  if (!reason) return;
  const operation = value.category === 'batch-file-names' &&
    (value.operation === 'add-prefix' || value.operation === 'pad-existing-number') ? value.operation : undefined;
  const check = typeof value.check === 'string' && value.check.length <= 160 && !/(?:https?:\/\/|www\.)/i.test(value.check)
    ? value.check.trim() : '';
  const searchFacets = value.category === 'other' ? parseToolFacets(value.searchFacets) : undefined;
  // A free-form draft is private report text. Only a separately reviewed edit can become a query.
  const lookupDraft = value.category==='other' && !searchFacets && typeof value.lookupDraft==='string' &&
    value.lookupDraft.length <= 100 && !/(?:https?:\/\/|www\.|\S+@\S+|[\\/]|[\r\n\t])/.test(value.lookupDraft) ? value.lookupDraft.trim() : '';
  return { ...reason, category: value.category as ToolCategory, ...(operation && { operation }), ...(check && { check }),
    ...(searchFacets && { searchFacets }), ...(lookupDraft && {lookupDraft}) };
}

/** A bad optional tool suggestion never hides a valid, evidenced day report. */
export function parseCodexReport(value: unknown, ids: ReadonlySet<string>): CodexReport | null {
  if (!object(value) || Object.keys(value).some(key => !['facts','advice','limits','toolNeed'].includes(key)) ||
      !Array.isArray(value.facts) || value.facts.length > 40) return null;
  const facts: ReviewClaim[] = [];
  for (const valueClaim of value.facts) {
    const fact = parseClaim(valueClaim, ids);
    if (!fact) return null;
    facts.push(fact);
  }
  const advice = parseClaim(value.advice, ids);
  const limits = parseClaim(value.limits, ids, true);
  if ((!advice && value.advice !== null) || (!limits && value.limits !== null) || (!facts.length && !advice && !limits)) return null;
  const toolNeed = parseToolNeed(value.toolNeed, ids);
  return { facts, advice, limits, ...(toolNeed && { toolNeed }) };
}
