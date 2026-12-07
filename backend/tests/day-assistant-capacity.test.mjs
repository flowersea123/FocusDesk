import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {answerDay} from '../src/day-assistant-http.ts';
import {createApiDayModel} from '../src/day-model-api.ts';
import {unsupportedDayNumbers,repairUnsupportedDayNumbers} from '../src/day-answer-grounding.ts';
import {DayModelError,prepareDayModelRequest,validateDayModelAnswer} from '../src/day-assistant-model.ts';
import {buildDayContext} from '../src/day-context.ts';

const date='2099-01-01';
function synthetic(texts,clock='00:00:00') {
  return buildDayContext({date,today:date,timezone:'UTC',trackingSince:date+'T00:00:00Z',partial:false,totalSeconds:0,sessions:[],
    observations:texts.map((summary,i)=>({id:'fiction-'+i,appName:'虚构校验',source:'manual',at:new Date(Date.parse(date+'T'+clock+'Z')+i*60000).toISOString(),summary})),
    summary:'',suggestion:null,experiment:null,previousExperimentDate:null},[]);
}
function dossier(body) {return JSON.parse(body.messages.at(-1).content.split('DAY_DOSSIER_JSON:')[1].split('CONVERSATION_HISTORY_JSON:')[0].trim());}
function quote(row) {return row.text.split(/(?<=[。！？.!?\n])/u).map(x=>x.trim()).find(Boolean).slice(0,200);}
function envelope(paragraphs) {return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({paragraphs})}}]});}
const signal=()=>new AbortController().signal;

test('40KB HTTP gateway reads a 237KB day and an oversized row losslessly, including first/middle/last original IDs',async t=>{
  const texts=Array.from({length:110},(_,i)=>`虚构第${i}行：`+'这是合成资料，记录紫色样卡并核对包装数量。'.repeat(29)+(i===0?'首证据晨星':i===54?'中证据三十一盒':i===109?'末证据橙色':''));
  texts[33]+='\n虚构单行的延续段。'.repeat(1600);
  const day=synthetic(texts),read=new Map(),calls=[];
  const handler=async(_url,init)=>{
    if (init.method==='GET') return Response.json({});
    const bytes=Buffer.byteLength(init.body);calls.push(bytes);
    if (bytes>40_000) return Response.json({error:'body too large'},{status:413});
    const context=dossier(JSON.parse(init.body));
    if (context.notes) return envelope([{text:context.notes.map(n=>n.text).join('；'),sourceIds:context.notes.flatMap(n=>n.sources.map(s=>s.id))}]);
    const rows=context.pages.flatMap(p=>p.evidence);
    for (const row of rows) read.set(row.id,(read.get(row.id)??'')+row.text);
    const relevant=rows.filter(r=>/首证据|中证据|末证据/.test(r.text));
    return envelope(relevant.length?relevant.map(r=>({text:r.text.match(/(?:首证据|中证据|末证据)[^。]*$/)?.[0]??r.text,sourceIds:[r.id]})):[{text:'无相关细节',sourceIds:[]}]);
  };
  const gateway=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const response=await handler(req.url,{method:req.method,body:Buffer.concat(chunks).toString()});
    res.writeHead(response.status,{'content-type':'application/json'});res.end(await response.text());
  });
  await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
  t.after(()=>{gateway.closeAllConnections();return new Promise(resolve=>gateway.close(resolve));});
  const model=createApiDayModel({provider:'openai-compatible',baseUrl:`http://127.0.0.1:${gateway.address().port}/v1`,model:'fiction'});
  const answer=await answerDay(day,'虚构首中末三个细节是什么？',[],model,signal());
  assert.ok(Buffer.byteLength(JSON.stringify(day))>237_000);
  assert.ok(calls.length>10);assert.ok(calls.every(n=>n<=24_000));
  for (const row of day.pages.flatMap(p=>p.evidence)) assert.equal(read.get(row.id),row.text,`lost or repeated ${row.id}`);
  for (const fact of ['晨星','三十一盒','橙色']) assert.ok(answer.paragraphs.some(p=>p.text.includes(fact)));
  assert.equal(answer.sources.length,3);
});

