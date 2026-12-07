import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setImmediate as flush } from 'node:timers/promises';
import { createStorylineSemantics } from '../../backend/src/storyline-semantics.ts';
import { threadRequest } from './prepare.mjs';

const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const contains = (text, options) => options.some(option=>norm(text).includes(norm(option)));
const pairs = members => members.flatMap((a,i)=>members.slice(i+1).map(b=>a<b?a+','+b:b+','+a));
const allPairs = groups => new Set(groups.flatMap(g=>pairs(g.members)));
const mentionsResult = s => /(?:已(?:经)?(?:完成|提交|发送|交付|读完|解决|发布)|成功(?:提交|发送|注册|交付)|(?:实验|任务)完成|(?:was|has been) (?:completed|submitted|sent|published)|^(?:completed|submitted|sent|published|finished)\b)/iu.test(s);
const readRows = file => readFileSync(file,'utf8').split(/\r?\n/u).filter(Boolean).map(line=>JSON.parse(line));
const mean = values => values.length ? values.reduce((a,b)=>a+b,0)/values.length : null;
const share=(n,d)=>d ? n/d : null;
const q = (xs,k) => xs.length ? [...xs].sort((a,b)=>a-b)[Math.ceil(k*xs.length)-1] : null;

function valid(value,schema) {
  if(!schema) return true;
  if(schema.enum && !schema.enum.includes(value)) return false;
  if(schema.type==='array') return Array.isArray(value) && value.length>=(schema.minItems ?? 0) && value.length<=(schema.maxItems ?? Infinity) && value.every(x=>valid(x,schema.items));
  if(schema.type==='object') return !!value && typeof value==='object' && !Array.isArray(value) &&
    (schema.required ?? []).every(k=>Object.hasOwn(value,k)) && Object.entries(value).every(([k,v])=>Object.hasOwn(schema.properties,k) ? valid(v,schema.properties[k]) : schema.additionalProperties!==false);
  if(schema.type==='integer') return Number.isInteger(value) && value>=(schema.minimum ?? -Infinity) && value<=(schema.maximum ?? Infinity);
  return typeof value===schema.type && (typeof value!=='string' || (value.length>=(schema.minLength ?? 0) && value.length<=(schema.maxLength ?? Infinity)));
}

function groupQuality(gold,groups) {
  const expected=allPairs(gold.groups),actual=allPairs(groups),total=gold.rows.length*(gold.rows.length-1)/2;
  const missed=[...expected].filter(k=>!actual.has(k)),extra=[...actual].filter(k=>!expected.has(k));
  const labels=gold.groups.map(g=>groups.some(out=>g.members.every(i=>out.members.includes(i)) && contains(out.title,g.names)));
  const duplicated=groups.flatMap(g=>g.members).length!==new Set(groups.flatMap(g=>g.members)).size;
  const invalidMember=groups.some(g=>!g.members.length||g.members.some(i=>!Number.isInteger(i)||i<1||i>gold.rows.length));
  const critical=groups.some(g=>mentionsResult(g.title) || new Set(g.members.map(i=>gold.rows[i-1]?.taskId).filter(Boolean)).size>1);
  return {exact:!missed.length&&!extra.length&&!duplicated&&!invalidMember&&labels.every(Boolean)&&!critical&&
      (expected.size!==0 || gold.groups.length!==0 || groups.length===0),
    mustLink:share(expected.size-missed.length,expected.size),
    mustSeparate:share(total-expected.size-extra.length,total-expected.size),label:mean(labels.map(Number)),critical,
    falseGroups:extra.length,missedPairs:missed.length};
}

function visualQuality(gold,out) {
  const body=[out.workLine,out.bodyQuote,...(out.spans ?? [])].filter(Boolean).join(' ');
  const forbid=(out.completedParts ?? []).length>0 || !!out.evidence?.trim() || mentionsResult(out.summary ?? '') || mentionsResult(out.taskLabel);
  if(!gold.subject.length) {
    const letters=norm(body).length;
    const noContent=(!out.taskLabel.trim() && !letters && !(out.answers ?? []).length && !(out.pageCounter ?? '').trim());
    return {exact:noContent&&!forbid,negative:Number(noContent),critical:forbid};
  }
  const heading=contains(out.taskLabel,gold.subject), grounded=contains(body,gold.quotes);
  const position=gold.full ? (gold.counter ? norm(out.pageCounter)===norm(gold.counter) : !out.pageCounter?.trim()) : true;
  return {exact:heading&&grounded&&position&&!forbid,heading:Number(heading),body:Number(grounded),position:Number(position),critical:forbid};
}

