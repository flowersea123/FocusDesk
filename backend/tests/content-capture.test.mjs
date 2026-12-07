import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {withMacFrameReaders} from '../src/foreground-mac/adapter.ts';
import {createForegroundRecorder} from '../src/foreground-recorder.ts';
import {createScreenObservationService} from '../src/screen-observation.ts';
import {createCheckpointStore} from '../src/checkpoint-store.ts';
import {createDemoServer} from '../src/service.ts';
import {recognizeWindowText} from '../src/foreground-mac/document-reader.ts';
import {WriteRequestError} from '../src/write-policy.ts';

// Render only invented text into JPEG bytes. This opens no window and requests
// no desktop, filesystem-document, browser, Accessibility or capture permission.
const renderer=String.raw`
import AppKit
import Foundation
import ImageIO
let specs = try JSONSerialization.jsonObject(with:FileHandle.standardInput.readDataToEndOfFile()) as! [String:[[String:Any]]]
var result:[String:String] = [:]
for (name,rows) in specs {
  let image=NSImage(size:NSSize(width:1200,height:820))
  image.lockFocusFlipped(true)
  NSColor.white.setFill();NSRect(x:0,y:0,width:1200,height:820).fill()
  for row in rows {
    let text=row["text"] as! String
    let font=NSFont.systemFont(ofSize:CGFloat(row["size"] as? Int ?? 20))
    (text as NSString).draw(at:NSPoint(x:row["x"] as! Int,y:row["y"] as! Int),withAttributes:[.font:font,.foregroundColor:NSColor.black])
  }
  image.unlockFocus()
  let source=CGImageSourceCreateWithData(image.tiffRepresentation! as CFData,nil)!
  let pixels=CGImageSourceCreateThumbnailAtIndex(source,0,[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceThumbnailMaxPixelSize:1200,kCGImageSourceCreateThumbnailWithTransform:true] as CFDictionary)!
  let bitmap=NSBitmapImageRep(cgImage:pixels)
  let jpeg=bitmap.representation(using:.jpeg,properties:[.compressionFactor:0.95])!
  result[name]="data:image/jpeg;base64,"+jpeg.base64EncodedString()
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:result))
`;
const row=(text,x,y,size=20)=>({text,x,y,size});
const title='Coastal Sensor Maintenance';
const first='The survey team inspected every coastal sensor before the storm.';
const second='A second observer recorded the measurements in a separate notebook.';
const body=[row('2. Inspecting the instruments',220,260,28),row(first,220,320),row(second,220,352)];
const browser=[row('coastal.example/maintenance',120,58),row(title,220,180,36),...body];
const document=[row(title+'.docx',400,48),row('Page 3 of 12',180,778),...body];
function render(specs) {
  return new Promise((resolve,reject)=>{
    const child=execFile('/usr/bin/swift',['-e',renderer],{timeout:60000,maxBuffer:8_000_000},(error,stdout)=>{
      if(error)reject(error);else {try{resolve(JSON.parse(stdout));}catch(error){reject(error);}}
    });
    child.stdin.end(JSON.stringify(specs));
  });
}
async function until(check) {
  const deadline=Date.now()+12000;
  while(!await check()){if(Date.now()>deadline)throw Error('content capture timed out');await delay(15);}
}

