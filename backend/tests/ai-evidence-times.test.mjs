import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { groupAiConversations, isParentTurnContent } from '../../contracts/ai-conversations.ts';
import { buildActivityStorylines } from '../src/activity-storylines.ts';
import { dailyWork } from '../src/daily-work.ts';
import { addStudyActivities } from '../src/study-discussions.ts';
import { createConversationSummaries } from '../src/conversation-summary.ts';

const at = time => '2026-11-30T' + time + ':00+08:00';
const question = '请核对桦木样册附录的三处卷号，先把疑点列给我。';
const answer = '三处卷号中，第二处和目录不一致。可以先核对第十四卷。';
const row = (runId,from,to,fields={}) => ({ appName:'Codex',conversationId:'birch-book',conversationTurnId:'one',
  conversationTitle:'桦木样册附录卷号',title:'桦木样册附录卷号',runId,from:at(from),to:at(to),state:'finished',...fields });
const owner = row('owner','08:58','09:22',{userExcerpt:question,assistantExcerpt:answer});
const worker = row('worker','08:59','10:51');
const other = row('parallel','09:03','10:18');
const review = sessions => ({date:'2026-11-30',timezone:'Asia/Shanghai',observations:[],aiSessions:sessions,
  captureGaps:[{from:at('09:00'),to:at('11:00'),seconds:7200,reason:'screen-locked'}]});
const facts = r => buildActivityStorylines(r).goals.flatMap(g=>g.segments.flatMap(s=>s.evidence));

test('original question and completed answer survive a simultaneous running worker and its later empty finish', () => {
  const expected = [['ai-question',new Date(at('08:58')).toISOString()],['ai-reply',new Date(at('09:22')).toISOString()]];
  const initial=facts(review([owner]));
  for (const background of [{...worker,state:'running',to:at('10:30')},worker]) {
    const sessions=[owner,background,other], evidence=facts(review(sessions));
    assert.deepEqual(evidence.map(e=>[e.basis,e.at]),expected);
    assert.deepEqual(evidence.map(e=>e.id),initial.map(e=>e.id));
    assert.match(evidence[0].description,/提问摘录.*三处卷号/);
    assert.match(evidence[1].description,/答复.*第十四卷/);
    const chat=groupAiConversations(sessions)[0];
    assert.equal(chat.to,Date.parse(background.to) > Date.parse(other.to) ? Date.parse(background.to) : Date.parse(other.to));
    assert.equal(chat.state,background.state);
    assert.equal(chat.activeSeconds,(chat.to-chat.from)/1000);
  }
});

test('copied text stays at the earliest supported point; genuine revisions and independent turns remain', () => {
  const copy={...worker,userExcerpt:question,assistantExcerpt:answer};
  const revision=row('revision','10:55','10:59',{assistantExcerpt:'更正：目录应为第十五卷。'});
  const independent=row('next','11:10','11:12',{conversationTurnId:'two',userExcerpt:question,assistantExcerpt:answer});
  const e=facts(review([independent,copy,other,owner,revision]));
  assert.deepEqual(e.map(x=>x.at),['08:58','09:22','10:59','11:10','11:12'].map(t=>new Date(at(t)).toISOString()));
  assert.equal(e.filter(x=>x.basis==='ai-reply').length,3);
});

test('unfinished or interrupted text and overnight results are not completed reply evidence', () => {
  for (const state of ['running','interrupted']) {
    const e=facts(review([{...owner,state}]));
    assert.deepEqual(e.map(x=>x.basis),['ai-question']);
    assert.doesNotMatch(JSON.stringify(e),/第十四卷/);
  }
  const overnight={...owner,to:'2026-12-01T00:00:00+08:00',assistantExcerpt:'NEXT_DAY_PRIVATE_RESULT',turnSummary:{title:'未来结果',summary:'NEXT_DAY_PRIVATE_RESULT'}};
  assert.doesNotMatch(JSON.stringify(buildActivityStorylines(review([overnight]))),/NEXT_DAY_PRIVATE_RESULT|未来结果/);
  assert.equal(facts(review([worker,other])).length,0);
});