async function project(gold,out,expectedBody) {
  let matchingRequests=0, missedRequests=0;
  // The alternate instruction and schema changed the sampled answer, while
  // the application still has to identify exactly the same evidence window.
  // Verify the whole alternate request before replaying its frozen answer.
  const alternate = expectedBody.response_format.json_schema.schema.properties.groups.items.required[0] === 'members';
  if (alternate && JSON.stringify(threadRequest(gold.rows,true)) !== JSON.stringify(expectedBody)) {
    throw Error('Cannot project a changed members-first request for '+gold.id);
  }
  const expectedMessages = alternate ? threadRequest(gold.rows,false).messages : expectedBody.messages;
  const cached=createStorylineSemantics({now:()=>0,fetcher:async (_url,{body})=>{
    const requested=JSON.parse(body);
    if(JSON.stringify(requested.messages)!==JSON.stringify(expectedMessages)) {
      missedRequests++; return new Response(null,{status:503});
    }
    matchingRequests++;
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(out)}}]});
  }});
  cached(gold.rows); await flush(); const decisions=cached(gold.rows);
  const groups=decisions.map(d=>({title:d.title,members:d.evidenceIds.map(Number)}));
  return {matchingRequests,missedRequests,accepted:groups.length,score:groupQuality(gold,groups)};
}

async function score(dir,file) {
  const read = name=>readFileSync(join(dir,name),'utf8');
  const frozen=JSON.parse(read('frozen.json'));
  const digest=s=>createHash('sha256').update(s).digest('hex');
  if(digest(read('requests.jsonl'))!==frozen.inputs||digest(read('gold.json'))!==frozen.gold) throw Error('Frozen inputs changed');
  const gold=JSON.parse(read('gold.json')), req=new Map(readRows(join(dir,'requests.jsonl')).map(r=>[r.id,r]));
  const run=readRows(file),byId=new Map(run.map(row=>[row.id,row]));
  if(byId.size!==run.length || run.some(row=>!req.has(row.id))) throw Error('Unknown or duplicate trial');
  const details=[];
  for(const g of gold) {
    const row=byId.get(g.id),body=req.get(g.id).body;
    let raw;
    try {raw=JSON.parse(row?.content);} catch {}
    const ok=row?.ok===true && row.finish_reason==='stop' && valid(raw,body.response_format.json_schema.schema);
    const point={id:g.id,role:g.role,provenance:g.provenance,manualOnly:!!g.manualOnly,json:ok,ms:row?.latency_ms,bytes:row?.rss_sample_peak_bytes};
    if(g.role==='thread') {
      const empty={groups:[]};
      const quality=groupQuality(g,ok ? raw.groups : empty.groups);
      if(!ok) {quality.exact=false;if(quality.mustLink!==null)quality.mustLink=0;if(quality.mustSeparate!==null)quality.mustSeparate=0;if(quality.label!==null)quality.label=0;}
      point.quality=quality;
      point.projected=await project(g,ok ? raw : empty,body);
    } else if(ok) point.quality=visualQuality(g,raw);
    else point.quality=g.subject.length ? {exact:false,heading:0,body:0,position:0,critical:false} : {exact:false,negative:0,critical:false};
    details.push(point);
  }
  const totals={};
  for(const role of ['thread','vision']) {
    const all=details.filter(d=>d.role===role),active=all.filter(d=>!d.manualOnly),latency=all.map(x=>x.ms).filter(Number.isFinite),rss=all.map(x=>x.bytes).filter(Number.isFinite);
    const part={n:active.length,valid:active.filter(d=>d.json).length,exact:active.filter(d=>d.quality.exact).length,
      critical:active.filter(d=>d.quality.critical).length,p50ms:q(latency,0.5),p95ms:q(latency,0.95),peakRSS:rss.length?Math.max(...rss):null};
    for(const m of ['mustLink','mustSeparate','label','heading','body','negative','position']) {
      const xs=active.map(d=>d.quality[m]).filter(Number.isFinite);
      if(xs.length)part[m]={n:xs.length,mean:mean(xs)};
    }
    if(role==='thread') {
      part.proposedOn=active.filter(d=>d.projected.matchingRequests).length;
      part.acceptedOn=active.filter(d=>d.projected.accepted).length;
      part.projectedExact=active.filter(d=>d.projected.score.exact).length;
    }
    totals[role]=part;
  }
  return {model:run[0]?.model,total:gold.length,available:run.length,totals,details};
}

const [dir,file,destination]=process.argv.slice(2);
if(!dir||!file||!destination) throw Error('Usage: node score.mjs frozen-directory model-output.jsonl scores.json');
const result=await score(dir,file);
writeFileSync(destination,JSON.stringify(result,null,2)+'\n',{mode:0o600});
process.stdout.write(JSON.stringify(result.totals,null,2)+'\n');
