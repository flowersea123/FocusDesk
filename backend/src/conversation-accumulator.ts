import { createHash } from 'node:crypto';
import { validScreenVisitId } from '../../contracts/screen-checkpoint.ts';

export type ConversationFrame = {capturedAt:string;lines:string[]};
export type ConversationExcerpt = {text:string;frame:number;capturedAt:string};
const textKey=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

/** Ephemeral evidence for one active foreground visit. No pixels or user data
 * persist here; a gap, identity change or privacy boundary discards candidates. */
export function createConversationAccumulator(now=Date.now,retentionMs=90_000) {
  const lifetime=Math.min(90_000,Math.max(1,retentionMs));
  let identity='',frames:(ConversationFrame & {hash:string;key:string})[]=[],seen:string[]=[],until=0;
  let expiry:ReturnType<typeof setTimeout>|undefined;
  const clear=()=>{if(expiry)clearTimeout(expiry);expiry=undefined;identity='';frames=[];seen=[];until=0;};
  const arm=()=>{if(expiry)clearTimeout(expiry);expiry=setTimeout(clear,lifetime);expiry.unref();};
  const enter=(visit:unknown,app:string,page:string,target:string|undefined)=>{
    const key=validScreenVisitId(visit) ? JSON.stringify([visit,app,page,target ?? null]) : '';
    if (!key || key!==identity || now()>=until) {clear();identity=key;}
    return Boolean(key);
  };
  const append=(image:string,capturedAt:string,lines:readonly string[])=>{
    if (!identity) return;
    const time=Date.parse(capturedAt),clock=now();
    if (!Number.isFinite(time) || time>clock+5000 || clock-time>90_000 ||
        (frames.length && time<=Date.parse(frames.at(-1)!.capturedAt))) {clear();return;}
    const unique=[...new Map(lines.map(line=>[textKey(line),line])).values()];
    if (!unique.length || unique.length>2 || unique.some(line=>line.length>160)) {clear();return;}
    const hash=createHash('sha256').update(image).digest('hex'),key=unique.map(textKey).sort().join('|');
    if (seen.includes(hash)) return;
    seen.push(hash);seen=seen.slice(-6);
    if (frames.some(frame=>frame.key===key) ||
        unique.every(line=>frames.some(frame=>frame.lines.some(prior=>textKey(prior)===textKey(line))))) return;
    // A real wall-clock pause invalidates the cache even within the same visit.
    if (frames.length && time-Date.parse(frames.at(-1)!.capturedAt)>45_000) frames=[];
    frames.push({capturedAt,lines:unique,hash,key});frames=frames.slice(-3);
    while (frames.length>2 && new Set(frames.flatMap(frame=>frame.lines.map(textKey))).size>4) frames.shift();
    until=clock+lifetime;arm();
    if (frames.length<2) return;
    const excerpts:ConversationExcerpt[]=[];
    frames.forEach((frame,index)=>frame.lines.forEach(text=>{
      if (!excerpts.some(row=>textKey(row.text)===textKey(text))) excerpts.push({text,frame:index+1,capturedAt:frame.capturedAt});
    }));
    return {frames:frames.map(({capturedAt,lines})=>({capturedAt,lines})),excerpts};
  };
  const consume=()=>{frames=[];};
  const retainLatest=()=>{frames=frames.slice(-1);};
  return {enter,append,clear,consume,retainLatest};
}


/** The model cannot join unrelated sentences by merely citing their numbers.
 * A concrete copied subject must recur in every retained excerpt, across at
 * least two different frames. Generic page-role words are insufficient. */
export function mutuallySupportedTopic(value:unknown,rows:readonly ConversationExcerpt[]) {
  if (!value || typeof value!=='object') return false;
  const result=value as {sameSubject?:unknown;parts?:unknown;evidence?:unknown};
  const evidence=result.evidence,parts=result.parts;
  if (result.sameSubject!==true || !Array.isArray(parts) || !Array.isArray(evidence) ||
      evidence.length!==rows.length || new Set(evidence).size!==rows.length ||
      !rows.every((_row,index)=>evidence.includes(index+1)) || new Set(rows.map(row=>row.frame)).size<2) return false;
  const generic=/^(?:(?:the|this|that)\s+)?(?:results?|methods?|observations?|information|explanations?|examples?|evidence|analysis|systems?|process(?:es)?|conditions?|sections?|materials?|content|paragraphs?|questions?|answers?|replies|reply|screens?|frames?|可见内容|正文|片段|结果|方法|信息|说明|分析|材料|问题|回答|内容)$/iu;
  return parts.some(part=>{
    if (!part || typeof part.text!=='string' || generic.test(part.text.trim())) return false;
    const phrase=part.text.normalize('NFKC').toLowerCase();
    if ((phrase.match(/\p{Script=Han}/gu) ?? []).length<4 &&
        (phrase.match(/[a-z]{3,}/gu) ?? []).length<2 && !/^[a-z]{7,}$/u.test(phrase)) return false;
    return rows.every(row=>{
      const line=row.text.normalize('NFKC').toLowerCase(),index=line.indexOf(phrase);
      return index>=0 && !(/[a-z0-9]/u.test(phrase[0]) && /[a-z0-9]/u.test(line[index-1] ?? '')) &&
        !(/[a-z0-9]/u.test(phrase.at(-1)!) && /[a-z0-9]/u.test(line[index+phrase.length] ?? ''));
    });
  });
}
