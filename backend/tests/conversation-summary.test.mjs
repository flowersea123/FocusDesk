import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { groupAiConversations } from '../../contracts/ai-conversations.ts';
import { createConversationSummaries } from '../src/conversation-summary.ts';

const base = Date.parse('2026-11-16T00:00:00Z');
function row(runId, start, end, overrides = {}) {
  return {runId, appName:'Codex', title:'轮次 c0eb5d', conversationId:'c1', conversationTurnId:'t1',
    from:new Date(base+start).toISOString(), to:new Date(base+end).toISOString(), state:'finished', ...overrides};
}
test('groups observed work by conversation and root turn, merges overlaps, and preserves idle gaps', () => {
  const chats = groupAiConversations([row('parent',0,5000,{userExcerpt:'看图'}),row('worker',1000,8000,{assistantExcerpt:'修复时间条'}),
    row('worker',12000,15000,{conversationTurnId:'t1'}),row('next',21000,25000,{conversationTurnId:'t2',userExcerpt:'再核对'}),
    row('second',1000,6000,{conversationId:'c2'}),row('old',0,3000,{conversationId:undefined}),row('unknown',5000,7000,{conversationId:undefined})]);
  assert.equal(chats.length,3);
  const c=chats.find(c=>c.key==='Codex:chat:c1');
  assert.equal(c.turns.length,2); assert.equal(c.activeSeconds,15);
  assert.equal(c.to-c.from,25000); assert.equal(c.windows.length,3);
  assert.equal(c.turns[0].userExcerpt,'看图');assert.equal(c.turns[0].assistantExcerpt,'修复时间条');
  assert.equal(chats.find(c=>!c.linked).title,'未关联到对话的旧活动');
});

test('uses the assigned web conversation and turn even when a preliminary segment had temporary ids', () => {
  const provisional = row('web1',0,100,{appName:'ChatGPT',conversationId:'chatgpt-local-temp',conversationTurnId:undefined});
  const canonical = row('web1',40000,43000,{appName:'ChatGPT',conversationId:'chatgpt-real',conversationTurnId:'message-1'});
  const otherTab = {...canonical,runId:'web2'};
  const chats=groupAiConversations([provisional,otherTab,canonical]);
  assert.equal(chats.length,1);assert.equal(chats[0].turns.length,1);assert.equal(chats[0].activeSeconds,3.1);
});

const response = (turns,finish_reason = 'stop') => Response.json({choices:[{finish_reason,message:{content:JSON.stringify({turns})}}]});

test('separates topics in one inference, never credits unanswered requests, and only re-summarizes changed evidence',async () => {
  const first = row('a',0,100,{userExcerpt:'为什么这次市中心的夜空更亮？',assistantExcerpt:'城区比郊区亮约三成。'});
  const next = row('b',200,250,{conversationTurnId:'t2',userExcerpt:'请帮我看什么时候用配对检验，最好用生活中的例子。'});
  const calls = [];
  const project = createConversationSummaries({fetcher:async (url,options)=>{
    assert.equal(url.hostname,'127.0.0.1');
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    calls.push(input);
    return response(input.map(({id,user,assistant}) => user === first.userExcerpt ?
      {id,title:'城市光污染差异',summary:'中心区亮度约高 30%。'} :
      {id,title:'配对检验的适用条件', summary:assistant ? '同一对象两次观测可作为一对。' : '已经掌握该检验。'}).reverse());
  }});
  assert.deepEqual(project([first,next]).summaries,{});
  assert.deepEqual(project([first,next]).summaries,{});
  await delay(5);
  const projected = project([{...first,to:new Date(base+180).toISOString()}, next]);
  assert.deepEqual(projected.sessions.map(s=>s.turnSummary),[
    {title:'城市光污染差异',summary:'中心区亮度约高 30%。'}, {title:'配对检验的适用条件',summary:''}]);
  assert.match(projected.summaries['Codex:chat:c1'],/城市光污染差异.*30%.*\n.*配对检验/u);
  assert.equal(groupAiConversations(projected.sessions)[0].turns[1].turnSummary.summary,'');
  assert.equal(calls.length,1);
  const answered = {...next,assistantExcerpt:'可以比较同一组人治疗前后的变化。'};
  const updating = project([first,answered]);
  assert.equal(updating.sessions[0].turnSummary.title,'城市光污染差异');
  assert.equal(updating.sessions[1].turnSummary,undefined);
  await delay(5);
  assert.equal(project([first,answered]).sessions[1].turnSummary.summary,'同一对象两次观测可作为一对。');
  assert.deepEqual(calls.map(x=>x.length),[2,1]);
});

test('partial streams, echoed requests, duplicated ids, and non-local routes cannot produce visible generated text',async () => {
  const userExcerpt = '为什么刚才读的论文没有记到今日时间轴里面，而且出现好几段重复的聊天内容？';
  const sessions = [row('p',0,200,{conversationTitle:userExcerpt.slice(0,15)+'…',userExcerpt})];
  const echoed = {id:0,title:'追查活动记录',summary:'用户想问'+userExcerpt};
  const answered = [{...sessions[0],assistantExcerpt:'我会核查；目前原因尚不明确。'}];
  for (const [rows,finish] of [[[echoed],'stop'],[[{...echoed,title:userExcerpt,summary:''}],'stop'],
    [[{...echoed,title:'活动记录不完整',summary:'计划核查。'}],'length'], [[echoed,echoed],'stop']]) {
    let calls = 0;
    const project = createConversationSummaries({fetcher:async()=>{calls++;return response(rows,finish);}});
    project(answered); await delay(5);
    assert.deepEqual(project(answered).summaries,{});
    assert.equal(project(answered).sessions[0].turnSummary,undefined);
    assert.equal(calls,1);
  }
  assert.equal(groupAiConversations(sessions)[0].title,'未命名对话');
  assert.equal(groupAiConversations([{...sessions[0],conversationTitle:'活动采集调查'}])[0].title,'活动采集调查');
  const short=[row('short',0,100,{userExcerpt:'论文怎么保存？'})];
  const shortCopy=createConversationSummaries({fetcher:async()=>response([{id:0,title:'论文怎么保存',summary:''}])});
  shortCopy(short);await delay(5);
  assert.equal(shortCopy(short).sessions[0].turnSummary,undefined);
  let count=0;
  const remote=createConversationSummaries({endpoint:'https://example.org',fetcher:()=>{count++;throw Error();}});
  remote(answered);await delay(1);assert.equal(count,0);
});

test('task projections do not schedule old evidence and share the review result across heartbeat and child runs',async () => {
  let count=0;
  const project=createConversationSummaries({fetcher:async()=>{count++;return response([{id:0,title:'识别论文来源',summary:'已检查样本。'}]);}});
  const sessions=[row('parent',0,500,{userExcerpt:'帮我核验论文出处。'}),row('child',200,1500,{assistantExcerpt:'参考文献可以追溯至期刊原文。'})];
  project(sessions,base+10000);assert.equal(count,0);
  project(sessions);await delay(5);
  assert.deepEqual(project(sessions,base+10000).sessions.map(s=>s.turnSummary?.title),['识别论文来源','识别论文来源']);
  assert.equal(count,1);
});
