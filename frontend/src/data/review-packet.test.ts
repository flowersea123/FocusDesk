import {afterEach,expect,it,vi} from 'vitest';
import {makePacket,selectPacket} from './review-packet';
import type {FocusReview} from '../../../contracts/focus-review';
import {approvedReviewPacket} from '../../../backend/src/codex-review';
import {reviewMaterials} from '../../../contracts/review-material';
const date='2026-06-02';
const feedback={planDate:'2026-06-01',reviewedOn:date,plan:'PRIVATE_PLAN：发前并排核对两种语言的时间。',
  outcome:'PRIVATE_OUTCOME：并排核对发现时间不一致。',revision:'PRIVATE_REVISION'};
function review(timezone='Asia/Shanghai'):FocusReview {
  return {date,today:date,timezone,trackingSince:date,partial:false,totalSeconds:0,sessions:[],
    observations:[{id:'note',at:'2026-06-01T16:01:00Z',source:'manual',summary:'其他记录'}],
    summary:'',suggestion:null,experiment:null,previousExperimentDate:null,experimentFeedbacks:[feedback]};
}
afterEach(()=>vi.unstubAllGlobals());

it('leads with selectable current-day feedback and its existing plan, using day precision and stable provenance',()=>{
  const packet=makePacket(review(),'synthetic');const records=packet.days[0].records;
  expect(records.slice(0,2).map(row=>row.id)).toEqual(['/experiments/2026-06-01/plan','/experiments/2026-06-01/outcome']);
  expect(records[0].kind).toBe('experiment-plan');expect(records[1].kind).toBe('experiment-outcome');
  expect(records.slice(0,2).every(row=>row.at===date)).toBe(true);expect(records[0].ref).toBe(records[1].ref);
  expect(records[1].text).toContain('计划日期：2026-06-01');expect(records[1].text).toContain('反馈日期：2026-06-02');
  expect(records[1].text).toContain('现存计划：'+feedback.plan);expect(records[1].text).toContain(feedback.outcome);
  expect(records[1].text).toContain('用户填写的反馈：');expect(JSON.stringify(packet)).not.toContain('PRIVATE_REVISION');
});

it('selecting feedback alone includes its visible necessary plan context, but never another unselected row',()=>{
  const packet=makePacket(review(),'synthetic');
  const selected=selectPacket(packet,new Set(['/experiments/2026-06-01/outcome']));
  expect(selected.scope).toEqual({available:3,selected:1});expect(selected.days[0].records).toHaveLength(1);
  expect(selected.days[0].records[0].text).toContain(feedback.plan);expect(selected.days[0].records[0].text).toContain(feedback.outcome);
  expect(JSON.stringify(selected)).not.toContain('其他记录');
  const planOnly=selectPacket(packet,new Set(['/experiments/2026-06-01/plan']));
  expect(JSON.stringify(planOnly)).toContain('PRIVATE_PLAN');expect(JSON.stringify(planOnly)).not.toContain('PRIVATE_OUTCOME');
});

it('keeps preparation and empty selection local without a write request or unselected private feedback',()=>{
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  const selected=selectPacket(makePacket(review(),'synthetic'),new Set());
  expect(selected.days[0].records).toEqual([]);expect(selected.scope.selected).toBe(0);
  expect(JSON.stringify(selected)).not.toContain('PRIVATE_');expect(fetcher).not.toHaveBeenCalled();
});

it('allows a standalone unreviewed plan, while excluding a future or unknown feedback from the plan day',()=>{
  const earlier={...review(),date:'2026-06-01',observations:[],experiment:{date:'2026-06-01',plan:'现存独立计划',outcome:'PRIVATE_FUTURE_RESULT',revision:'PRIVATE_REVISION',reviewedOn:date}};
  const known=makePacket(earlier,'synthetic');
  expect(known.days[0].records.map(row=>row.kind)).toEqual(['experiment-plan']);
  expect(known.days[0].records[0].text).toContain('现存计划');expect(JSON.stringify(known)).not.toContain('PRIVATE_FUTURE_RESULT');
  const legacy=makePacket({...earlier,experiment:{...earlier.experiment,reviewedOn:undefined},experimentFeedbacks:undefined},'synthetic');
  expect(legacy.days[0].records.map(row=>row.kind)).toEqual(['experiment-plan']);expect(JSON.stringify(legacy)).not.toContain('PRIVATE_FUTURE_RESULT');
});

it('does not duplicate the plan when its own day also has feedback or leak a future projected outcome',()=>{
  const current={...review(),observations:[],experiment:{date,plan:feedback.plan,outcome:feedback.outcome,revision:'private'},
    experimentFeedbacks:[{...feedback,planDate:date},{...feedback,planDate:'2026-06-01',reviewedOn:'2026-06-03',outcome:'PRIVATE_FUTURE'}]};
  const packet=makePacket(current,'synthetic');
  expect(packet.days[0].records.map(row=>row.kind)).toEqual(['experiment-plan','experiment-outcome']);
  expect(JSON.stringify(packet)).not.toContain('PRIVATE_FUTURE');
});