test('only the failed section is subdivided after an explicit context limit',async()=>{
  const day=synthetic(Array.from({length:30},(_,i)=>`虚构行${i}：`+'合成内容。'.repeat(240)));
  const seen=new Map(),failedSizes=[];let reads=0,failed=false;
  const model=createApiDayModel({provider:'openai-compatible',baseUrl:'http://127.0.0.1:1/v1',model:'fiction'},async(_url,init)=>{
    if (init.method==='GET') return Response.json({});
    const context=dossier(JSON.parse(init.body));
    if (context.notes) return envelope([{text:'虚构汇总',sourceIds:context.notes.flatMap(n=>n.sources.map(s=>s.id)).slice(0,1)}]);
    reads++;
    if (reads===2) {failed=true;failedSizes.push(Buffer.byteLength(init.body));return Response.json({error:{type:'exceed_context_size_error',message:'PRIVATE_TRACE context size exceeds SYNTHETIC_SECRET'}},{status:400});}
    if (failed) assert.ok(Buffer.byteLength(init.body)<failedSizes[0]);
    const rows=context.pages.flatMap(p=>p.evidence);
    for(const row of rows) seen.set(row.id,(seen.get(row.id)??'')+row.text);
    return envelope([{text:quote(rows[0]),sourceIds:[rows[0].id]}]);
  });
  await answerDay(day,'虚构汇总',[],model,signal());
  assert.equal(failed,true);
  for(const row of day.pages.flatMap(p=>p.evidence)) assert.equal(seen.get(row.id),row.text);
});

test('oversized intermediate notes are reduced with the same full request limit',async()=>{
  const day=synthetic(Array.from({length:36},(_,i)=>`虚构行${i}：`+'合成资料。'.repeat(160)));
  const sizes=[],phases=[];
  const model=async input=>{
    const context=JSON.parse(input.context);sizes.push(Buffer.byteLength(input.context));phases.push(input.phase);
    if(context.notes) return {paragraphs:[{text:'合成汇总。',sourceIds:context.notes.flatMap(n=>n.sources.map(s=>s.id)).slice(0,1)}]};
    return {paragraphs:[{text:'较长合成笔记。'.repeat(180),sourceIds:[context.pages[0].evidence[0].id]}]};
  };
  await answerDay(day,'虚构问题',[],model,signal(),6000);
  assert.ok(phases.includes('combine'));assert.ok(sizes.every(n=>n<=6000));assert.equal(phases.at(-1),'answer');
});

test('401 and 429 are terminal for a long day; missing model/path is distinct from context overflow',async()=>{
  const day=synthetic(Array.from({length:20},()=> '虚构资料。'.repeat(200)));
  for(const status of [401,429,404]) {
    let attempts=0;
    const model=createApiDayModel({provider:'openai-compatible',baseUrl:'http://127.0.0.1:1/v1',model:'fiction',apiKey:'SYNTHETIC_SECRET'},async(_url,init)=>{
      if(init.method==='GET') return Response.json({});
      attempts++;return Response.json({error:'PRIVATE_TRACE SYNTHETIC_SECRET'},{status});
    });
    await assert.rejects(answerDay(day,'虚构问题',[],model,signal()),error=>error instanceof DayModelError && !error.contextLimit && !/PRIVATE_TRACE|SYNTHETIC_SECRET/.test(error.message) && (status!==404 || /模型或 API 路径/.test(error.message)));
    assert.equal(attempts,1);
  }
});

test('small dossier and legacy large member dossier retain a single call',async()=>{
  for(const day of [synthetic(['虚构七张样卡']),synthetic(Array.from({length:110},(_,i)=>`第${i+1}次虚构校验：`+'这是合成资料，记录一组紫色样卡的印刷颜色和图案尺寸，检查蓝色边框并核对包装数量。'.repeat(11)))]) {
    let calls=0;
    await answerDay(day,'虚构问题',[],async()=>{calls++;return {paragraphs:[{text:'虚构回答',sourceIds:[]}]};},signal());
    assert.equal(calls,1);
  }
});

