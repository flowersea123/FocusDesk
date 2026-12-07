import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { buildStorylineModelRequest, createStorylineSemantics } from '../src/storyline-semantics.ts';

const start = Date.parse('2026-01-14T03:00:00Z');
function row(id,minute,context,options = {}) {
  return {id,at:new Date(start+minute*60_000).toISOString(),anchor:'event:'+id,source:'记录',
    title:'',context,...options};
}
const school = [
  row('portal',0,'校园软件服务页面显示余额不足。',{source:'浏览器'}),
  row('mail',5,'学校邮件列有给校园软件账户加余额的兑换入口。',{source:'邮件'}),
  row('check',6,'回复说明校园软件兑换尚未提交。',{source:'对话'}),
];
function reply(groups,finish_reason='stop') {
  return Response.json({choices:[{finish_reason,message:{content:JSON.stringify({groups})}}]});
}
const grouped = {title:'核对校园软件余额与兑换入口',members:[1,2,3]};
const expected = {title:grouped.title,evidenceIds:['portal','mail','check']};

test('returns immediately and keeps evidence stable through repeated polls and growing windows', async () => {
  const releases=[], requests=[];
  const project = createStorylineSemantics({fetcher:(url,options)=>{
    assert.equal(url.hostname,'127.0.0.1'); assert.equal(options.redirect,'error');
    requests.push(JSON.parse(JSON.parse(options.body).messages[1].content));
    return new Promise(resolve => releases.push(resolve));
  }});
  assert.deepEqual(project(school),[]);
  assert.deepEqual(project(school),[]);
  assert.equal(requests.length,1);
  releases.shift()(reply([grouped])); await flush();
  assert.deepEqual(project(school),[expected]);
  const more = [...school,row('music',9,'用节拍器练琴。')];
  assert.deepEqual(project(more),[expected]);
  assert.equal(requests.length,2);
  releases.shift()(reply([grouped])); await flush();
  assert.deepEqual(project(more),[expected]);
  const edited = [school[0],school[1],{...school[2],context:'整理明天的乐谱。'},more[3]];
  assert.deepEqual(project(edited),[]);
  releases.shift()(reply([{...grouped,members:[1,2]}])); await flush();
  assert.deepEqual(project(edited),[{...expected,evidenceIds:['portal','mail']}]);
});

test('a model cannot assign conflicting IDs, unrelated titles, completion, secrets or incompatible manual tasks',async () => {
  for (const groups of [
    [{...grouped,members:[1,2,2]}], [{...grouped,members:[1,92]}], [{...grouped,members:['1',2]}],
    [grouped,{...grouped,members:[2,3]}], [{...grouped,title:'兑换成功'}],
    [{...grouped,title:'已经完成校园软件注册'}], [{...grouped,title:'校园软件练习 30 分钟'}],
    [{...grouped,title:'核对仓库冷链运输温度'}], [{...grouped,title:'核对校园邮件 person@example.org'}],
  ]) {
    const project = createStorylineSemantics({fetcher:async()=>reply(groups)});
    project(school);await flush();assert.deepEqual(project(school),[],JSON.stringify(groups));
  }
  for (const rows of [
    [{...school[0],taskId:'a'},{...school[1],taskId:'b'},school[2]],
    [{...school[0],taskId:'a'},{...school[1],manual:true},school[2]],
  ]) {
    const project = createStorylineSemantics({fetcher:async()=>reply([grouped])});
    project(rows);await flush();assert.deepEqual(project(rows),[]);
  }
});

test('only loopback is contacted, truncated or offline answers back off and a later poll recovers',async () => {
  for (const endpoint of ['https://example.test','http://127.0.0.1@example.com','file:///private/model']) {
    const project = createStorylineSemantics({endpoint,fetcher:()=>assert.fail('non-local call')});
    assert.deepEqual(project(school),[]);await flush();
  }
  let calls=0,clock=0;
  const project = createStorylineSemantics({now:()=>clock,fetcher:async()=>{
    if (++calls === 1) throw Error('offline');
    return reply([grouped],calls===2?'length':'stop');
  }});
  for (let i=0;i<2;i++) {
    assert.deepEqual(project(school),[]);await flush();
    assert.deepEqual(project(school),[]); assert.equal(calls,i+1);clock+=91_000;
  }
  project(school);await flush();assert.deepEqual(project(school),[expected]);assert.equal(calls,3);
});