test('later human evidence stays separate; no AI span becomes user attention or a long evidence interval', () => {
  const r=review([owner,worker,other]);
  r.observations=[{id:'human',at:at('11:06'),source:'manual',summary:'我已逐项核对，改正了第二处卷号。'}];
  const stories=buildActivityStorylines(r),e=stories.goals.flatMap(g=>g.segments.flatMap(s=>s.evidence));
  assert.equal(e.find(x=>x.id==='o:human').at,new Date(at('11:06')).toISOString());
  assert.equal(e.find(x=>x.id==='o:human').basis,'observed');
  assert.ok(stories.goals.every(g=>g.segments.every(s=>s.from===s.to)));
  assert.doesNotMatch(JSON.stringify(stories),/seconds|小时|工作时长/);
});

test('daily work uses the actual reply record, not the question or aggregate worker endpoint, and filters old-day results', () => {
  const [activity]=dailyWork([], [owner,{...worker,state:'running'},other]);
  assert.equal(activity.events[0].at,new Date(at('09:22')).toISOString());
  assert.match(activity.events[0].evidence,/第十四卷/);
  const midnight={...owner,to:'2026-12-01T00:00:00+08:00',assistantExcerpt:'NEXT_DAY_PRIVATE_RESULT'};
  assert.doesNotMatch(JSON.stringify(dailyWork([], [midnight],[],{date:'2026-11-30',timezone:'Asia/Shanghai'})),/NEXT_DAY_PRIVATE_RESULT/);
});

test('empty worker heartbeats do not make old content eligible for a new task-summary request', async () => {
  let calls=0;
  const summarize=createConversationSummaries({fetcher:async()=>{calls++;throw Error('must not request');}});
  summarize([owner,worker],Date.parse(at('10:00')));
  await delay(5);
  assert.equal(calls,0);
});

test('study feedback uses its actual reply time and never consumes future or unfinished feedback', () => {
  const task={id:'study',title:'用 GPT 学习应用统计'};
  const source={...owner,taskId:'study',userExcerpt:'我的答案是样本均值为25分钟，对吗？',assistantExcerpt:'完全正确。'};
  const status=()=>({taskId:'study',title:task.title,accomplishments:[]});
  const actual=status();
  addStudyActivities([actual],[task],[],[source,{...worker,taskId:'study'}],Date.parse(at('11:00')));
  assert.equal(actual.studyActivities[0].at,new Date(at('09:22')).toISOString());
  assert.equal(actual.accomplishments.length,1);
  for (const future of [{...source,to:at('11:01')},{...source,state:'running'}]) {
    const unknown=status();addStudyActivities([unknown],[task],[],[future],Date.parse(at('11:00')));
    assert.equal(unknown.accomplishments.length,0);
  }
});

test('equal-millisecond question/reply sources keep deterministic provenance even when duplicated rows reverse', () => {
  const same={...owner,to:owner.from};
  const copy={...same,runId:'z-copy'};
  for (const sessions of [[same,copy],[copy,same]]) {
    const e=facts(review(sessions));
    assert.deepEqual(e.map(x=>x.basis),['ai-question','ai-reply']);
    assert.ok(e.every(x=>x.sourceRunId==='owner' && x.sourceFrom===new Date(owner.from).toISOString()));
  }
});