test('local server context metadata adapts capacity and reserves structured short output without credentials',async()=>{
  const day=synthetic(Array.from({length:110},()=> '虚构资料。'.repeat(100)));
  for(const n_ctx of [8192,131072]) {
    const calls=[];let metadata=0;
    const model=createApiDayModel({provider:'openai-compatible',baseUrl:'http://127.0.0.1:1/v1',model:'fiction',apiKey:'SYNTHETIC_SECRET'},async(url,init)=>{
      if(init.method==='GET') {
        metadata++;assert.equal(url,'http://127.0.0.1:1/props');assert.equal(init.headers,undefined);
        return Response.json({model_alias:'fiction',default_generation_settings:{n_ctx}});
      }
      const body=JSON.parse(init.body);calls.push(body);
      assert.equal(body.response_format.type,'json_schema');
      assert.ok(body.max_tokens<=1536);
      const context=dossier(body);
      return envelope([{text:context.pages?.length ? quote(context.pages[0].evidence[0]) : '虚构总结',sourceIds:context.notes ? context.notes.flatMap(n=>n.sources.map(s=>s.id)).slice(0,1) : [context.pages[0].evidence[0].id]}]);
    });
    await answerDay(day,'虚构问题',[],model,signal());
    assert.equal(metadata,1);
    if(n_ctx===8192) {assert.ok(calls.length>2);assert.ok(calls.every(b=>Buffer.byteLength(JSON.stringify(b))<=18432));}
    else assert.equal(calls.length,1);
  }
});

test('cancellation between sections prevents the next model request',async()=>{
  const day=synthetic(Array.from({length:20},()=> '虚构资料。'.repeat(200)));
  const controller=new AbortController();let calls=0;
  const model=async()=>{calls++;controller.abort();return {paragraphs:[{text:'虚构笔记',sourceIds:[]}]};};
  model.requestBudget=6000;
  await assert.rejects(answerDay(day,'虚构问题',[],model,controller.signal),error=>error instanceof DayModelError&&error.status===499);
  assert.equal(calls,1);
});

test('generic large-capacity API completes a representative 237KB day within a bounded sequential call count',async()=>{
  const day=synthetic(Array.from({length:110},(_,i)=>`第${i+1}次虚构校验：`+'这是合成资料，记录一组紫色样卡的印刷颜色和图案尺寸，检查蓝色边框并核对包装数量。'.repeat(11)));
  let calls=0,active=0,peak=0;const phases=[];
  const model=createApiDayModel({provider:'openai-compatible',baseUrl:'https://synthetic.invalid/v1',model:'large-fiction'},async(_url,init)=>{
    calls++;active++;peak=Math.max(peak,active);
    const body=JSON.parse(init.body),context=dossier(body);phases.push(context.readScope);
    await Promise.resolve();active--;
    return envelope([{text:context.pages?.length ? quote(context.pages[0].evidence[0]) : '虚构资料的简短工作笔记。',sourceIds:context.notes ? context.notes.flatMap(n=>n.sources.map(s=>s.id)).slice(0,1) : [context.pages[0].evidence[0].id]}]);
  });
  await answerDay(day,'虚构汇总',[],model,signal());
  assert.ok(calls>=2&&calls<=20,`unexpected requests: ${calls}`);assert.equal(peak,1);
  assert.equal(phases.filter(p=>p==='all-sections-reviewed').length,1);
});

test('oversized non-text metadata cannot silently discard a row',async()=>{
  const day=synthetic(['虚构原始记录']);
  const row=day.pages.flatMap(p=>p.evidence).find(r=>r.kind!=='coverage');
  row.text='';row.source='虚构来源'.repeat(5000);
  let calls=0;
  const model=async()=>{calls++;return {paragraphs:[{text:'虚构回答',sourceIds:[]}]};};
  model.requestBudget=6000;
  await assert.rejects(answerDay(day,'虚构问题',[],model,signal()),error=>error instanceof DayModelError&&error.status===413);
  assert.equal(calls,0);
});

test('400 model-not-found diagnostics are distinct from capacity failures and sanitized',async()=>{
  let attempts=0;
  const model=createApiDayModel({provider:'openai-compatible',baseUrl:'https://synthetic.invalid/v1',model:'missing-fiction',apiKey:'SYNTHETIC_SECRET'},async()=>{
    attempts++;return Response.json({error:{message:'model missing-fiction does not exist; PRIVATE_TRACE SYNTHETIC_SECRET'}},{status:400});
  });
  await assert.rejects(answerDay(synthetic(['虚构内容']),'虚构问题',[],model,signal()),error=>error instanceof DayModelError&&error.status===502&&!error.contextLimit&&/模型或 API 路径/.test(error.message)&&!/PRIVATE_TRACE|SYNTHETIC_SECRET/.test(error.message));
  assert.equal(attempts,1);
});

