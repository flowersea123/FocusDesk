import {validActivityEvidence,type ActivityEvidence} from './screen-checkpoint.ts';

/** Product chrome, not product names or a discussion of the product. Quoted
 * sentences and prose introducing a UI label deliberately do not match. */
export function reviewInterfaceSignals(text:string):Set<string> {
  const line=text.normalize('NFKC').replace(/\s+/gu,'').trim(),signals=new Set<string>();
  if(/^(?:最近在看什么)(?:最近一小时看到的材料[与和]原文对[象像您]?)?[。.]?$/u.test(line)||
      /^(?:最近)?一小时看到的材料[与和]原文对[象像您]?[。.]?$/u.test(line))signals.add('recent');
  if(signals.has('recent')&&line.startsWith('最近在看什么')&&line.includes('最近一小时看到的材料'))signals.add('recent-pair');
  if(/^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?[·•][\p{L}\p{N}_.-]{2,35}$/u.test(line))signals.add('clock');
  if(/^(?:按最近记录排列[。.]?)?单次内容只标记录时刻[，,。.]?不推算工作时长[。.]?$/u.test(line))signals.add('point');
  if(/^(?:按最近记录排列[。.]?)?单次内容只标记录时刻[，,。.]?$/u.test(line)||/^不推算工作时长[。.]?$/u.test(line))signals.add('point-part');
  if(/^前台与记录空缺(?:[·•]?已记前台.*)?$/u.test(line)||/^已记前台\d.*段仅有(?:应用名|题名).*$/u.test(line))signals.add('coverage');
  if(/^(?:画面原文摘录(?:[（(]\d+[）)])?|查看逐字原文(?:与各次记录)?|各次原始记录|主题待确认的画面摘录(?:[（(]\d+[）)])?)$/u.test(line))signals.add('drawer');
  if(/^(?:活动主线按应用查看详细轨道|按目标整理的活动)$/u.test(line))signals.add('navigation');
  return signals;
}
export function isReviewInterfaceLine(text:string):boolean {return reviewInterfaceSignals(text).has('point');}

/** Two independent chrome families identify the review surface. Two cropped
 * halves of the same caption count once, never as two sources of evidence. */
export function isReviewInterfaceSurface(lines:readonly string[]):boolean {
  const signals=new Set(lines.flatMap(line=>[...reviewInterfaceSignals(line)]));
  const pair=signals.delete('recent-pair'),clock=signals.delete('clock');
  if(pair&&clock)return true;
  if(signals.has('point-part')) {
    const compact=lines.map(line=>line.replace(/\s+/gu,'')).join('');
    if(compact.includes('单次内容只标记录时刻')&&compact.includes('不推算工作时长'))signals.add('point');
    signals.delete('point-part');
  }
  return signals.size>=2;
}

type EchoObservation={source?:string;attribution?:{manual?:boolean};readingConfirmed?:true;paper?:unknown;readingDocument?:string;
  activityEvidence?:ActivityEvidence;summary:string};
/** Pure derived view. Raw checkpoints and explicit human/material attribution
 * are untouched. A lone chrome line is removed without erasing other text. */
export function projectReviewEcho<T extends EchoObservation>(row:T):T|undefined {
  if(row.source!=='automatic'||row.attribution?.manual||row.readingConfirmed||row.paper||row.readingDocument)return row;
  const detail=row.activityEvidence,lines=detail?.visibleLines;
  if(detail?.readingSource!=='visible-content'||!lines?.length)return row;
  if(isReviewInterfaceSurface(lines))return;
  const kept=lines.filter(line=>!isReviewInterfaceLine(line));
  if(kept.length===lines.length)return row;
  if(!kept.length)return;
  const activityEvidence:ActivityEvidence={kind:'reading',readingSource:'visible-content',title:'画面摘录',titleSource:'fragment-label',visibleLines:kept};
  if(!validActivityEvidence(activityEvidence))return;
  return {...row,taskId:null,nextStep:'',progress:null,completedParts:[],
    activityEvidence,
    summary:['画面摘录',...kept].join('\n')} as T;
}