test('private HTTP and direct reads keep original midnight endpoints, with no phantom question or prior-day reply', async t => {
  const { createAiActivityJournal } = await import('../src/ai-activity.ts');
  const { createReviewHttp } = await import('../src/focus-review-http.ts');
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  for (const timezone of ['UTC','Asia/Shanghai']) {
    const suffix=timezone==='UTC'?'Z':'+08:00';
    const first=Date.parse('2026-11-30T23:58:00'+suffix),boundary=Date.parse('2026-12-01T00:00:00'+suffix);
    const now=boundary+5*60_000;
    const initial={version:1,spans:[{...owner,from:first,to:boundary,runId:'midnight',assistantExcerpt:'EXACT_MIDNIGHT_REPLY'},
      {...worker,from:first,to:boundary,runId:'empty-midnight'},
      {...worker,from:first,to:boundary,state:'running',runId:'unfinished-midnight'}]};
    const journal=createAiActivityJournal({read:async()=>structuredClone(initial),write:async()=>{throw Error('read only');}});
    const makeReview=async date=>{
      const begin=Date.parse(date+'T00:00:00'+suffix);
      return {...review(await journal.read(begin,begin+86400_000,now)),date,today:'2026-12-01',timezone,
        sessions:[],totalSeconds:0,summary:'',partial:false,trackingSince:new Date(first).toISOString()};
    };
    const yesterday=await makeReview('2026-11-30'),today=await makeReview('2026-12-01');
    const original=today.aiSessions.find(s=>s.runId==='midnight');
    assert.equal(original.from,new Date(boundary).toISOString());
    assert.equal(original.to,original.from);
    assert.equal(original.sourceFrom,new Date(first).toISOString());
    assert.equal(original.sourceTo,new Date(boundary).toISOString());
    assert.ok(today.aiSessions.some(s=>s.runId==='empty-midnight')); // Late metadata may still be resolved.
    assert.ok(!today.aiSessions.some(s=>s.runId==='unfinished-midnight'));
    const lateBound={...today.aiSessions.find(s=>s.runId==='empty-midnight'),conversationTurnId:'late',assistantExcerpt:'LATE_BOUND_REPLY'};
    assert.deepEqual(facts({...today,aiSessions:[lateBound]}).map(e=>[e.basis,e.at]),[['ai-reply',new Date(boundary).toISOString()]]);
    const lateOld={...yesterday.aiSessions.find(s=>s.runId==='empty-midnight'),conversationTurnId:'late',assistantExcerpt:'LATE_BOUND_REPLY'};
    assert.doesNotMatch(JSON.stringify(buildActivityStorylines({...yesterday,aiSessions:[lateOld]})),/LATE_BOUND_REPLY/);
    assert.deepEqual(facts(today).map(e=>e.basis),['ai-reply']);
    assert.deepEqual(facts(yesterday).map(e=>e.basis),['ai-question']);
    assert.doesNotMatch(JSON.stringify(buildActivityStorylines(yesterday)),/EXACT_MIDNIGHT_REPLY/);
    const handler=createReviewHttp({observe:async()=>{},read:makeReview}, {read:async()=>({records:[]})},
      async()=>({timezone,date:'2026-11-01',tasks:[]}),undefined,()=>now,sessions=>({sessions,summaries:{}}),()=>[]);
    const server=createServer(async(req,res)=>{try{await handler(req,res);}catch(error){res.statusCode=500;res.end(error.stack);}});
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
    const get=async date=>{
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/focus-review?date='+date);
      assert.equal(response.status,200);return response.json();
    };
    const old=await get('2026-11-30'),fresh=await get('2026-12-01');
    assert.doesNotMatch(JSON.stringify([old.storylines,old.workActivities,old.summary,old.aiConversationSummaries]),/EXACT_MIDNIGHT_REPLY/);
    assert.deepEqual(fresh.storylines.goals.flatMap(g=>g.segments.flatMap(s=>s.evidence)).map(e=>[e.basis,e.at]),[['ai-reply',new Date(boundary).toISOString()]]);
    assert.equal(fresh.workActivities[0].events[0].at,new Date(boundary).toISOString());
  }
});


test('resolved Codex parent context never receives a child run time, even if that child finished before the parent', () => {
  const canonical='codex-'+'a'.repeat(24);
  const parent={...owner,runId:canonical,conversationTurnId:canonical};
  const borrowed={...row('codex-'+'b'.repeat(24),'08:59','09:01',{userExcerpt:question,assistantExcerpt:answer}),conversationTurnId:canonical};
  assert.equal(isParentTurnContent(borrowed),true);
  assert.equal(isParentTurnContent(parent),false);
  assert.equal(isParentTurnContent({...borrowed,runId:undefined}),false);
  assert.equal(isParentTurnContent({...borrowed,runId:'legacy-unresolved'}),false);
  assert.equal(isParentTurnContent({...borrowed,appName:'ChatGPT'}),false);
  assert.equal(isParentTurnContent({...borrowed,conversationTurnId:'old-unresolved-turn'}),false);
  const e=facts(review([borrowed,parent,worker]));
  assert.deepEqual(e.map(x=>x.at),['08:58','09:22'].map(t=>new Date(at(t)).toISOString()));
  assert.ok(e.every(x=>x.sourceRunId===canonical));
  const alone=groupAiConversations([borrowed])[0].turns[0];
  assert.equal(alone.userExcerpt,question);assert.equal(alone.assistantExcerpt,answer);
  const dated=groupAiConversations([borrowed],review([borrowed]))[0].turns[0];
  assert.equal(dated.userExcerpt,undefined);assert.equal(dated.assistantExcerpt,undefined);
  assert.equal(borrowed.assistantExcerpt,answer);
  assert.deepEqual(alone.evidence,[]);assert.deepEqual(facts(review([borrowed])),[]);
  assert.deepEqual(dailyWork([], [borrowed]),[]);
  const independent={...borrowed,conversationTurnId:borrowed.runId};
  assert.deepEqual(facts(review([independent])).map(x=>x.at),['08:59','09:01'].map(t=>new Date(at(t)).toISOString()));
});


