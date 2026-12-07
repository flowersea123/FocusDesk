import {expect,it} from 'vitest';
import {dayActivityBlocks,dayActivityReading,dayActivityWindowClues} from '../../../contracts/day-activity';
import type {ActivityStoryline} from '../../../contracts/focus-review';
const at=(minute:number)=>new Date(Date.parse('2026-12-01T01:00:00Z')+minute*60_000).toISOString();
function goal(id:string,rows:[number,string][]):ActivityStoryline {
  return {id,title:id,progress:'',segments:rows.map(([minute,description],i)=>({from:at(minute),to:at(minute),
    evidence:[{id:id+i,at:at(minute),source:'Codex',description,origin:'ai-session'}]}))};
}
it('keeps a single concrete fact without creating a sustained interval, independently of parallel goals',()=>{
  const stories={unknownCount:0,goals:[goal('核对卷号',[[0,'对照原文卷号十四。']]),goal('导出音频',[[0,'找到了单个音轨导出入口。']])]};
  expect(dayActivityBlocks(stories)).toHaveLength(0);
  const result=dayActivityReading(stories);
  expect(result.goals).toHaveLength(2);expect(result.goals.every(row=>row.intervals.length===0)).toBe(true);
  expect(result.goals.flatMap(row=>row.records).map(row=>row.evidence.description)).toContain('对照原文卷号十四。');
});
it('keeps distinct AI findings and an isolated afternoon result without creating an attention interval',()=>{
  const result=dayActivityReading({unknownCount:0,goals:[goal('同一材料',[[0,'查看了实验分组。'],[4,'对照了误差范围。'],[300,'负责人已确认校样，可发送。']])]});
  expect(result.goals).toHaveLength(1);expect(result.goals[0].records).toHaveLength(3);
  expect(result.goals[0].intervals).toEqual([]);
  expect(result.goals[0].latest).toBe(Date.parse(at(300)));
});
it('filters the last hour by actual evidence time, leaving older progress outside the view',()=>{
  const result=dayActivityReading({unknownCount:0,goals:[goal('同一材料',[[0,'上午查看了实验分组。'],[300,'下午核对了最后的卷号。']])]},[],[],
    {from:Date.parse(at(250)),to:Date.parse(at(310))});
  expect(result.goals[0].records.map(row=>row.evidence.description)).toEqual(['下午核对了最后的卷号。']);
  expect(result.goals[0].intervals).toHaveLength(0);
});
it('collapses repeated text inside one objective while retaining every source timestamp, and excludes empty headings',()=>{
  const copies=goal('核对文献',Array.from({length:40},(_,i)=>[i,'卷号仍为十四。'] as [number,string]));
  const result=dayActivityReading({unknownCount:1,goals:[copies,goal('仅标题',[[0,'讨论《核对文献》']]),goal('待归纳',[[0,'有问答记录，具体进展待核对']])]});
  expect(result.goals).toHaveLength(1);expect(result.goals[0].records).toHaveLength(1);
  expect(result.goals[0].records[0].copies).toHaveLength(39);expect(result.goals[0].intervals).toHaveLength(0);
});
it('does not collapse numerically different facts or facts with no readable source',()=>{
  const result=dayActivityReading({unknownCount:0,goals:[goal('核对数值',[[0,'误差为1.4。'],[3,'误差为14。']]),
    {...goal('unknown',[[0,'已完成核对。']]),segments:[{from:at(0),to:at(0),evidence:[{id:'unknown',at:at(0),source:' ',description:'已完成核对。'}]}]}]});
  expect(result.goals).toHaveLength(1);expect(result.goals[0].records).toHaveLength(2);
});

it('retains the span between distinct sourced screen observations while keeping AI points separate',()=>{
  const observed=goal('screen',[[0,'画面显示第一组实验。'],[4,'画面显示第二组实验。']]);
  for(const segment of observed.segments) for(const evidence of segment.evidence){
    delete evidence.origin;evidence.basis='observed';evidence.source='论文阅读器';
  }
  const ai=goal('chat',[[1,'提问摘录「两组实验有何不同？」'],[3,'答复摘录「第二组误差更小。」']]);
  const result=dayActivityReading({unknownCount:0,goals:[observed,ai]});
  expect(result.goals.find(g=>g.goal.id==='screen')?.intervals).toEqual([{from:Date.parse(at(0)),to:Date.parse(at(4))}]);
  expect(result.goals.find(g=>g.goal.id==='chat')?.intervals).toEqual([]);
});

it('keeps attested material sightings as discrete points, while legacy bare titles remain insufficient',()=>{
  const material=goal('document',[[0,'查看《Synthetic Field Handbook》'],[4,'查看《Synthetic Field Handbook》'],[70,'查看《Synthetic Field Handbook》']]);
  material.title='查看《Synthetic Field Handbook》';
  for(const segment of material.segments) for(const row of segment.evidence){delete row.origin;row.basis='observed-material';row.source='Synthetic Reader';}
  const legacy=goal('legacy',[[1,'查看《Unverified Handbook》'],[3,'查看《Unverified Handbook》']]);
  for(const segment of legacy.segments) for(const row of segment.evidence){delete row.origin;row.basis='observed';}
  const result=dayActivityReading({unknownCount:0,goals:[material,legacy]});
  expect(result.goals).toHaveLength(1);expect(result.goals[0].records).toHaveLength(1);
  expect(result.goals[0].records[0].copies).toHaveLength(2);expect(result.goals[0].intervals).toEqual([]);
  expect(dayActivityBlocks({unknownCount:0,goals:[material]})).toEqual([]);
  const recent=dayActivityReading({unknownCount:0,goals:[material]},[],[],{from:Date.parse(at(60)),to:Date.parse(at(90))});
  expect(recent.goals[0].records[0].evidence.at).toBe(at(70));expect(recent.goals[0].records[0].copies).toEqual([]);
});


