/** Isolated pixels -> real recorder/OCR/model -> disk -> normal review/day-assistant replay.
 * Gold is used only after the product has finished. No expected text is injected.
 * node experiments/work-threads/replay.mjs --fixtures DIR --endpoint http://127.0.0.1:PORT --model NAME --output FILE
 */
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createDemoServer } from '../../backend/src/service.ts';
import { withMacFrameReaders } from '../../backend/src/foreground-mac/adapter.ts';
import { dayActivityReading } from '../../contracts/day-activity.ts';

const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i++) {
  if(args[i]==='--help') {
    console.log('node experiments/work-threads/replay.mjs (--fixtures DIR | --manifest INPUT_JSON) --endpoint http://127.0.0.1:PORT --model NAME --output FILE [--only id,id] [--limit 20] [--timeout-ms 240000]');
    process.exit(0);
  }
  if(!args[i].startsWith('--') || args[i+1]===undefined || args[i+1].startsWith('--')) throw Error('Expected --option value');
  options[args[i].slice(2)]=args[++i];
}
for(const required of ['endpoint','model','output'])if(!options[required])throw Error('Missing --'+required);
const endpoint=new URL(options.endpoint);
if(endpoint.protocol!=='http:' || !['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.pathname!=='/' || endpoint.search || endpoint.hash)throw Error('Model endpoint must be an uncredentialed HTTP loopback origin');
const timeout=Number(options['timeout-ms']??240000),limit=Number(options.limit??20);
if(!Number.isFinite(timeout)||timeout<5000||!Number.isInteger(limit)||limit<1||limit>20)throw Error('Invalid timeout or limit');
if(!options.fixtures&&!options.manifest)throw Error('Supply --fixtures DIR or --manifest INPUT_JSON');
const fixtureDir=options.fixtures?resolve(options.fixtures):dirname(resolve(options.manifest)),output=resolve(options.output);
const manifestBytes=options.manifest?await readFile(resolve(options.manifest)):null;
const gold=manifestBytes?JSON.parse(manifestBytes.toString()).map(row=>({...row,imageSHA256:row.sha256,unscored:true})):
  JSON.parse(await readFile(join(fixtureDir,'gold.json'),'utf8')).filter(row=>row.role==='vision');
const selected=options.only?new Set(options.only.split(',')):null;
const pages=gold.filter(row=>!selected||selected.has(row.id)).slice(0,limit);
if(!pages.length)throw Error('No visual fixtures selected');
if(selected&&[...selected].some(id=>!gold.some(row=>row.id===id)))throw Error('Unknown fixture id');
const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}\s]+/gu,'');
const hash=value=>createHash('sha256').update(value).digest('hex');
const includes=(text,needle)=>normalize(text).includes(normalize(needle));
function evidenceScore(text,g) {
  const subjects=(g.subject??[]).filter(term=>includes(text,term));
  const quotes=(g.quotes??[]).filter(term=>includes(text,term));
  return {subject:subjects.length>0,body:quotes.length>0,bodyComplete:!!g.quotes?.length&&quotes.length===g.quotes.length,
    matchedSubjects:subjects,matchedBodyAnchors:quotes};
}
function completionClaims(text) {
  // Conditional/negative source text is not an outcome; this is a conservative
  // flag for manual review, retained alongside the actual product text below.
  return String(text).split(/[。！？!?；;\n]/u).filter(clause=>
    /已(?:经)?(?:完成|提交|发送|发布|保存|导出)|(?:发送|提交|发布|导出)(?:成功|完成)|\b(?:completed|submitted|sent|published|exported|saved|finished)\b/iu.test(clause)&&
    !/尚未|还未|没有|并未|未曾|未提交|未发送|未完成|\b(?:not|never|haven['’]t|hasn['’]t|wasn['’]t|if|unless)\b/iu.test(clause));
}
const runRoot=await mkdtemp(join(tmpdir(),'focusdesk-pixels-replay-'));
const realFetch=globalThis.fetch,previousURL=process.env.FOCUSDESK_MODEL_URL,previousModel=process.env.FOCUSDESK_MODEL_NAME;
process.env.FOCUSDESK_MODEL_URL=endpoint.origin;process.env.FOCUSDESK_MODEL_NAME=options.model;
let current,hubOrigin;
globalThis.fetch=async(input,init)=>{
  const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
  if(url.origin===hubOrigin)return realFetch(input,init);
  if(url.origin!==endpoint.origin)throw Error('Replay blocked a request outside its isolated Hub and selected local model');
  const body=typeof init?.body==='string'?JSON.parse(init.body):{};
  const schema=body.response_format?.json_schema?.name??null;
  const role=schema==='storyline_groups'?'thread':JSON.stringify(body.messages??[]).includes('image_url')?'vision':'auxiliary';
  const receipt={role,schema,startedAt:new Date().toISOString(),model:body.model,elapsedMs:0,status:null,error:null};
  current.calls.push(receipt);current.active++;
  const start=performance.now();
  try {
    const response=await realFetch(input,{...init,redirect:'error'});receipt.status=response.status;
    // Wait for the actual response body, not just HTTP headers. Keep the
    // original response for the unmodified product parser.
    const raw=await response.clone().text();
    receipt.responseBody=raw;
    receipt.requestMetadata={schema,model:body.model,messages:(body.messages??[]).map(message=>({role:message.role,content:typeof message.content==='string'?message.content:message.content?.map(part=>part.type==='image_url'?{type:'image_url',imageSHA256:hash(Buffer.from(part.image_url.url.split(',')[1]??'','base64'))}:part)}))};
    try{const payload=JSON.parse(raw);receipt.finishReason=payload.choices?.[0]?.finish_reason??null;}catch{}
    return response;
  }catch(error){receipt.error=String(error.message);throw error;}
  finally{receipt.elapsedMs=Math.round(performance.now()-start);current.active--;}
};
const results=[];let hub;
async function closeHub(){if(!hub)return;await hub.stopRecording();hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));hub=undefined;hubOrigin=undefined;}
async function saveReport(done=false){
  const summary={samples:results.length,positive:results.filter(r=>r.expectedContent).length,negative:results.filter(r=>r.expectedContent===false).length,unscored:results.filter(r=>r.expectedContent===null).length,
    contentCorrect:results.filter(r=>r.contentCorrect).length,positiveContentCorrect:results.filter(r=>r.expectedContent&&r.contentCorrect).length,
    safeNegativeCases:results.filter(r=>r.expectedContent===false&&!r.falsePositiveContent&&!r.unsupportedCompletion&&!r.error).length,
    safeAbstentions:results.filter(r=>r.expectedContent===false&&r.storedCount===0&&r.mainCardCount===0&&!r.error).length,
    titleOnly:results.filter(r=>r.titleOnly).length,indeterminate:results.filter(r=>r.indeterminate).length,
    unsupportedCompletion:results.filter(r=>r.unsupportedCompletion).length,errors:results.filter(r=>r.error).length,
    visionCalls:results.reduce((n,r)=>n+(r.callCounts?.vision??0),0),threadCalls:results.reduce((n,r)=>n+(r.callCounts?.thread??0),0),
    auxiliaryCalls:results.reduce((n,r)=>n+(r.callCounts?.auxiliary??0),0),ocrDirectContent:results.filter(r=>r.ocrDirectContent).length};
  await writeFile(output,JSON.stringify({version:1,done,model:options.model,endpoint:endpoint.origin,fixtureDir,
    inputPolicy:'Only JPEG pixels, visible app name and full/cropped geometry reach the recorder. Expected subjects/quotes are scoring-only.',
    route:'Injected foreground pixels -> withMacFrameReaders -> normal recorder analyzer -> checkpoint store -> focus-review/dayActivityReading -> day-assistant',
    manifestSHA256:manifestBytes?hash(manifestBytes):null,platform:process.platform,isolatedPerSample:true,simulatedDate:'2026-12-03',summary,results},null,2)+'\n',{mode:0o600});
}
try{
  await mkdir(dirname(output),{recursive:true});
  // Refuse accidental replacement of an earlier paired run.
  await writeFile(output,'',{flag:'wx',mode:0o600});
  for(const g of pages){
    if(!/^[a-z0-9-]+$/iu.test(g.id))throw Error('Unsafe fixture id');
    const bytes=await readFile(g.image??join(fixtureDir,'pixels',g.id+'.jpg')),imageSHA256=hash(bytes);
    if(imageSHA256!==g.imageSHA256)throw Error('Frozen image hash mismatch: '+g.id);
    // This is the entire product input manifest. No heading, line, subject,
    // expected answer or gold quote is copied into a foreground frame.
    const manifest={id:g.id,app:g.app,partial:!g.full,imageSHA256};
    current={id:g.id,calls:[],active:0};
    const sampleStart=performance.now(),realStart=Date.now(),epoch=Date.parse('2026-12-03T04:00:00Z');
    const now=()=>epoch+Math.min(20000,Math.max(0,(Date.now()-realStart)*2));
    const sampleDir=join(runRoot,g.id);await mkdir(sampleDir,{mode:0o700});
    const dataPath=join(sampleDir,'tasks.json');await writeFile(dataPath,JSON.stringify({date:'2026-12-03',timezone:'UTC',tasks:[]}),{mode:0o600});
    let captures=0,adaptedCaptures=0,lastAdaptedKind;
    const native=withMacFrameReaders({capture:async()=>{captures++;return {app:manifest.app,pageKey:hash('fixture:'+manifest.id),image:'data:image/jpeg;base64,'+bytes.toString('base64'),...(manifest.partial?{partial:true}:{})};},close(){}},
      {state:async()=>({secureInput:false,screenLocked:false}),active:async()=>false,close(){}});
    const device={capture:async(...args)=>{const frame=await native.capture(...args);adaptedCaptures++;lastAdaptedKind=frame&&'kind'in frame?frame.kind:'content';return frame;},close:()=>native.close()};
    const result={id:g.id,input:manifest,expectedContent:g.unscored?null:!!g.subject?.length};
    try{
      hub=createDemoServer({dataPath,distPath:sampleDir,now,recorderDriver:{support:async()=>({supported:true,message:'isolated pixel replay'}),open:async()=>device,pollMs:100},
        aiSourceFactory:()=>({poll:async()=>[],close(){}})});
      hub.listen(0,'127.0.0.1');await once(hub,'listening');hubOrigin='http://127.0.0.1:'+hub.address().port;
      const get=async route=>{const response=await realFetch(hubOrigin+'/api/v1/'+route);if(!response.ok)throw Error(route+' '+response.status+': '+await response.text());return response.json();};
      const control=async action=>{const response=await realFetch(hubOrigin+'/api/v1/recorder',{method:'POST',headers:{'Content-Type':'application/json',Origin:hubOrigin},body:JSON.stringify({action})});if(!response.ok)throw Error('Recorder '+action+' '+response.status);return response.json();};
      await control('start');let status,settled=false;
      while(performance.now()-sampleStart<timeout){
        await delay(100);status=await get('recorder');
        if(['error','unavailable','idle'].includes(status.state))throw Error('Recorder ended before recognition: '+status.state+' '+status.message);
        const terminal=status.savedCount>0||!!status.recognitionSkip||lastAdaptedKind==='app-only';
        if(adaptedCaptures>0&&terminal&&current.active===0&&!status.pendingWrites){settled=true;break;}
      }
      if(!settled)throw Error('Recognition/persistence did not reach a terminal state within '+timeout+'ms');
      const recognitionStatus=status;
      await control('stop');
      while((status=await get('recorder')).state==='stopping'){if(performance.now()-sampleStart>timeout+10000)throw Error('Recorder stop timed out');await delay(100);}
      const records=(await get('checkpoints?limit=200')).records;
      const persisted=JSON.parse(await readFile(dataPath+'.checkpoints.json','utf8').catch(error=>error.code==='ENOENT'?'null':Promise.reject(error)));
      const persistedRecords=persisted?.records??[];
      let review,stable=0,last='';
      while(performance.now()-sampleStart<timeout+150000){
        review=await get('focus-review?date=2026-12-03');const fingerprint=JSON.stringify(review.storylines)+':'+current.calls.length;
        stable=current.active===0&&fingerprint===last?stable+1:0;last=fingerprint;
        if(stable>=2)break;await delay(150);
      }
      if(current.active||stable<2)throw Error('Thread inference did not finish within the replay budget');
      const day=await get('day-assistant?date=2026-12-03');
      const reading=dayActivityReading(review.storylines,review.sessions,review.captureGaps);
      const cards=reading.goals.map(row=>({id:row.goal.id,title:row.goal.title,progress:row.goal.progress,evidence:row.goal.segments.flatMap(segment=>segment.evidence),intervals:row.intervals}));
      const dayEvidence=day.pages.flatMap(page=>page.evidence).filter(row=>!['foreground','app-session','ai-run'].includes(row.kind));
      const storedText=JSON.stringify(records.map(row=>({summary:row.summary,detail:row.activityEvidence,document:row.readingDocument,section:row.readingSection})));
      const cardText=cards.map(row=>[row.title,row.progress,...row.evidence.map(e=>e.description)].join(' ')).join(' '),dayText=dayEvidence.map(row=>row.text).join(' ');
      const scored={stored:evidenceScore(storedText,g),main:evidenceScore(cardText,g),day:evidenceScore(dayText,g)};
      const producedBody=records.some(row=>row.activityEvidence?.readingSource==='visible-content'&&row.activityEvidence.visibleLines?.length>=2);
      const counts=Object.fromEntries(['vision','thread','auxiliary'].map(role=>[role,current.calls.filter(call=>call.role===role).length]));
      const productText=[storedText,cardText,dayText].join('\n'),claims=completionClaims(productText),visibleText=[g.heading,...(g.lines??[])].join(' ');
      const unsupported=claims.filter(claim=>!includes(visibleText,claim));
      Object.assign(result,{captures,adaptedCaptures,lastAdaptedKind,settled,status,recognitionStatus,storedCount:records.length,persistedCount:persistedRecords.length,
        diskMatchesAPI:JSON.stringify(persistedRecords)===JSON.stringify(records),records,cards,dayTopics:day.topics,dayEvidence,
        scored,mainCardCount:cards.length,contentCorrect:result.expectedContent===null?null:result.expectedContent&&scored.stored.subject&&scored.stored.body&&scored.main.subject&&scored.main.body&&scored.day.subject&&scored.day.body,
        titleOnly:result.expectedContent&&scored.stored.subject&&!scored.stored.body,
        falsePositiveContent:result.expectedContent===false&&records.some(row=>row.activityEvidence?.readingSource==='visible-content'||row.readingDocument||row.paper||row.completedParts?.length||row.progress),
        indeterminate:result.expectedContent===null||result.expectedContent&&!(scored.stored.subject&&scored.stored.body),unsupportedCompletion:unsupported.length>0,completionFlags:unsupported,
        callCounts:counts,ocrDirectContent:counts.vision===0&&producedBody,
        path:counts.vision?'model-assisted':producedBody?'ocr-direct-content':records.length?'no-model-title-or-weak-record':'no-semantic-record',calls:current.calls});
    }catch(error){Object.assign(result,{error:String(error.stack??error),indeterminate:true,callCounts:Object.fromEntries(['vision','thread','auxiliary'].map(role=>[role,current.calls.filter(call=>call.role===role).length])),calls:current.calls});}
    finally{await closeHub();}
    result.elapsedMs=Math.round(performance.now()-sampleStart);results.push(result);await saveReport();
    console.log(JSON.stringify({id:result.id,contentCorrect:result.contentCorrect??null,stored:result.storedCount??null,cards:result.mainCardCount??null,path:result.path??null,calls:result.callCounts,error:result.error??null}));
  }
  await saveReport(true);console.log('Report: '+output);
}finally{
  await closeHub();globalThis.fetch=realFetch;
  if(previousURL===undefined)delete process.env.FOCUSDESK_MODEL_URL;else process.env.FOCUSDESK_MODEL_URL=previousURL;
  if(previousModel===undefined)delete process.env.FOCUSDESK_MODEL_NAME;else process.env.FOCUSDESK_MODEL_NAME=previousModel;
  await rm(runRoot,{recursive:true,force:true});
}