test('local daily synthesis retains source-backed singleton questions and replies without requiring an activity interval', async () => {
  const { synthesisEvidence }=await import('../../contracts/daily-synthesis.ts');
  const r=review([owner,worker]);r.storylines=buildActivityStorylines(r);
  const e=synthesisEvidence(r);
  assert.deepEqual(e.map(x=>x.at),['08:58','09:22'].map(t=>new Date(at(t)).toISOString()));
  assert.ok(e.every(x=>x.sourceLabel==='Codex'));
  assert.match(e[0].summary,/提问摘录/);assert.match(e[1].summary,/答复摘录/);
  assert.deepEqual(synthesisEvidence({...review([worker]),storylines:buildActivityStorylines(review([worker]))}),[]);
});

test('a late-bound Codex source at midnight remains traceable in the next day, never at a clipped question point', async t => {
  const { DatabaseSync }=await import('node:sqlite');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {codexRunId,resolveCodexConversations}=await import('../src/codex-conversations.ts');
  const {createAiActivityJournal}=await import('../src/ai-activity.ts');
  const dir=await mkdtemp(join(tmpdir(),'ai-midnight-source-'));
  const databasePath=join(dir,'synthetic.sqlite'),statePath=join(dir,'synthetic-state.sqlite');
  const db=new DatabaseSync(databasePath),state=new DatabaseSync(statePath);
  state.exec("CREATE TABLE threads(id TEXT PRIMARY KEY,source TEXT,title TEXT,name TEXT); CREATE TABLE thread_spawn_edges(child_thread_id TEXT PRIMARY KEY,parent_thread_id TEXT);");
  state.prepare('INSERT INTO threads VALUES(?,?,?,?)').run('synthetic','cli','合成校样','合成校样');
  t.after(async()=>{db.close();state.close();await rm(dir,{recursive:true,force:true});});
  db.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,root_turn_id TEXT,first_user_item_id TEXT,
    final_agent_item_id TEXT,started_at INTEGER,completed_at INTEGER);
    CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,item_type TEXT,item_json TEXT);`);
  const first=Date.parse('2026-11-30T23:58:00+08:00'),boundary=Date.parse('2026-12-01T00:00:00+08:00');
  db.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?,?,?)').run('synthetic','one','one','u','a',first/1000,boundary/1000);
  db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?)').run('synthetic','one','u','userMessage',JSON.stringify({type:'userMessage',content:[{type:'text',text:'核对昨晚的合成校样。'}]}));
  db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?)').run('synthetic','one','a','agentMessage',JSON.stringify({type:'agentMessage',text:'午夜完成了合成校样核对。',phase:'final_answer'}));
  const runId=codexRunId({thread_id:'synthetic',turn_id:'one'});
  const journal=createAiActivityJournal({read:async()=>({version:1,spans:[{appName:'Codex',runId,title:'轮次',from:first,to:boundary,state:'finished'}]}),write:async()=>assert.fail('read only')});
  const resolve=async(begin,end)=>resolveCodexConversations(await journal.read(begin,end,boundary+1000),{databasePath,statePath});
  const old=await resolve(first-86400_000,boundary),fresh=await resolve(boundary,boundary+86400_000);
  assert.equal(fresh[0].assistantExcerpt,'午夜完成了合成校样核对。');
  const freshFacts=facts({...review(fresh),date:'2026-12-01'});
  assert.deepEqual(freshFacts.map(e=>[e.basis,e.at,e.sourceRunId]),[['ai-reply',new Date(boundary).toISOString(),runId]]);
  assert.equal(facts(review(old)).length,1);
  assert.doesNotMatch(JSON.stringify(buildActivityStorylines(review(old))),/午夜完成/);
});