test('extractive chapter notes reject invented absence claims and ground a quote in its exact original ID',()=>{
  const first='E1111111111111111',second='E2222222222222222';
  const prepared=prepareDayModelRequest({context:JSON.stringify({pages:[{evidence:[{id:first,text:'首条独特事实：样卡代号晨星。'},{id:second,text:'另一条真实存在的虚构记录。'},{id:'not-an-evidence-id',text:'不可引用条目。'}]}]}),question:'虚构代号是什么？',history:[],phase:'chapter'},{extractiveChapters:true});
  assert.ok(prepared.quotes.has('首条独特事实：样卡代号晨星。'));
  assert.equal(prepared.quotes.has('不可引用条目。'),false);
  assert.throws(()=>validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'所有记录均未提供样卡代号。',sourceIds:[first]}]}),prepared.ids,prepared.quotes),/原文摘录/);
  const grounded=validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'首条独特事实：样卡代号晨星。',sourceIds:[second]}]}),prepared.ids,prepared.quotes);
  assert.deepEqual(grounded.paragraphs[0].sourceIds,[first]);
  assert.throws(()=>validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'首条独特事实：样卡代号晨星。',sourceIds:['E3333333333333333']}]}),prepared.ids,prepared.quotes),/证据引用无效/);
});

test('Chinese punctuation, multiline English, and repeated quotes retain the selected source time',()=>{
  const a='E1111111111111111',b='E2222222222222222',c='E3333333333333333';
  const context=JSON.stringify({pages:[{evidence:[{id:a,text:'The deadline is 17:00.\n确认提交。',localTime:'09:00:00'},{id:b,text:'The deadline is 17:00.\n确认提交。',localTime:'10:00:00'},{id:c,text:'截稿时间后来改为18:30。\nOwner: Mira.',localTime:'14:00:00'}]}]});
  const prepared=prepareDayModelRequest({context,question:'后来何时截稿？',history:[],phase:'chapter'},{extractiveChapters:true});
  for(const text of ['The deadline is 17:00.','确认提交。','截稿时间后来改为18:30。','Owner: Mira.']) assert.ok(prepared.quotes.has(text));
  const response=validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'The deadline is 17:00.',sourceIds:[b]}]}),prepared.ids,prepared.quotes);
  assert.deepEqual(response.paragraphs[0].sourceIds,[b]);
  assert.deepEqual(validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'The deadline is 17:00.',sourceIds:[c]}]}),prepared.ids,prepared.quotes).paragraphs[0].sourceIds,[a,b]);
  const changed=validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'截稿时间后来改为18:30。',sourceIds:[a]}]}),prepared.ids,prepared.quotes);
  assert.deepEqual(changed.paragraphs[0].sourceIds,[c]);
  assert.equal(prepareDayModelRequest({context,question:'比较修改前后事实',history:[],phase:'chapter'}).quotes,undefined);
});

test('large local models retain open paraphrasing for intermediate notes',async()=>{
  const model=createApiDayModel({provider:'openai-compatible',baseUrl:'http://127.0.0.1:1/v1',model:'large-fiction'},async(_url,init)=>{
    if(init.method==='GET') return Response.json({model_alias:'large-fiction',default_generation_settings:{n_ctx:131072}});
    const body=JSON.parse(init.body);
    assert.equal(body.response_format.json_schema.schema.properties.paragraphs.items.properties.text.enum,undefined);
    return envelope([{text:'原记录之后改了时间，建议按新的安排执行。',sourceIds:['E1111111111111111']}]);
  });
  await model.prepareCapacity();
  const result=await model({context:JSON.stringify({pages:[{evidence:[{id:'E1111111111111111',text:'截止时间改为18:30。'}]}]}),question:'概括并给建议',history:[],phase:'chapter'});
  assert.match(result.paragraphs[0].text,/建议/);
});

test('small-model intermediate reduction selects original quotes without inventing counts or changed times',()=>{
  const id='E1111111111111111';
  const input={context:JSON.stringify({notes:[{text:'后续修改：提交截止时间改为18:30。',sources:[{id,localTime:'14:00:00'}]}],pages:[]}),question:'后来截止时间如何变化？',history:[],phase:'combine'};
  const request=prepareDayModelRequest(input,{extractiveChapters:true});
  assert.ok(request.quotes.has('后续修改：提交截止时间改为18:30。'));
  assert.throws(()=>validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'共有18条记录，截止时间为19:00。',sourceIds:[id]}]}),request.ids,request.quotes),/原文摘录/);
  assert.equal(prepareDayModelRequest(input).quotes,undefined);
});