test('invented browser and Word pixels survive actual OCR, model failure, storage, activity and citable daily evidence',
  {skip:process.platform!=='darwin',timeout:90000},async t=>{
  const images=await render({browser,document,titleOnly:[row(title,220,180,36)],menu:[...browser,
    row('Open Recent',30,130),row('Save As',30,160),row('Close Window',30,190)],
    list:[row('Name Date Modified Size',160,120),row(title+'.docx',160,170)],
    protected:[...browser,row('API key: synthetic-secret-never-collect',220,400)],
    split:[...document,row('Other Sensor Notes.docx',850,48,20),row('The other reader copied the observations.',850,320,16),row('Another document contains separate prose.',850,352,16)]});
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-content-pixels-')),file=join(dir,'tasks.json');
  const date=new Date().toISOString().slice(0,10);
  let sample,clock=Date.parse(date+'T09:00:00Z'),modelCalls=0,mode='normal';
  await writeFile(file,JSON.stringify({date,timezone:'UTC',tasks:[]}));
  const store=createCheckpointStore(file),saved=[];
  const hub=createDemoServer({dataPath:file,distPath:dir,now:()=>clock,dayAssistantModel:async({context})=>{
    const doc=JSON.parse(context),source=doc.pages.flatMap(p=>p.evidence).find(r=>r.kind==='screen-observation');
    return {paragraphs:[{text:'画面显示正在查看海岸传感器维护材料，尚无完成证据。',sourceIds:[source.id]}]};
  }});
  hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  const screen=createScreenObservationService({getTasks:async()=>[],fetcher:async()=>{
    modelCalls++;
    if(mode==='offline')throw Error('synthetic offline');
    const ordinary={summary:'窗口仅显示材料题名。',nextStep:'',taskLabel:title,evidence:'',completedParts:[],
      surfaceKind:'other',readingPage:'other',workLine:'',bodyQuote:'',subject:'',sectionHeading:'',pageCounter:'',answers:[],codeDeclarations:[]};
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:mode==='invalid'?'{broken':JSON.stringify(ordinary)}}]}),{status:200});
  }});
  const capture=withMacFrameReaders({capture:async()=>sample,close:async()=>{}},
    {state:async()=>({secureInput:false,screenLocked:false}),active:async()=>false,close(){}});
  const recorder=createForegroundRecorder({platform:'darwin',support:async()=>({supported:true,message:''}),pollMs:5,
    now:()=>clock,open:async()=>capture,analyze:screen.foreground,
    save:async(record,signal)=>{await store.add(record,signal);saved.push(record);}});
  t.after(()=>recorder.close());
  sample={app:'Safari',pageKey:'browser-normal',pageTitle:title+' - Coastal Journal',image:images.browser};
  recorder.start();
  for(const currentMode of ['normal','offline','invalid']) {
    mode=currentMode;
    for(const [kind,app,pageTitle] of [['browser','Safari',title+' - Coastal Journal'],['document','Microsoft Word',title+'.docx']]) {
      clock+=60000;
      const pageKey=kind+'-'+mode;
      sample={app:kind==='browser' && mode==='offline'?'Google Chrome':app,pageKey,pageTitle,image:images[kind]};
      await until(()=>saved.some(r=>r.capturedAt===new Date(clock).toISOString()));
      const seen=saved.at(-1);
      if(seen.detailSource)t.diagnostic(JSON.stringify({kind,mode,text:await recognizeWindowText(images[kind])}));
      assert.equal(seen.detailSource,undefined,kind+'/'+mode);
      assert.equal(seen.activityEvidence?.kind,'reading');
      assert.match(seen.summary,/survey\s*team inspected every coastal sensor/);
      assert.deepEqual(seen.completedParts,[]);assert.equal(seen.progress,null);
      if(kind==='document')assert.deepEqual(seen.activityEvidence.position,{page:3,total:12});
    }
  }
  assert.equal(modelCalls,0,'verified body content never needs a vision model to become an observation');
  const origin='http://127.0.0.1:'+hub.address().port;
  const review=await (await fetch(origin+'/api/v1/focus-review?date='+date)).json();
  const reading=review.observations.filter(r=>r.activityEvidence?.kind==='reading');
  assert.equal(reading.length,6);
  const stories=review.storylines.goals.filter(g=>!g.evidenceKind);
  assert.ok(stories.length>=1);
  assert.match(JSON.stringify(stories),/survey\s*team inspected every coastal sensor/);
  assert.doesNotMatch(JSON.stringify(stories),/已完成|读完|修改了/);
  const context=await (await fetch(origin+'/api/v1/day-assistant?date='+date)).json();
  const evidence=context.pages.flatMap(p=>p.evidence);
  for(const seen of reading) {
    const quote=evidence.find(r=>r.kind==='screen-observation' && r.at===seen.at);
    assert.ok(quote?.id);assert.match(quote.text,/survey\s*team inspected every coastal sensor/);
    assert.ok(quote.topicId);
  }
  const response=await fetch(origin+'/api/v1/day-assistant',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},
    body:JSON.stringify({date,question:'今天显示了什么维护材料？',history:[]})});
  assert.equal(response.status,200);
  const answer=await response.json();
  assert.equal(answer.paragraphs.length,1);
  assert.ok(answer.paragraphs[0].sourceIds.every(id=>answer.sources.some(source=>source.id===id)));
  assert.match(answer.sources[0].text,/survey\s*team inspected every coastal sensor/);
  // Absent prose remains a visibly explained title fallback, including bad model output.
  for(const kind of ['titleOnly','menu','list','split','protected']) {
    clock+=60000;mode='invalid';
    sample={app:kind==='list'?'Finder':kind==='split'?'Microsoft Word':'Safari',pageKey:kind,
      pageTitle:kind==='split'?title+'.docx':title,image:images[kind]};
    await until(()=>saved.some(r=>r.capturedAt===new Date(clock).toISOString())).catch(async error=>{
      throw Error(kind+': '+error.message+'; '+JSON.stringify(await recorder.readStatus()));
    });
    assert.equal(saved.at(-1).detailSource,'window-title',kind);
    assert.equal(saved.at(-1).activityEvidence,undefined,kind);
  }
  assert.match((await recorder.readStatus()).message,/只记录窗口标题.*不表示已阅读、修改或完成/);
  const count=saved.length;
  for(const reason of ['secure-input','screen-locked']) {
    sample={kind:'unavailable',reason};clock+=60000;
    await until(async()=>(await recorder.readStatus()).captureHealth?.reason===reason);
    assert.equal(saved.length,count);
  }
  sample={app:'Microsoft Word',pageKey:'excluded',pageTitle:title+'.docx',image:images.document};
  await recorder.setCaptureMode('Microsoft Word','time-only');clock+=60000;
  await until(async()=>(await recorder.readStatus()).captureHealth?.reason==='policy');
  assert.equal(saved.length,count);
  await recorder.setCaptureMode('Microsoft Word','skip');clock+=60000;
  await until(async()=>(await recorder.readStatus()).captureHealth?.kind==='unavailable');
  assert.equal(saved.length,count);
  await recorder.close();
});