test('local windows reconnect through shared records, retain separate sessions hours apart, and omit singletons',async () => {
  const rows=Array.from({length:22},(_,i)=>row('item'+i,i,'处理校园软件余额，第 '+i+' 条依据。'));
  rows.push(row('later1',210,'预算检查：实验耗材采购。'),row('later2',212,'给本周实验耗材更新采购清单。'),row('solo',400,'翻阅不同材料。'));
  const calls=[];
  const project=createStorylineSemantics({fetcher:async(_,options)=>{
    const entries=JSON.parse(JSON.parse(options.body).messages[1].content);
    calls.push(entries.length);
    const title=entries[0].context.includes('实验')?'核对实验耗材采购':'核对校园软件余额';
    return reply([{title,members:entries.map(e=>e.id)}]);
  }});
  for(let i=0;i<7;i++){project(rows);await flush();}
  const result=project(rows);
  assert.deepEqual(result.map(group=>group.evidenceIds),[rows.slice(0,22).map(r=>r.id),['later1','later2']]);
  assert(calls.length>=3 && calls.every(count=>count<=12));
});

test('the model request uses redacted excerpts and per-window indices instead of local identifiers',async () => {
  const rows=[row('private:thread:alpha',0,'联系 sample@example.test 询问住宿费用，详情见 https://local.invalid/private?key=secret',{source:'邮箱',taskId:'personal-id'}),
    row('private:thread:beta',3,'住宿网站显示凭证，兑换码为 ABCD-1234-EFGH。',{title:'住宿付款',taskId:'personal-id'})];
  let payload;
  const project=createStorylineSemantics({fetcher:async(_,options)=>{
    payload=JSON.parse(options.body).messages[1].content;
    return reply([{title:'核对住宿费用',members:[1,2]}]);
  }});
  project(rows);await flush();
  assert(!/sample@|local\.invalid|private:thread|personal-id|ABCD-1234-EFGH/u.test(payload));
  assert.match(payload,/住宿/u);
  assert.deepEqual(project(rows),[{title:'核对住宿费用',evidenceIds:rows.map(row=>row.id)}]);
});

test('rechecks short secondary work once and keeps the primary result visible while that check runs',async () => {
  const rows=[...school,row('notice',7,'图书馆借阅到期邮件'),row('renew',8,'图书馆核实预约图书的续借条件'),row('other',9,'练习爵士鼓')];
  const calls=[];
  const project=createStorylineSemantics({fetcher:async(_,opts)=>{
    const samples=JSON.parse(JSON.parse(opts.body).messages[1].content);
    calls.push(samples.length);
    return reply(calls.length===1 ? [grouped] : [{title:'核对图书馆续借条件',members:[1,2]}]);
  }});
  project(rows);await flush();
  assert.deepEqual(project(rows),[expected]);
  await flush();
  const result=project(rows);
  assert.deepEqual(result,[expected,{title:'核对图书馆续借条件',evidenceIds:['notice','renew']}]);
  assert.deepEqual(calls,[6,3]);assert.deepEqual(project(rows),result);
});

test('an unsupported short question and an already grouped material cannot replace a grounded task intention',async () => {
  const rows=[
    row('vague',0,'提问 这个要怎么办 · 配置机房环境',{conversation:'long-chat'}),
    row('mail',2,'提问 帮我找软件兑换通知 · 答复 已找到学校邮件。',{conversation:'long-chat'}),
    row('check',3,'提问 学校兑换码提交了吗 · 答复 尚未提交兑换。',{conversation:'long-chat'}),
    row('p2',5,'论文读到第 2 页。',{anchor:'paper:x',taskId:'QA',title:'实测论文采集'}),
    row('p3',7,'论文读到第 3 页。',{anchor:'paper:x',taskId:'QA',title:'实测论文采集'}),
  ];
  const project=createStorylineSemantics({fetcher:async(_,opts)=>{
    const input=JSON.parse(JSON.parse(opts.body).messages[1].content);
    assert.equal(input[0].chat,input[1].chat);assert.notEqual(input[0].chat,'long-chat');
    return reply([{title:'核对学校软件兑换',members:[1,2,3]},{title:'查看论文内容',members:[4,5]}]);
  }});
  project(rows);await flush();
  assert.deepEqual(project(rows),[{title:'核对学校软件兑换',evidenceIds:['mail','check']}]);
});