test('small local numeric guard preserves supported totals and local times, rejecting note counts and wrong ordinals',()=>{
  const day=synthetic(['第110条：包装数量三十一盒，截止时间18:30。']);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(r=>[r.id,r]))),record=[...rows.values()].find(r=>r.kind!=='coverage'),coverage=rows.get(day.coverage.evidenceId);
  const p=(text,id=record.id)=>[{text,sourceIds:[id]}];
  assert.equal(unsupportedDayNumbers(p('包装数量为31盒。'),rows,day),false);
  assert.equal(unsupportedDayNumbers(p('第110条的截止时间是18:30。'),rows,day),false);
  assert.equal(unsupportedDayNumbers(p('第100条的截止时间是18:30。'),rows,day),true);
  assert.equal(unsupportedDayNumbers(p('共有十次校验。'),rows,day),true);
  assert.equal(unsupportedDayNumbers(p('共有1条带时间的来源记录。',coverage.id),rows,day),false);
  assert.equal(unsupportedDayNumbers(p('记录本地时间为'+record.localTime+'。'),rows,day),false);
  assert.equal(unsupportedDayNumbers([{text:'建议先休息5分钟，再列3项计划。',sourceIds:[]}],rows,day),false);
});

test('grounded fallback includes authoritative totals and source local timestamps without blocking legitimate questions',()=>{
  const id='E1111111111111111',coverage='E2222222222222222';
  const request=prepareDayModelRequest({context:JSON.stringify({dayCoverage:{id:coverage,text:'当天有110条带时间的来源记录。'},notes:[{text:'提交截止时间改为18:30。',sources:[{id,localTime:'14:00:00'}]}],pages:[]}),question:'共有多少条记录？何时记录截止时间修改？',history:[],phase:'grounded-answer'},{extractiveChapters:true});
  assert.ok(request.quotes.has('当天有110条带时间的来源记录。'));
  assert.ok(request.quotes.has('记录本地时间 14:00:00：提交截止时间改为18:30。'));
  assert.throws(()=>validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'共有18条记录。',sourceIds:[coverage]}]}),request.ids,request.quotes),/原文摘录/);
});

test('numeric checks avoid ordinary Chinese wording and allow explained arithmetic from cited operands',()=>{
  const day=synthetic(['比较中有15项完成、10项待复核。截止时间从17:00改为18:30。']);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(r=>[r.id,r]))),record=[...rows.values()].find(r=>r.kind!=='coverage');
  const p=text=>[{text,sourceIds:[record.id]}];
  for(const text of ['描述一致，应继续核对。','这件事一直在推进。','另一方面，可以进一步检查，和同事一起确认。']) assert.equal(unsupportedDayNumbers(p(text),rows,day),false,text);
  for(const text of ['合计15+10=25项。','差值15-10=5项。','差值10-15=-5项。']) assert.equal(unsupportedDayNumbers(p(text),rows,day),false,text);
  assert.equal(unsupportedDayNumbers(p('合计15+10=26项。'),rows,day),true);
  assert.equal(unsupportedDayNumbers(p('合计15+11=26项。'),rows,day),true);
});

test('unsupported small-model census triggers a grounded answer, while a supported requested total remains natural',async()=>{
  const day=synthetic(Array.from({length:30},(_,i)=>'第'+i+'条日常工作记录：'+'整理项目资料并核对引用。'.repeat(70)));
  const coverage=day.pages.flatMap(p=>p.evidence).find(r=>r.id===day.coverage.evidenceId);
  for(const count of [10,30]) {
    const phases=[];
    const model=async input=>{
      phases.push(input.phase);const context=JSON.parse(input.context);
      if(input.phase==='answer') return {paragraphs:[{text:`当天有${count}条带时间的来源记录。`,sourceIds:[coverage.id]}]};
      if(input.phase==='grounded-answer') return {paragraphs:[{text:'当天有30条带时间的来源记录。',sourceIds:[coverage.id]}]};
      if(context.notes) return {paragraphs:[{text:'整理项目资料并核对引用。',sourceIds:[context.notes[0].sources[0].id]}]};
      return {paragraphs:[{text:context.pages[0].evidence[0].text,sourceIds:[context.pages[0].evidence[0].id]}]};
    };
    model.requestBudget=8000;model.groundedFallback=true;
    const answer=await answerDay(day,'当天有多少条带时间的来源记录？',[],model,signal());
    assert.ok(answer.paragraphs[0].text.includes('30'));
    assert.equal(phases.includes('grounded-answer'),false);
  }
});

