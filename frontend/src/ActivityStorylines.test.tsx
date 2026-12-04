import {fireEvent,render,screen,within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect,it} from 'vitest';
import type {ActivityStoryline,FocusReview} from '../../contracts/focus-review';
import ActivityTimeline from './ActivityTimeline';
import ActivityStorylines from './ActivityStorylines';

const date='2026-11-16';
const at=(time:string)=>date+'T'+time+':00Z';
function goal(id:string,title:string,rows:[string,string,string?][]):ActivityStoryline {
  return {id,title,progress:'',segments:rows.map(([time,description,source],i)=>({from:at(time),to:at(time),
    evidence:[{id:id+i,at:at(time),source:source??'Codex',description,...(source ? {basis:'observed' as const} : {origin:'ai-session' as const,basis:'ai-reply' as const})}]}))};
}
const paper=goal('paper','核对论文实验限制',[
  ['01:00','显示了第 2 / 12 页。','论文阅读器'],['01:05','比较了第 2 页的实验分组。'],['06:10','校样已给负责人确认，尚未发送。','笔记'],
]);
const review:FocusReview={date,today:date,timezone:'Asia/Shanghai',trackingSince:at('00:00'),partial:false,totalSeconds:0,
  sessions:[],observations:[{id:'paper0',at:at('01:00'),appName:'Preview',summary:'显示第 2 页。'}],
  summary:'',suggestion:null,experiment:null,previousExperimentDate:null,storylines:{goals:[paper],unknownCount:0}};

it('shows one concrete observation or answer directly in the default view without inventing an interval',()=>{
  const single=goal('volume','核对文献卷号',[['01:10','合成文献的卷号为十四。']]);
  render(<ActivityTimeline review={{...review,storylines:{goals:[single],unknownCount:0}}}/>);
  expect(screen.getByRole('button',{name:"By topic",pressed:true})).toBeVisible();
  const card=screen.getByRole('article',{name:'核对文献卷号'});
  expect(within(card).getByText('合成文献的卷号为十四。')).toBeVisible();
  expect(within(card).getByText('09:10').parentElement).toHaveTextContent('09:10 · Codex · AI 答复记录');
  expect(within(card).queryByText(/段有连续内容|工作时长|专注计时/)).toBeNull();
  expect(screen.queryByText(/不足以确认.*持续/)).toBeNull();
});

it('keeps mixed morning evidence and an isolated afternoon outcome without treating one AI reply as an observed interval',async()=>{
  render(<ActivityTimeline review={review}/>);
  const card=screen.getByRole('article',{name:paper.title});expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(within(card).getByText('校样已给负责人确认，尚未发送。')).toBeVisible();
  expect(within(card).getByText('14:10').parentElement).toHaveTextContent('14:10 · 笔记');
  expect(within(card).queryByText('09:00–09:05')).toBeNull();
  expect(within(card).queryByText('09:00–14:10')).toBeNull();
  expect(within(card).getByText('09:05').parentElement).toHaveTextContent("AI response");
});

it('does not turn a long background run, repeated headings or an unverified visible label into a goal',()=>{
  const repeated=goal('repeat','重复题名',[['01:00','讨论《同一个题名》'],['02:00','讨论《同一个题名》']]);
  const text={...paper,id:'weak',evidenceKind:'screen-text' as const};
  render(<ActivityTimeline review={{...review,storylines:{goals:[repeated,text],unknownCount:1},
    aiSessions:[{appName:'Codex',runId:'runtime',title:'Codex',from:at('01:00'),to:at('02:00'),state:'finished'}]}}/>);
  expect(screen.queryByRole('article')).toBeNull();
  expect(screen.getByText('1 条记录缺少具体内容，活动未知。')).toBeVisible();
  expect(screen.getByText(/只有运行时间或重复标题时/)).toBeVisible();
});

it('collapses many copies within one goal while retaining source timestamps behind one expansion',async()=>{
  const copies=goal('copies','核对卷号',Array.from({length:40},(_,i)=>['01:'+String(i).padStart(2,'0'),'卷号仍为十四。']));
  render(<ActivityTimeline review={{...review,storylines:{goals:[copies],unknownCount:0}}}/>);
  const card=screen.getByRole('article');expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(within(card).getAllByText('卷号仍为十四。')).toHaveLength(1);
  await userEvent.setup().click(within(card).getByText('另有 39 次相同内容的记录（最近 09:39）'));
  expect(within(card).getByText('09:01')).toHaveAttribute('datetime',at('01:01'));
  expect(within(card).queryByText('09:39')).toBeNull();
  fireEvent.click(within(card).getByRole('button',{name:"Show more timestamps"}));
  expect(within(card).getByText('09:39')).toBeVisible();
});