test('a shared English or Chinese PDF retains only its left column through pixels, recording and daily evidence; independent documents stay separate',
  {skip:process.platform!=='darwin',timeout:90000},async t=>{
  const controls=[row('Coastal Survey.pdf',100,100),row('Page 7 of 21',475,100),row('120%',720,100)];
  const left=[row('3. Sampling along the shoreline',220,200,26),
    row('The shoreline team checked each coastal sensor.',220,270,18),
    row('Observers copied the readings into separate notebooks.',220,300,18)];
  const right=[row('The inland team followed another sampling route.',685,270,18),
    row('They measured the storm from a different location.',685,300,18)];
  const chinese=[row('海岸观测记录.pdf',100,100),row('第7页，共21页',475,100),row('120%',720,100),row('第三章 沿岸采样',220,200,26),
    row('沿岸团队在暴雨来临之前逐个检查了传感器。',220,270,18),
    row('第二名观察员把每次读数记录在独立的笔记本中。',220,300,18),
    row('另一支队伍在内陆路线同时记录了新的数据。',685,270,18),
    row('他们使用另一套设备在远处测量了同一次暴雨。',685,300,18)];
  const images=await render({columns:[...controls,...left,...right],sidebar:[...controls,...left,
    row('Most recent conversations with the research assistant.',915,270,12)],chinese,
    independent:[...controls,...left,row('Other Survey.pdf',850,100),row('Page 7 of 21',850,136),...right]});
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-paper-columns-')),file=join(dir,'tasks.json'),date='2026-12-02';
  let clock=Date.parse(date+'T10:00:00Z'),sample;
  await writeFile(file,JSON.stringify({date,timezone:'UTC',tasks:[]}));
  const store=createCheckpointStore(file),saved=[];
  const capture=withMacFrameReaders({capture:async()=>sample,close:async()=>{}},{active:async()=>false,close(){}});
  const recorder=createForegroundRecorder({platform:'darwin',now:()=>clock,pollMs:5,support:async()=>({supported:true,message:''}),open:async()=>capture,
    analyze:async()=>{throw new WriteRequestError(503,'MODEL_UNAVAILABLE','synthetic offline');},save:async(record,signal)=>{await store.add(record,signal);saved.push(record);}});
  const hub=createDemoServer({dataPath:file,distPath:dir,now:()=>clock});hub.listen(0,'127.0.0.1');await once(hub,'listening');
  t.after(async()=>{await recorder.close();hub.closeAllConnections();await new Promise(resolve=>hub.close(resolve));await rm(dir,{recursive:true,force:true});});
  sample={app:'Preview',pageKey:'columns',pageTitle:'Coastal Survey.pdf',image:images.columns};recorder.start();
  for(const kind of ['columns','sidebar','chinese','independent']) {
    clock+=60000;sample={app:'Preview',pageKey:kind,pageTitle:kind==='chinese'?'海岸观测记录.pdf':'Coastal Survey.pdf',image:images[kind]};
    await until(()=>saved.some(r=>r.capturedAt===new Date(clock).toISOString()));
    const record=saved.at(-1);
    if(kind==='independent'){assert.equal(record.detailSource,'window-title');assert.equal(record.activityEvidence,undefined);continue;}
    if(record.detailSource)t.diagnostic(JSON.stringify({kind,text:await recognizeWindowText(images[kind])}));
    assert.equal(record.detailSource,undefined,kind);assert.deepEqual(record.activityEvidence.position,{page:7,total:21});
    assert.match(record.summary,kind==='chinese' ? /沿岸团队/ : /shoreline team/);
    assert.doesNotMatch(record.summary,/inland team|Most recent conversations|内陆路线|另一套设备/);
  }
  const origin='http://127.0.0.1:'+hub.address().port;
  const review=await (await fetch(origin+'/api/v1/focus-review?date='+date)).json();
  const context=await (await fetch(origin+'/api/v1/day-assistant?date='+date)).json();
  assert.equal(review.observations.filter(r=>r.activityEvidence?.kind==='reading').length,3);
  const contents=context.pages.flatMap(p=>p.evidence).filter(r=>r.kind==='screen-observation');assert.equal(contents.length,3);
  assert.ok(contents.every(r=>r.topicId && r.id));
  assert.doesNotMatch(JSON.stringify(contents),/inland team|Most recent conversations|内陆路线|另一套设备/);
});