test('quantity units and observation clocks cannot borrow a matching number from an unrelated field',()=>{
  const day=synthetic(['包装31盒，截止18:30。']);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(r=>[r.id,r]))),record=[...rows.values()].find(r=>r.kind!=='coverage');record.localTime='14:00:00';
  const p=text=>[{text,sourceIds:[record.id]}];
  assert.equal(unsupportedDayNumbers(p('总计31条记录。'),rows,day),true);
  assert.equal(unsupportedDayNumbers(p('包装31盒，截止18:30。'),rows,day),false);
  assert.equal(unsupportedDayNumbers(p('本地记录时间为18:30。'),rows,day),true);
  assert.equal(unsupportedDayNumbers(p('本地记录时间为14:00。'),rows,day),false);
  assert.equal(unsupportedDayNumbers(p('截止时间为14:00。'),rows,day),true);
  const request=prepareDayModelRequest({context:JSON.stringify({pages:[{evidence:[record]}]}),question:'包装多少盒？',history:[],phase:'chapter'},{extractiveChapters:true});
  assert.throws(()=>validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'任意无依据数字999条。',sourceIds:[]}]}),request.ids,request.quotes),/缺少.*来源/);
  assert.deepEqual(validateDayModelAnswer(JSON.stringify({paragraphs:[{text:'建议休息5分钟。',sourceIds:[]}]}),[record.id]).paragraphs[0].sourceIds,[]);
});

test('planned action times cannot borrow sampling clocks; mixed paragraphs retain correct later changes and status',()=>{
  const day=synthetic(['最初计划：17:00提交阅读笔记。','后续修改：提交截止时间改为18:30。','最后进展：阅读笔记已提交，正在等待导师反馈。']);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(r=>[r.id,r]))),events=[...rows.values()].filter(r=>r.kind!=='coverage');events[0].localTime='09:00:00';
  const sourceIds=events.map(r=>r.id);
  const bad=[{text:'最初计划在当地时间09:00提交阅读笔记，后续修改将截止时间调整为18:30。阅读笔记已提交，正在等待导师反馈。',sourceIds}];
  assert.equal(unsupportedDayNumbers(bad,rows,day),true);
  const fixed=repairUnsupportedDayNumbers(bad,rows,day,'原先计划几点提交、后来改到几点、最后提交了吗？');
  const text=fixed.map(p=>p.text).join('');
  assert.ok(text.includes('17:00'));assert.ok(text.includes('18:30'));assert.ok(text.includes('已提交'));assert.ok(!text.includes('09:00'));
  assert.equal(unsupportedDayNumbers([{text:'从17:00改到18:30，延后90分钟，即1.5小时。',sourceIds:[events[0].id,events[1].id]}],rows,day),false);
  assert.equal(unsupportedDayNumbers([{text:'从17:00改到18:30，延后2小时。',sourceIds:[events[0].id,events[1].id]}],rows,day),true);
});

test('inverted action clocks stay distinct from anchored observation clocks and do not add unrelated replacement quotes',()=>{
  const day=synthetic(['最初计划：17:00提交阅读笔记。','后续修改：提交截止时间改为18:30。','最后进展：阅读笔记已提交，正在等待导师反馈。']);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(r=>[r.id,r]))),events=[...rows.values()].filter(r=>r.kind!=='coverage');events[0].localTime='09:00:00';events[1].localTime='09:15:00';events[2].localTime='09:31:00';
  const changed={text:'随后在09:15，提交截止时间被修改为18:30，这一变更也被记录在确认的笔记中。',sourceIds:[events[1].id]};
  assert.equal(unsupportedDayNumbers([changed],rows,day),true);
  assert.equal(unsupportedDayNumbers([{text:'09:15的记录显示，提交截止时间被修改为18:30。',sourceIds:[events[1].id]}],rows,day),false);
  assert.equal(unsupportedDayNumbers([{text:'最终在09:31的记录显示，阅读笔记已提交。',sourceIds:[events[2].id]}],rows,day),false);
  const fixed=repairUnsupportedDayNumbers([changed],rows,day,'后来改到了几点？');
  assert.ok(fixed[0].text.includes('09:15:00的记录显示'));assert.ok(fixed[0].text.includes('18:30'));assert.ok(!fixed[0].text.includes('随后在09:15'));
  assert.equal(unsupportedDayNumbers(fixed,rows,day),false);
  const duplicates=repairUnsupportedDayNumbers([{text:events[0].text,sourceIds:[events[0].id]},{text:'最初计划09:00提交阅读笔记。',sourceIds:[events[0].id]}],rows,day,'最初计划几点提交？');
  assert.equal(duplicates.length,1);
});