test('mixed windows compare short adjacent exchanges first and still accept evidence from other apps',async () => {
  const mixed=[
    ...school.map(r=>({...r,conversation:'thread1',source:'对话'})),
    row('app',7,'校园软件网上兑换入口，页面显示待确认。'),
  ];
  const calls=[];
  const project=createStorylineSemantics({fetcher:async(_,opts)=>{
    const samples=JSON.parse(JSON.parse(opts.body).messages[1].content);
    calls.push(samples.length);
    return reply([{title:'核对校园软件余额与兑换入口',members:samples.map(s=>s.id)}]);
  }});
  project(mixed);await flush();assert.deepEqual(project(mixed),[expected]);
  await flush();
  assert.deepEqual(project(mixed),[{...expected,evidenceIds:mixed.map(r=>r.id)}]);
  assert.deepEqual(calls,[3,4]);
});

test('an overbroad mundane goal retains only the related sources, even if their chat headings match',async () => {
  const rows=[
    row('bike',0,'自行车店寄来刹车更换发票。'),row('library1',3,'借书证照片过期，要补照片。'),
    row('plant',5,'发财树发黄，换土盆栽。'),row('library2',8,'在学校服务预约更换借书证的时间。'),
  ].map(r=>({...r,title:'个人生活记录',conversation:'personal'}));
  const project=createStorylineSemantics({fetcher:async()=>reply([{title:'核对借书证的更换要求',members:[1,2,3,4]}])});
  project(rows);await flush();
  assert.deepEqual(project(rows),[{title:'核对借书证的更换要求',evidenceIds:['library1','library2']}]);
  const unrelated=rows.slice(0,3);
  const empty=createStorylineSemantics({fetcher:async()=>reply([{title:'核对借书证的更换要求',members:[1,2,3]}])});
  empty(unrelated);await flush();assert.deepEqual(empty(unrelated),[]);
});

test('a grounded two-source semantic paraphrase may share no literal object words',async () => {
  const rows=[row('soil',0,'温室兰花的根区传感器提示偏干。'),row('water',2,'给刚才那一盆补了一壶水。')];
  const project=createStorylineSemantics({fetcher:async()=>reply([{title:'检查兰花的补水需求',members:[1,2]}])});
  project(rows);await flush();assert.deepEqual(project(rows),[{title:'检查兰花的补水需求',evidenceIds:['soil','water']}]);
});

test('same-visit sections and a single multi-line visible fact can be named through the real local request path',async()=>{
  for(const count of [1,3]) {
    const records=Array.from({length:count},(_,i)=>row('screen'+i,i,'画面显示能量转换原理 · 比较能量输入和输出 · 图示能量损耗',
      {anchor:'visit:opaque-private-hint',basis:'visible-content',title:'能量转换原理'}));
    let request;
    const semantics=createStorylineSemantics({fetcher:async(_,options)=>{
      request=JSON.parse(options.body);
      return reply([{title:'查看能量转换原理',members:records.map((_,i)=>i+1)}]);
    }});
    assert.deepEqual(semantics(records),[]);await flush();
    assert.deepEqual(semantics(records),[{title:'查看能量转换原理',evidenceIds:records.map(r=>r.id)}]);
    assert.deepEqual(request,buildStorylineModelRequest(records,request.model));
    assert.equal(request.response_format.json_schema.name,'storyline_groups');
    assert.ok(JSON.parse(request.messages[1].content).every(r=>r.kind==='visible-content'));
    assert.doesNotMatch(request.messages[1].content,/opaque-private-hint|screen0/);
  }
});