it('bounds the default goal list and each evidence list, with explicit controls to read all',async()=>{
  const many=Array.from({length:10},(_,i)=>goal('goal'+i,'目标'+i,[['01:'+String(i).padStart(2,'0'),'具体记录'+i+'。']]));
  const detailed=goal('detailed','多个阶段',Array.from({length:25},(_,i)=>['02:'+String(i).padStart(2,'0'),'阶段'+i+'的具体结果。']));
  render(<ActivityTimeline review={{...review,storylines:{goals:[...many,detailed],unknownCount:0}}}/>);
  expect(screen.getAllByRole('article')).toHaveLength(8);
  fireEvent.click(screen.getByRole('button',{name:'再看 3 组内容（共 11 组）'}));expect(screen.getAllByRole('article')).toHaveLength(11);
  const card=screen.getByRole('article',{name:'多个阶段'});
  expect(within(card).getByText('阶段0的具体结果。')).toBeVisible();expect(within(card).getByText('阶段24的具体结果。')).toBeVisible();
  expect(within(card).queryByText('阶段10的具体结果。')).toBeNull();
  fireEvent.click(within(card).getByRole('button',{name:'查看全部 25 条不同内容的依据'}));
  expect(within(card).getByText('阶段10的具体结果。')).toBeVisible();expect(within(card).queryByText('阶段24的具体结果。')).toBeNull();
  fireEvent.click(within(card).getByRole('button',{name:'再显示 5 条依据'}));expect(within(card).getByText('阶段24的具体结果。')).toBeVisible();
});

it('uses actual evidence times for the last hour and restores the full-day same-goal history',()=>{
  const now=Date.parse(new Date().toISOString().slice(0,10)+'T12:00:00Z'),when=(minutes:number)=>new Date(now-minutes*60_000).toISOString();
  const currentDate=new Date(now).toISOString().slice(0,10);
  const stages={id:'current',title:'同一目标',progress:'旧日全程进度不可混入',segments:[
    {from:when(80),to:when(80),evidence:[{id:'old',at:when(80),source:'Reader',description:'八十分钟前核对旧表格。'}]},
    {from:when(5),to:when(5),evidence:[{id:'new',at:when(5),source:'Notes',description:'五分钟前核对最终卷号。'}]},
  ]};
  render(<ActivityStorylines storylines={{goals:[stages],unknownCount:0}} timezone="UTC" date={currentDate} now={now}/>);
  expect(screen.getByText('八十分钟前核对旧表格。')).toBeVisible();
  fireEvent.click(screen.getByRole('button',{name:"Past hour"}));
  expect(screen.queryByText('八十分钟前核对旧表格。')).toBeNull();expect(screen.getByText('五分钟前核对最终卷号。')).toBeVisible();
  expect(screen.queryByText('旧日全程进度不可混入')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:"Full day"}));expect(screen.getByText('八十分钟前核对旧表格。')).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(1);
});

it('keeps confirmed gaps as separate intervals and explicit timer measurements separate from sourced AI facts',async()=>{
  const g=goal('g','研读实验设置',[['01:00','核对第一张表。'],['01:04','比较了第一组误差。'],['01:09','核对第二张表。'],['01:13','比较了第二组误差。']]);
  g.segments.forEach(segment=>segment.evidence.forEach(row=>{delete row.origin;row.basis='observed';}));
  render(<ActivityTimeline review={{...review,storylines:{goals:[g],unknownCount:0},
    captureGaps:[{from:at('01:05'),to:at('01:08'),seconds:180,reason:'secure-input'}],
    sessions:[{taskId:'timer',title:'手动专注计时',from:at('00:50'),to:at('01:10'),seconds:1200,end:'stopped'}]}}/>);
  expect(screen.getAllByRole('article')).toHaveLength(2);expect(screen.getByText('专注计时 · 20 分')).toBeVisible();
  expect(screen.getByText('09:00–09:04')).toBeVisible();expect(screen.getByText('09:09–09:13')).toBeVisible();
  expect(screen.queryByText('09:00–09:13')).toBeNull();
});

