/** A proposed tool is actionable only when the answer gives a source and two things to try. */
export type ToolSource = { title:string; url:string };
export type ToolLookupResult =
  | { status:'found'; name:string; summary:string; conditions:string; steps:[string,string]; trial?:string; sources:ToolSource[] }
  | { status:'uncertain'; summary:string; sources:ToolSource[] };
export type KeptToolLookup = {query:string; result:ToolLookupResult};

function record(value:unknown):value is Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value:unknown, limit:number):value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
}

// A citation is a user-opened website, never an embedded or automatically fetched resource.
function publicLink(value:unknown):value is string {
  if (!boundedText(value,1500)) return false;
  try {
    const url=new URL(value);
    const host=url.hostname.toLowerCase().replace(/\.$/,'');
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^[a-z\d.-]+\.[a-z][a-z\d-]*$/i.test(host) &&
      !/(^|\.)(localhost|local|internal|test|invalid|onion|home\.arpa)$/.test(host);
  } catch { return false; }
}

export function parseToolLookupResult(value:unknown):ToolLookupResult|null {
  if (!record(value) || !boundedText(value.summary,420) || !Array.isArray(value.sources) || value.sources.length > 4) return null;
  const sources:ToolSource[]=[];
  for (const entry of value.sources) {
    if (!record(entry) || !boundedText(entry.title,150) || !publicLink(entry.url)) return null;
    const url=new URL(entry.url).href;
    if (!sources.some(source=>source.url===url)) sources.push({title:entry.title.trim(),url});
  }
  const summary=value.summary.trim();
  if (value.status === 'uncertain') return {status:'uncertain',summary,sources};
  if (value.status !== 'found' || !sources.length || !boundedText(value.name,100) ||
      !boundedText(value.conditions,300) || !Array.isArray(value.steps) || value.steps.length !== 2) return null;
  const [first, second]=value.steps;
  if (!boundedText(first,250) || !boundedText(second,250)) return null;
  const trial=boundedText(value.trial,100) ? value.trial.trim() : undefined;
  return {status:'found',name:value.name.trim(),summary,conditions:value.conditions.trim(),
    steps:[first.trim(),second.trim()],...(trial && {trial}),sources};
}

export function parseKeptToolLookup(value:unknown):KeptToolLookup|undefined {
  if (!record(value) || !boundedText(value.query,100)) return;
  const result=parseToolLookupResult(value.result);
  if (result) return {query:value.query.trim(),result};
}