it('groups useful captions without promoting them, removes noise and preserves exact sampled times',()=>{
  const caption=(id:string,rows:[number,string][],source='Synthetic Chat')=>{
    const item=goal(id,rows);item.evidenceKind='screen-text';
    for(const segment of item.segments) for(const row of segment.evidence){delete row.origin;row.basis='observed';row.source=source;}
    return item;
  };
  const stories={unknownCount:0,goals:[
    caption('algorithm',[[0,'窗口标题 · Matrix route boundary audit — Synthetic Chat'],[4,'窗口标题 · Matrix route boundary audit — Synthetic Chat']]),
    caption('other',[[8,'窗口标题 · Queue splitting strategy — Synthetic Chat'],[70,'窗口标题 · Queue splitting strategy — Synthetic Chat']]),
    caption('noise',[[1,'窗口标题 · README.md'],[2,'窗口标题 · 无标题'],[3,'窗口标题 · 保存文件'],[5,'窗口标题 · 仪表盘 - Example']]),
    caption('finder',[[6,'窗口标题 · Course sample solution']], 'Finder'),
  ]};
  expect(dayActivityReading(stories).goals).toEqual([]);expect(dayActivityBlocks(stories)).toEqual([]);
  const groups=dayActivityWindowClues(stories);expect(groups).toHaveLength(2);
  expect(groups[0].items.map(item=>item.title)).toEqual(['Matrix route boundary audit','Queue splitting strategy']);
  expect(groups[0].items[0].times).toEqual([Date.parse(at(0)),Date.parse(at(4))]);
  const recent=dayActivityWindowClues(stories,{from:Date.parse(at(60)),to:Date.parse(at(90))});
  expect(recent).toHaveLength(1);expect(recent[0].items[0].times).toEqual([Date.parse(at(70))]);
});

it('admits only the producer-attested material excerpt grammar, preserving discrete no-duration sightings',()=>{
  const valid='查看《Riverbank soil survey》 · 正文提到“Farmers measured soil moisture after the river returned to its banks.”';
  const material=goal('material',[[0,valid],[4,valid]]);
  for(const segment of material.segments) for(const row of segment.evidence){delete row.origin;row.basis='observed-material';row.source='Google Chrome';}
  const reading=dayActivityReading({unknownCount:0,goals:[material]});
  expect(reading.goals).toHaveLength(1);expect(reading.goals[0].records).toHaveLength(1);
  expect(reading.goals[0].records[0].copies).toHaveLength(1);expect(reading.goals[0].intervals).toEqual([]);
  const unsupported=['查看《Riverbank soil survey》 · 已完成全部工作',
    '正文提到“Farmers measured soil moisture.”', '查看《Riverbank soil survey》 · 正文提到“”',
    '查看《Riverbank soil survey》 · 正文提到“password: secretvalue”'];
  for(const description of unsupported){
    const bad={...material,segments:[{from:at(0),to:at(0),evidence:[{...material.segments[0].evidence[0],description}]}]};
    expect(dayActivityReading({unknownCount:0,goals:[bad]}).goals).toEqual([]);
  }
  const ai={...material,segments:[{from:at(0),to:at(0),evidence:[{...material.segments[0].evidence[0],origin:'ai-session' as const}]}]};
  expect(dayActivityReading({unknownCount:0,goals:[ai]}).goals).toEqual([]);
});

it('uses validated structured material identity for new captions and rejects malformed or expanded metadata',()=>{
  const title='Review of 《Chapter One》';
  const excerpt='The shoreline measurements remained stable during the later field survey.';
  const item=goal('nested',[[0,'Document viewed: '+title]]);
  const row=item.segments[0].evidence[0];
  delete row.origin;row.basis='observed-material';row.source='Google Chrome';row.material={title,excerpt};
  const projected=dayActivityReading({unknownCount:0,goals:[item]});
  expect(projected.goals).toHaveLength(1);
  expect(projected.goals[0].records[0].evidence.description).toBe('查看《'+title+'》 · 正文提到“'+excerpt+'”');
  expect(projected.goals[0].intervals).toEqual([]);
  for(const invalid of [null,{}, {title:''},{title:3},{title,excerpt:''},{title,excerpt:'password: secretvalue'},
    {title,position:{page:1,total:5}},{title,completed:true}]){
    row.material=invalid as typeof row.material;
    expect(dayActivityReading({unknownCount:0,goals:[item]}).goals).toEqual([]);
  }
  row.material={title,excerpt};row.basis='observed';
  expect(dayActivityReading({unknownCount:0,goals:[item]}).goals).toEqual([]);
  row.basis='observed-material';row.origin='ai-session';
  expect(dayActivityReading({unknownCount:0,goals:[item]}).goals).toEqual([]);
  delete row.origin;row.description='password: secretvalue';
  expect(dayActivityReading({unknownCount:0,goals:[item]}).goals).toEqual([]);
});