it('retains source views and repeated reveal requests without using app runtime as goal evidence',async()=>{
  const user=userEvent.setup(),request={name:'Preview',request:1};
  const {rerender}=render(<ActivityTimeline review={review} revealApp={request}/>);
  expect(screen.getByRole('heading',{name:'Preview · 1 条记录'})).toHaveFocus();
  await user.click(screen.getByRole('button',{name:"By topic"}));expect(screen.getByRole('article',{name:paper.title})).toBeVisible();
  rerender(<ActivityTimeline review={{...review}} revealApp={{...request}}/>);expect(screen.getByRole('button',{name:"By topic",pressed:true})).toBeVisible();
  await user.click(screen.getByRole('button',{name:"Detailed tracks"}));expect(screen.getByRole('group',{name:'Preview 时间轨道'})).toBeVisible();
});


it('shows identical manual title and evidence text once, retaining the real source and timestamp without redundant labels',()=>{
  const text='展箱已经签收，签收号 R-27；内衬还没清点。';
  const manual=goal('manual',text,[['06:47',text,'手动记录']]);
  manual.segments[0].evidence[0].basis='observed';delete manual.segments[0].evidence[0].origin;
  render(<ActivityTimeline review={{...review,storylines:{goals:[manual],unknownCount:0}}}/>);
  const card=screen.getByRole('article');expect(within(card).getAllByText(text)).toHaveLength(1);
  expect(within(card).getByText('14:47').parentElement).toHaveTextContent('14:47 · 手动记录');
  expect(card).not.toHaveTextContent('来源记录');
});

it('restores a compact chronological goal overview and shows multiple source intervals without expanding details',async()=>{
  const other=goal('other','核对另一份资料',[['03:00','已核对另一份资料的卷号。']]);
  const second={...paper,id:'two-spans',segments:[paper.segments[0],
    ...goal('morning-screen',paper.title,[['01:05','画面显示第二组实验的误差范围。','论文阅读器']]).segments,
    ...goal('two-spans','核对论文实验限制',[['06:00','画面显示第二组实验。','笔记'],['06:05','画面显示已补充的误差范围。','笔记']]).segments,
  ]};
  render(<ActivityTimeline review={{...review,storylines:{goals:[second,other],unknownCount:0}}}/>);
  const nav=screen.getByRole('navigation',{name:"Goals and sessions overview"});
  expect(within(nav).getAllByRole('button')).toHaveLength(2);
  const card=screen.getByRole('article',{name:paper.title});
  expect(within(card).getByText('09:00–09:05')).toBeVisible();expect(within(card).getByText('14:00–14:05')).toBeVisible();
  await userEvent.setup().click(within(nav).getByRole('button',{name:"Jump to"+paper.title}));
  expect(card).toHaveFocus();
});

it('shows attested material sightings as separate times without claiming pages, outcomes or a continuous span',async()=>{
  const material=goal('material','查看《Synthetic Field Handbook》',[
    ['01:00','查看《Synthetic Field Handbook》','Synthetic Reader'],
    ['01:04','查看《Synthetic Field Handbook》','Synthetic Reader'],
    ['02:30','查看《Synthetic Field Handbook》','Synthetic Reader'],
  ]);
  material.segments.forEach(segment=>segment.evidence.forEach(row=>{row.basis='observed-material';}));
  render(<ActivityStorylines storylines={{goals:[material],unknownCount:0}} timezone="UTC" date={date} now={Date.parse(at('03:00'))}/>);
  const card=screen.getByRole('article',{name:'看过《Synthetic Field Handbook》'});
  expect(within(card).getByText('记录到 3 次查看；页码、章节和专注时长未知。')).toBeVisible();
  const samples=within(card).getByRole('list',{name:"Material views"});
  expect(within(samples).getAllByRole('listitem')).toHaveLength(3);
  expect(within(card).queryByLabelText("Recorded sessions")).toBeNull();
  expect(within(card).queryByText('01:00–02:30')).toBeNull();
  await userEvent.setup().click(screen.getByRole('button',{name:"Past hour"}));
  const recentCard=screen.getByRole('article',{name:'看过《Synthetic Field Handbook》'});
  expect(within(recentCard).queryByText('01:00')).toBeNull();
  expect(within(recentCard).getByText('02:30')).toBeVisible();
  expect(within(recentCard).getByText('记录到 1 次查看；页码、章节和专注时长未知。')).toBeVisible();
});