it.each(['UTC','Asia/Shanghai'])('day-only experiment rows pass the real consent validator in %s without a made-up clock time',timezone=>{
  const input={...review(timezone),observations:[]};
  const selected=selectPacket(makePacket(input,'synthetic'),new Set(['/experiments/2026-06-01/outcome']));
  const approved=approvedReviewPacket({consent:true,packet:selected});
  expect(approved.days[0].records[0].at).toBe(date);
  expect(()=>approvedReviewPacket({consent:false,packet:selected})).toThrow();
});

it('keeps multiple reviewed plans separate and excludes an unselected private plan and feedback',()=>{
  const other={planDate:'2026-05-31',reviewedOn:date,plan:'OTHER_PRIVATE_PLAN',outcome:'OTHER_PRIVATE_OUTCOME'};
  const packet=makePacket({...review(),experimentFeedbacks:[feedback,other]},'synthetic');
  const plans=packet.days[0].records.filter(row=>row.kind==='experiment-plan');
  expect(plans).toHaveLength(2);expect(plans[0].ref).not.toBe(plans[1].ref);
  const one=selectPacket(packet,new Set(['/experiments/2026-06-01/outcome']));
  expect(one.scope).toEqual({available:5,selected:1});
  expect(one.days[0].records[0].text).toContain(feedback.plan);
  expect(JSON.stringify(one)).not.toContain('OTHER_PRIVATE');
});

it('selects only the excerpt witnessed on each local date of a run, including an exact midnight reply', () => {
  const snapshot = review();
  const sourceFrom = '2026-06-01T23:58:00+08:00';
  const midnight = '2026-06-02T00:00:00+08:00';
  const nextReply = '2026-06-02T00:17:00+08:00';
  const content = {runId:'synthetic', appName:'Codex', state:'finished' as const, title:'PRIVATE_TITLE',
    userExcerpt:'PREVIOUS_REQUEST', assistantExcerpt:'CURRENT_REPLY',
    turnSummary:{title:'PRIVATE_TITLE',summary:'PRIVATE_COMBINED_SUMMARY'}};
  const dayRow = (day:string, from:string, to:string, sourceTo:string) => {
    const aiSessions = [{...content,from,to,sourceFrom,sourceTo}];
    const packet = makePacket({...snapshot,date:day,aiSessions},'synthetic');
    return packet.days[0].records.find(row => row.id === '/aiSessions/0')!;
  };
  const before = dayRow('2026-06-01',sourceFrom,midnight,nextReply);
  expect(before.at).toBe(sourceFrom);
  expect(before.text).toContain(content.userExcerpt);
  expect(before.text).toContain('最终状态未知');
  expect(before.text).not.toContain(content.assistantExcerpt);
  for (const end of [midnight,nextReply]) {
    const after = dayRow(date,midnight,end,end);
    expect(after.at).toBe(end);
    expect(after.text).toContain(content.assistantExcerpt);
    expect(after.text).not.toContain(content.userExcerpt);
    expect(after.text).not.toContain(content.title);
    expect(after.text).not.toContain(content.turnSummary.summary);
  }
  const later = dayRow('2026-06-01',sourceFrom,midnight,midnight);
  expect(later.text).toContain(content.userExcerpt);
  expect(later.text).not.toContain(content.assistantExcerpt);
});

it('selects the original Codex conversation for its text and keeps a background run independently retrievable', () => {
  const owner = 'codex-' + 'a'.repeat(24);
  const parent = {appName:'Codex',runId:owner,conversationTurnId:owner,conversationId:'chat',title:'PRIVATE_TITLE',
    state:'finished' as const,userExcerpt:'PRIVATE_REQUEST',assistantExcerpt:'PRIVATE_ANSWER',
    from:date+'T08:58:00+08:00',to:date+'T09:22:00+08:00'};
  const child = {...parent,runId:'codex-' + 'b'.repeat(24),to:date+'T09:05:00+08:00'};
  const input = {...review(),observations:[],experimentFeedbacks:[],aiSessions:[child,parent]};
  const packet = makePacket(input,'synthetic');
  const materials = reviewMaterials(packet.days[0].records);
  expect([...materials.contentIds]).toEqual(['/aiSessions/1']);
  expect(materials.records).toHaveLength(2);
  const childOnly = selectPacket(packet,new Set(['/aiSessions/0']));
  const row = approvedReviewPacket({consent:true,packet:childOnly}).days[0].records[0];
  expect(row.kind).toBe('ai-run');
  expect(row.text).toContain(child.to);
  expect(row.text).not.toContain('PRIVATE_');
  expect(packet.days[0].records[1].text).toContain(parent.assistantExcerpt);
  expect(input.aiSessions[0].assistantExcerpt).toBe('PRIVATE_ANSWER');
});