test('a repaired source quote already covered by a later valid paragraph is not repeated, while different values remain',()=>{
  const day=synthetic(['末条独特事实：最终边框改为橙色。','最初计划：17:00提交。后续计划：18:30提交。']);
  const rows=new Map(day.pages.flatMap(p=>p.evidence.map(r=>[r.id,r]))),records=[...rows.values()].filter(r=>r.kind!=='coverage');records[1].localTime='09:00:00';
  const fixed=repairUnsupportedDayNumbers([{text:'第100次最终边框颜色为橙色。',sourceIds:[records[0].id]},{text:'末条最终边框颜色为橙色。',sourceIds:[records[0].id]}],rows,day,'最终边框颜色？');
  assert.equal(fixed.length,1);assert.equal(fixed[0].text,'末条最终边框颜色为橙色。');
  const times=repairUnsupportedDayNumbers([{text:'最初计划09:00提交。',sourceIds:[records[1].id]},{text:'后续计划18:30提交。',sourceIds:[records[1].id]}],rows,day,'最初计划几点，后来改到几点？');
  assert.ok(times.some(p=>p.text.includes('17:00')));assert.ok(times.some(p=>p.text.includes('18:30')));
});

test('only exact repeated small-model notes fold to real first/last representatives; explicit time questions retain every source',async()=>{
  const day=synthetic(Array.from({length:24},()=> '相同来源的重复原句。'.repeat(65)));
  const originals=day.pages.flatMap(p=>p.evidence).filter(r=>r.kind!=='coverage');
  for(const question of ['概括资料','每次出现的时刻是什么？']) {
    let captured;
    const model=async input=>{const context=JSON.parse(input.context);if(context.notes){captured=context.notes;return {paragraphs:[{text:'资料已概括。',sourceIds:context.notes[0].sources.map(s=>s.id)}]};}return {paragraphs:context.pages.flatMap(p=>p.evidence).filter(r=>r.kind!=='coverage').map(r=>({text:r.text,sourceIds:[r.id]}))};};
    model.requestBudget=7000;model.groundedFallback=true;
    await answerDay(day,question,[],model,signal());
    assert.equal(captured.length,1);
    const ids=captured[0].sources.map(source=>source.id);
    assert.equal(ids.length,question==='概括资料'?2:24);
    assert.equal(ids[0],originals[0].id);assert.equal(ids.at(-1),originals.at(-1).id);
  }
});

test('literal numeric/Chinese clock questions keep an identical quote at its middle observation',async()=>{
  for(const [question,start]of [['我今天9点做了什么？','08:50:00'],['我今天九点做了什么？','08:50:00'],['14:30做了什么？','14:20:00']]) {
    const day=synthetic(Array.from({length:24},()=> '相同的日常观察原句。'.repeat(65)),start);
    const originals=day.pages.flatMap(p=>p.evidence).filter(r=>r.kind!=='coverage');let ids;
    const model=async input=>{const context=JSON.parse(input.context);if(context.notes){ids=[...new Set(context.notes.flatMap(note=>note.sources.map(s=>s.id)))];return {paragraphs:[{text:'对应记录仍可核对。',sourceIds:ids}]};}return {paragraphs:context.pages.flatMap(p=>p.evidence).filter(r=>r.kind!=='coverage').map(r=>({text:r.text,sourceIds:[r.id]}))};};
    model.requestBudget=7000;model.groundedFallback=true;
    await answerDay(day,question,[],model,signal());
    assert.equal(ids.length,24);assert.ok(ids.includes(originals[10].id));
    assert.equal(originals[10].localTime,question.startsWith('14')?'14:30:00':'09:00:00');
  }
});