it('keeps meaningful window titles on the default page as deduplicated expandable clues, excluding generic windows',async()=>{
  const hints=goal('hints','窗口线索',[
    ['01:00','窗口标题 · Matrix route boundary audit — Synthetic Chat','Synthetic Chat'],
    ['01:04','窗口标题 · Matrix route boundary audit — Synthetic Chat','Synthetic Chat'],
    ['01:06','窗口标题 · Queue splitting strategy — Synthetic Chat','Synthetic Chat'],
    ['01:07','窗口标题 · README.md','Synthetic Chat'],
    ['01:08','窗口标题 · 保存文件','Synthetic Chat'],
  ]);hints.evidenceKind='screen-text';
  render(<ActivityStorylines storylines={{goals:[hints],unknownCount:0}} timezone="UTC"/>);
  expect(screen.queryByRole('article')).toBeNull();
  const region=screen.getByRole('region',{name:"Other window clues"});
  expect(within(region).getByText('仅有题名，不代表阅读或工作成果')).toBeVisible();
  await userEvent.setup().click(region.querySelector('summary')!);
  expect(within(region).getAllByText('Matrix route boundary audit',{exact:true})).toHaveLength(1);
  expect(within(region).getByText('01:04')).toBeVisible();
  expect(within(region).getByText('Queue splitting strategy',{exact:true})).toBeVisible();
  expect(within(region).queryByText('README.md',{exact:false})).toBeNull();
  expect(within(region).queryByText('保存文件',{exact:false})).toBeNull();
  expect(region.querySelector('.activity-track')).toBeNull();
});

it('keeps verified summaries readable while folding raw questions and replies behind role-specific controls',async()=>{
  const chat=goal('raw-chat','核对合成交接清单',[
    ['01:00','提问摘录「请逐项检查合成清单，不要发送。」；结果待确认'],
    ['01:02','答复摘录「清单有两处格式问题，尚未发送。」'],
    ['01:03','对话摘要 · 已定位两处格式问题；尚未发送。'],
  ]);
  chat.segments[0].evidence[0].basis='ai-question';
  render(<ActivityStorylines storylines={{goals:[chat],unknownCount:0}} timezone="UTC"/>);
  const card=screen.getByRole('article',{name:'核对合成交接清单'});
  expect(within(card).getByText('已定位两处格式问题；尚未发送。')).toBeVisible();
  const question=within(card).getByText('提问摘录「请逐项检查合成清单，不要发送。」；结果待确认');
  const reply=within(card).getByText('答复摘录「清单有两处格式问题，尚未发送。」');
  expect(question).not.toBeVisible();expect(reply).not.toBeVisible();
  expect(within(card).getByText('01:00').parentElement).toHaveTextContent('01:00 · Codex · 提问 · 结果待确认');
  await userEvent.setup().click(within(card).getByText('查看提问原文'));
  expect(question).toBeVisible();expect(reply).not.toBeVisible();
  await userEvent.setup().click(within(card).getByText('查看答复原文'));
  expect(reply).toBeVisible();
});

it('uses a readable conversation label when an old goal headline is only the quoted question',()=>{
  const question='请检查这份合成清单。';
  const chat=goal('no-headline',question,[['01:00','提问摘录「'+question+'」；结果待确认']]);
  chat.segments[0].evidence[0].basis='ai-question';
  render(<ActivityStorylines storylines={{goals:[chat],unknownCount:0}} timezone="UTC"/>);
  const card=screen.getByRole('article',{name:'与 Codex 的对话'});
  expect(within(card).getByRole('heading',{name:'与 Codex 的对话'})).toBeVisible();
  expect(within(card).getByText('查看提问原文')).toBeVisible();
  expect(within(card).getByText('提问摘录「'+question+'」；结果待确认')).not.toBeVisible();
});


it('retains separate question and reply controls for legacy evidence that combined both excerpts',async()=>{
  const chat=goal('legacy-excerpts','合成记录核对',[
    ['01:00','提问摘录「请核对合成编号。」；答复摘录「编号尚未核实。」'],
  ]);
  render(<ActivityStorylines storylines={{goals:[chat],unknownCount:0}} timezone="UTC"/>);
  const card=screen.getByRole('article',{name:'合成记录核对'});
  expect(within(card).getByText('查看提问原文')).toBeVisible();
  expect(within(card).getByText('查看答复原文')).toBeVisible();
  expect(within(card).getByText('提问摘录「请核对合成编号。」')).not.toBeVisible();
  await userEvent.setup().click(within(card).getByText('查看答复原文'));
  expect(within(card).getByText('答复摘录「编号尚未核实。」')).toBeVisible();
});
