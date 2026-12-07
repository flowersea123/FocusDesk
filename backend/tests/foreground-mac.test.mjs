import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { access, copyFile, mkdir, mkdtemp, readFile, realpath, symlink, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir, release } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { captureAppKey, validCaptureApp } from '../../contracts/foreground-recorder.ts';
import { connectForegroundHelper } from '../src/foreground-mac/ipc.ts';
import { foregroundSupport, openForegroundCapture, prepareForegroundHelper, validForegroundSelection, verifySelectedForegroundHelper } from '../src/foreground-mac/adapter.ts';
import { createSecureInputProbe } from '../src/foreground-mac/secure-input.ts';
const run = promisify(execFile);
const unixSocket = {skip: process.platform === 'win32'};
const frame = {image:'data:image/jpeg;base64,/9j/4QAB/9k=',app:'Fixture Reader',pageKey:'e'.repeat(64),pageTitle:'First chapter'};

test('secure-input queries use fresh bits from one worker and discard broken or aborted replies', async t => {
  const workers = [], exits = [];
  const probe = createSecureInputProbe(() => {
    const program = workers.length === 0 ?
      "let i=0;process.stdin.on('data',()=>process.stdout.write(['1','0','?'][i++]));" :
      "process.stdin.on('data',()=>{});";
    const child = spawn(process.execPath, ['-e',program], {stdio:['pipe','pipe','ignore']});
    workers.push(child);
    exits.push(once(child,'close'));
    return child;
  });
  t.after(() => probe.close());
  assert.equal(workers.length,0);
  assert.equal(await probe.active(),true);
  assert.equal(await probe.active(),false);
  assert.equal(await probe.active(),false);
  assert.equal(workers.length,1);
  await exits[0];
  const cancel = new AbortController();
  const query = probe.active(cancel.signal);
  cancel.abort();
  assert.equal(await query,false);
  await exits[1];
  probe.close();
  assert.equal(await probe.active(),false);
  assert.equal(workers.length,2);
});

test('continuous secure input periodically frees the worker and still returns fresh protection status', async t => {
  const exits = [];
  const probe = createSecureInputProbe(() => {
    const child = spawn(process.execPath, ['-e',"process.stdin.on('data',()=>process.stdout.write('1'))"], {stdio:['pipe','pipe','ignore']});
    exits.push(once(child,'close'));
    return child;
  });
  t.after(() => probe.close());
  for (let query = 0; query < 180; query++) assert.equal(await probe.active(), true);
  assert.equal(exits.length, 2);
  await exits[0];
  probe.close();
  await exits[1];
});

/** Test transport stands in for the menu-bar app. It never opens, reads, or grants access to another app. */
function fixture(receive, options={}, frameTimeoutMs) {
  let socket, path;
  const sent = message => socket.write(JSON.stringify(message)+'\n');
  const result = connectForegroundHelper(options, async socketPath => {
    path = socketPath;
    assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    const secret = await readFile(join(dirname(path),'secret'),'utf8');
    socket = createConnection(path); socket.setEncoding('utf8');
    let buffer = '';
    socket.on('error',()=>{});
    socket.on('data', data => {
      buffer += data; let i;
      while ((i=buffer.indexOf('\n')) >= 0) {
        const command = JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);
        receive(command,sent,socket);
      }
    });
    await once(socket,'connect');sent({event:'hello',secret});
  },frameTimeoutMs);
  return { result, sent, path:()=>path };
}

test('a slow native frame is canceled without ending recording or accepting its late reply',unixSocket,async t=>{
  let stops=0;
  const canceled=[];
  const f=fixture((command,send)=>{
    if(command.op==='begin')send({event:'ready'});
    if(command.op==='cancel')canceled.push(command.id);
    if(command.op==='capture' && command.id===2) {
      send({event:'frame',id:1,frame:{...frame,pageTitle:'Timed-out page'}});
      send({event:'frame',id:2,frame});
    }
  },{onStop:()=>stops++},45);
  const session=await f.result;t.after(()=>session.close());
  assert.deepEqual(await session.capture(),{kind:'unavailable',reason:'window-timeout'});
  assert.deepEqual(await session.capture(),frame);
  assert.deepEqual(canceled,[1]);assert.equal(stops,0);
});

test('local helper returns a window, skips an absent front window and removes the private session on close',unixSocket,async()=>{
  let requests=0, stops=0;
  const f=fixture((m,send)=>{
    if(m.op==='begin')send({event:'ready'});
    if(m.op==='capture')send({event:'frame',id:m.id,frame:++requests===1?frame:null});
  },{onStop:()=>stops++});
  const driver=await f.result;
  assert.deepEqual(await driver.capture(),frame);assert.equal(await driver.capture(),null);
  await Promise.all([driver.close(),driver.close()]);assert.equal(stops,0);
  await assert.rejects(access(dirname(f.path())),{code:'ENOENT'});
});
test('native sampling receives current privacy rules and only returns the allowed metadata for app-only samples',unixSocket,async()=>{
  const policy={kind:'app-only', app:'WeChat', reason:'policy'};
  const obscured={kind:'app-only', app:'Fixture Reader', reason:'obscured'};
  const partial={image:frame.image,app:frame.app,pageKey:frame.pageKey,partial:true};
  const replies=[policy,obscured,partial,{...policy,pageTitle:'must not cross IPC'}];
  const received=[];
  const f=fixture((m,send)=>{
    if(m.op==='begin')send({event:'ready'});
    if(m.op==='capture'){received.push(m.rules);send({event:'frame',id:m.id,frame:replies.shift()});}
  });
  const driver=await f.result;
  try {
    assert.deepEqual(await driver.capture(),policy);
    assert.deepEqual(received[0].map(r=>r.mode),['time-only','time-only','time-only']);
    assert.deepEqual(await driver.capture(undefined,[{app:'WeChat',mode:'skip'}]),obscured);
    assert.deepEqual(received[1].map(r=>r.mode),['skip','skip','skip']);
    assert.deepEqual(await driver.capture(),partial);
    await assert.rejects(driver.capture(),{code:'HELPER_DISCONNECTED'});
  } finally {await driver.close();}
});
test('partial crop geometry is optional, title-free, finite and contained in the selected window',unixSocket,async()=>{
  const partial={image:frame.image,app:frame.app,pageKey:frame.pageKey,partial:true};
  const crop={x:2,y:2,width:627,height:906,windowWidth:1512,windowHeight:910};
  for(const value of [partial,{...partial,crop}]) {
    const f=fixture((m,send)=>{if(m.op==='begin')send({event:'ready'});
      if(m.op==='capture')send({event:'frame',id:m.id,frame:value});});
    const driver=await f.result;
    try {assert.deepEqual(await driver.capture(),value);} finally {await driver.close();}
  }
  const invalid=[
    {...partial,crop:{...crop,x:-1}}, {...partial,crop:{...crop,width:0}},
    {...partial,crop:{...crop,width:1512}}, {...partial,crop:{...crop,height:null}},
    {...partial,crop:{...crop,windowWidth:1e30}}, {...partial,crop:{...crop,title:'hidden title'}},
    {...partial,crop:{x:0,y:0,width:1512,height:910,windowWidth:1512,windowHeight:910}},
    {...frame,crop}, {...partial,crop:null},
    {kind:'app-only',app:frame.app,reason:'obscured',crop},
  ];
  for(const value of invalid){
    const f=fixture((m,send)=>{if(m.op==='begin')send({event:'ready'});
      if(m.op==='capture')send({event:'frame',id:m.id,frame:value});});
    const driver=await f.result;
    try {await assert.rejects(driver.capture(),{code:'HELPER_DISCONNECTED'});} finally {await driver.close();}
  }
});
test('a startup permission denial retains the specific actionable message and does not call menu stop',unixSocket,async()=>{
  let stops=0;
  const msg='请在系统设置中允许 FocusDesk Capture，然后重新开始。';
  const f=fixture((m,send)=>{if(m.op==='begin')send({event:'error',code:'PERMISSION',message:msg});},{onStop:()=>stops++});
  await assert.rejects(f.result,{code:'PERMISSION',message:msg});assert.equal(stops,0);
});
test('a canceled frame and its late reply cannot leak into the next sampling period',unixSocket,async()=>{
  let first;const entered=Promise.withResolvers();
  const f=fixture((m,send)=>{
    if(m.op==='begin')send({event:'ready'});
    if(m.op==='capture' && !first){first=m.id;entered.resolve();}
    else if(m.op==='capture'){send({event:'frame',id:first,frame});send({event:'frame',id:m.id,frame:null});}
  });
  const d=await f.result;const abort=new AbortController();const pending=d.capture(abort.signal);
  await entered.promise;assert.equal(await d.capture(),null);abort.abort();await assert.rejects(pending,{code:'ABORTED'});
  assert.equal(await d.capture(),null);await d.close();
});
test('native menu stop or disconnect while sampling ends the session exactly once',unixSocket,async()=>{
  for(const action of ['stop','disconnect']){
    const reasons=[];
    const f=fixture((m,send,socket)=>{if(m.op==='begin')send({event:'ready'});
      if(m.op==='capture'){if(action==='stop')send({event:'stopped',code:'USER_STOP',message:'已从菜单栏停止'});else socket.end();}
    },{onStop:reason=>reasons.push(reason)});
    const d=await f.result;await assert.rejects(d.capture(),{code:action==='stop'?'USER_STOP':'HELPER_DISCONNECTED'});
    await d.close();assert.equal(reasons.length,1);if(action==='stop')assert.equal(reasons[0],'已从菜单栏停止');
  }
});
test('cancellation before launch starts no process; invalid image output stops a connected session',unixSocket,async()=>{
  const canceled=AbortSignal.abort();let launched=false;
  await assert.rejects(connectForegroundHelper({signal:canceled},async()=>{launched=true;}),{code:'ABORTED'});
  await assert.rejects(openForegroundCapture({signal:canceled}),{code:'ABORTED'});assert.equal(launched,false);
  const f=fixture((m,send)=>{if(m.op==='begin')send({event:'ready'});else if(m.op==='capture')send({event:'frame',id:m.id,frame:{...frame,image:'not a JPEG'}});});
  const driver=await f.result;await assert.rejects(driver.capture(),{code:'HELPER_DISCONNECTED'});await driver.close();
});
test('the independently authorizable recorder declares a distinct permanent bundle and visible name',async()=>{
  const info=await readFile(new URL('../src/foreground-mac/Info.plist',import.meta.url),'utf8');
  assert.match(info,/<key>CFBundleIdentifier<\/key><string>app\.focusdesk\.ScreenRecorder<\/string>/u);
  assert.match(info,/<key>CFBundleDisplayName<\/key><string>FocusDesk Screen Recorder<\/string>/u);
  assert.match(info,/<key>CFBundleExecutable<\/key><string>FocusDeskCapture<\/string>/u);
});
test('support detection is noninteractive and reports an unsupported operating system',async()=>{
  const support=await foregroundSupport();assert.equal(typeof support.message,'string');
  if(process.platform!=='darwin')assert.equal(support.supported,false);
});
test('the selected new identity requires matching index and receipt without accepting the old bundle',()=>{
  const key='a'.repeat(64);
  const index={schemaVersion:1,appPath:'/private/tmp/fixture/FocusDesk Screen Recorder.app',bundleIdentifier:'app.focusdesk.ScreenRecorder',
    buildKey:key,executableSha256:'b'.repeat(64),cdhash:'c'.repeat(40),receiptPath:'/private/tmp/fixture/identity.json',receiptSha256:'d'.repeat(64)};
  const receipt={...index,displayName:'FocusDesk Screen Recorder'};
  assert.equal(validForegroundSelection(index,receipt,key),true);
  for(const [candidate,proof,expected] of [
    [{...index,bundleIdentifier:'app.focusdesk.ForegroundCapture'},receipt,key],
    [index,{...receipt,executableSha256:'e'.repeat(64)},key],
    [index,{...receipt,displayName:'FocusDesk Capture'},key],
    [{...index,unexpected:true},receipt,key],
    [index,receipt,'f'.repeat(64)],
    [{...index,receiptPath:'/elsewhere/identity.json'},receipt,key],
  ]) assert.equal(validForegroundSelection(candidate,proof,expected),false);
});

test('a signed new helper is usable only with both intact receipts and its actual pinned executable',{
  skip:process.platform!=='darwin',
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-identity-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const physical=join(dir,'physical'),app=join(physical,'FocusDesk Screen Recorder.app');
  const contents=join(app,'Contents');await mkdir(join(contents,'MacOS'),{recursive:true});await mkdir(join(contents,'Resources'));
  await copyFile('/usr/bin/true',join(contents,'MacOS/FocusDeskCapture'));
  await copyFile(new URL('../src/foreground-mac/Info.plist',import.meta.url),join(contents,'Info.plist'));
  const key='a'.repeat(64);await writeFile(join(contents,'Resources/build-key'),key);
  await run('/usr/bin/codesign',['--force','--sign','-','--identifier','app.focusdesk.ScreenRecorder',app]);
  const {stderr}=await run('/usr/bin/codesign',['-d','--verbose=4',app]);
  const cdhash=stderr.split('\n').find(line=>line.startsWith('CDHash=')).slice(7);
  const sha=value=>createHash('sha256').update(value).digest('hex');
  const identity={schemaVersion:1,appPath:await realpath(app),bundleIdentifier:'app.focusdesk.ScreenRecorder',displayName:'FocusDesk Screen Recorder',
    buildKey:key,executableSha256:sha(await readFile(join(contents,'MacOS/FocusDeskCapture'))),cdhash};
  const receipt=join(physical,'identity.json'),indexFile=join(dir,'selection.json'),alias=join(dir,'FocusDesk Screen Recorder.app');
  await writeFile(receipt,JSON.stringify(identity));await symlink(app,alias);
  const index={schemaVersion:1,appPath:identity.appPath,bundleIdentifier:identity.bundleIdentifier,buildKey:key,
    executableSha256:identity.executableSha256,cdhash,receiptPath:await realpath(receipt),receiptSha256:sha(await readFile(receipt))};
  await writeFile(indexFile,JSON.stringify(index));
  assert.equal(await verifySelectedForegroundHelper(key,indexFile,alias),true);
  await writeFile(receipt,JSON.stringify({...identity,cdhash:'f'.repeat(40)}));
  assert.equal(await verifySelectedForegroundHelper(key,indexFile,alias),false);
  await writeFile(indexFile,JSON.stringify({...index,receiptSha256:sha(await readFile(receipt))}));
  assert.equal(await verifySelectedForegroundHelper(key,indexFile,alias),false);
  await writeFile(receipt,JSON.stringify(identity));await writeFile(indexFile,JSON.stringify(index));
  assert.equal(await verifySelectedForegroundHelper('f'.repeat(64),indexFile,alias),false);
  await rm(indexFile);
  assert.equal(await verifySelectedForegroundHelper(key,indexFile,alias),false);
});
test('the reviewed installed legacy helper remains usable without rebuilding or replacing its app',{
  skip:process.platform!=='darwin',
},async t=>{
  const home=(await import('node:os')).homedir();
  const app=join(home,'Library/Caches/FocusDesk/ForegroundCapture/FocusDesk Capture.app');
  const key=join(app,'Contents/Resources/build-key');
  try {await access(join(home,'Library/Caches/FocusDesk/ForegroundCapture/screen-recorder-selection.json'));t.skip('New identity already selected; no legacy fallback is permitted');return;} catch {}
  let before;
  try {before=await readFile(key,'utf8');} catch {t.skip('No installed helper; never install from a test');return;}
  if(before!=='8d45181314f52dbb106c82aef75eb8d1497d2e02062fb25be5f804489888d790') {
    t.skip('This installation is not the reviewed legacy helper');return;
  }
  if(process.arch!=='arm64' || await realpath(app)!==join(home,'Applications/FocusDesk Capture.app')) {
    t.skip('Only the exact approved stable app may be reused by this read-only test');return;
  }
  const {stderr}=await run('/usr/bin/codesign',['-d','--verbose=4',app]);
  if(!stderr.split('\n').includes('CDHash=2ea7e25cdb5a2d805bbe6d1037c54f8207d58528')) {
    t.skip('The installed signature differs from the approved legacy app');return;
  }
  const binary=join(app,'Contents/MacOS/FocusDeskCapture');
  const previous=await stat(binary);
  assert.equal((await foregroundSupport()).supported,true);
  assert.equal(await prepareForegroundHelper(),app);
  assert.equal(await readFile(key,'utf8'),before);
  const after=await stat(binary);
  assert.equal(after.ino,previous.ino);assert.equal(after.mtimeMs,previous.mtimeMs);
});
test('the production selector rejects private and covered windows and changes keys on tab switches',{
  skip:process.platform!=='darwin',timeout:120_000,
},async t=>{
  if(Number(release().split('.')[0])<23){t.skip('macOS 14+ required');return;}
  try{await run('/usr/bin/xcode-select',['-p']);}catch{t.skip('No compiler installed');return;}
  const dir=await mkdtemp(join(tmpdir(),'focusdesk-selection-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const runner=join(dir,'Selection.swift');const exe=join(dir,'selection');
  await writeFile(runner,`import CoreGraphics
import Foundation
@main struct Selection { static func main() {
 func row(_ pid:Int,_ number:Int,_ title:String,_ layer:Int=0,_ area:CGRect=CGRect(x:0,y:0,width:500,height:300))->[String:Any] {
   [kCGWindowOwnerPID as String:pid,kCGWindowLayer as String:layer,kCGWindowIsOnscreen as String:true,
    kCGWindowAlpha as String:1,kCGWindowBounds as String:area.dictionaryRepresentation,
    kCGWindowSharingState as String:1,kCGWindowNumber as String:number,kCGWindowName as String:title]
 }
 func pick(_ rows:[[String:Any]],_ app:String="org.study.Reader")->FrontWindow? {selectWindow(pid:42,name:"Fixture Reader",bundle:app,windows:rows)}
 let names = try! JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))) as! [[String:Any]]
 for test in names {
   let name=test["name"] as! String
   let found=selectWindow(pid:42,name:name,bundle:"org.study.Reader",windows:[row(42,4,"Chapter A")])
   if let key=test["key"] as? String { precondition(found?.appKey == key && found?.app == name) }
   else { precondition(found == nil) }
 }
 let a=row(42,4,"Chapter A"), b=row(42,5,"Chapter B"), foreign=row(55,3,"Other")
 precondition(pick([a,b])?.window == 4 && pick([b,a])?.window == 5)
 let screen=CGRect(x:0,y:0,width:640,height:480)
 precondition(pick([foreign,a]) == nil)
 func visible(_ rows:[[String:Any]])->CGRect? {
   pick(rows).flatMap { visibleRegion(of:$0,on:[screen])?.rect }
 }
 precondition(visible([a]) == CGRect(x:0,y:0,width:500,height:300))
 // Geometry carries only the actual clear crop relative to its selected window.
 let offset = pick([row(42,9,"Private title",0,CGRect(x:100,y:35,width:1000,height:600))])!
 let geometry = cropGeometry(window:offset.rect,region:CGRect(x:102,y:97,width:996,height:536))!
 precondition(geometry == ["x":2,"y":62,"width":996,"height":536,"windowWidth":1000,"windowHeight":600])
 precondition(cropGeometry(window:offset.rect,region:offset.rect) == nil)
 precondition(cropGeometry(window:offset.rect,region:CGRect(x:99,y:97,width:996,height:536)) == nil)
 precondition(cropGeometry(window:offset.rect,region:.null) == nil)
 precondition(visible([row(42,6,"Popup",3),a]) == nil)
 let side=CGRect(x:250,y:0,width:250,height:300)
 let upper=CGRect(x:0,y:0,width:500,height:36)
 let cut=visible([row(42,6,"Companion",3,side),row(100,8,"Menu",23,upper),a])!
 precondition(cut.width >= 230 && cut.height >= 250 && !cut.intersects(side) && !cut.intersects(upper))
 // A centered floating bar at the very top leaves the full width of the page below it.
 let article = CGRect(x:0,y:0,width:1000,height:600)
 let toolbar = CGRect(x:400,y:0,width:200,height:60)
 let browser = row(42,9,"Article",0,article)
 let topStrip = CGRect(x:400,y:0,width:66,height:20)
 let sideStrip = CGRect(x:0,y:20,width:24,height:580)
 let small = row(42,11,"",0,topStrip)
 let thin = row(42,12,"",0,sideStrip)
 // Real observed Chrome geometry: a 1512x41 untitled band at y=33
 // must not eclipse its own stable content-sized normal window behind it.
 let bandRect=CGRect(x:0,y:33,width:1512,height:41)
 let chromeRect=CGRect(x:0,y:33,width:1512,height:909)
 let chromeBand=row(42,14,"",0,bandRect), chromeBody=row(42,15,"Study article",0,chromeRect)
 func chrome(_ rows:[[String:Any]]) -> FrontWindow? {
   selectWindow(pid:42,name:"Google Chrome",bundle:"com.google.Chrome",windows:rows)
 }
 let repaired=chrome([chromeBand,chromeBody])!
 precondition(repaired.window == 15 && repaired.occluders == [bandRect])
 let repairedCrop=visibleRegion(of:repaired,on:[CGRect(x:0,y:0,width:1512,height:982)])!.rect
 precondition(repairedCrop == CGRect(x:2,y:76,width:1508,height:864) && !repairedCrop.intersects(bandRect))
 precondition(chrome([row(42,14,"Google Chrome",0,bandRect),chromeBody])?.window == 15)
 precondition(chrome([chromeBand])?.window == 14)
 precondition(chrome([chromeBand,foreign,chromeBody])?.window == 14)
 precondition(chrome([row(55,14,"",0,bandRect),chromeBody]) == nil)
 precondition(chrome([row(42,14,"Incognito",0,bandRect),chromeBody]) == nil)
 var unsharedBand=chromeBand; unsharedBand[kCGWindowSharingState as String]=0
 precondition(chrome([unsharedBand,chromeBody]) == nil)
 precondition(chrome([chromeBand,row(42,16,"Incognito",0,chromeRect),chromeBody])?.window == 14)
 var unsharedBody=chromeBody; unsharedBody[kCGWindowSharingState as String]=0
 precondition(chrome([chromeBand,unsharedBody])?.window == 14)
 let screenBlock=CGRect(x:0,y:0,width:1512,height:982)
 let obscuredChrome=chrome([row(80,90,"System Screenshot",101,screenBlock),chromeBand,chromeBody])!
 precondition(obscuredChrome.window == 15 && visibleRegion(of:obscuredChrome,on:[screenBlock]) == nil)
 precondition(chrome([row(42,14,"Real named document",0,bandRect),chromeBody])?.window == 14)
 precondition(pick([chromeBand,chromeBody])?.window == 14)
 precondition(chrome([chromeBand,row(42,16,"Popup",0,CGRect(x:600,y:100,width:320,height:120)),chromeBody])?.window == 14)
 precondition(chrome([chromeBand,row(42,15,"Other position",0,CGRect(x:0,y:100,width:1512,height:800))])?.window == 14)
 precondition(chrome([row(42,14,"",0,CGRect(x:0,y:33,width:1512,height:161)),chromeBody])?.window == 14)
 // Same-snapshot fullscreen Chrome stack measured at 15:05: toolbar,
 // tab row, overlapping unified chrome, then its named body at y=121.
 let tabRect=CGRect(x:0,y:74,width:1512,height:47)
 let unifiedRect=CGRect(x:0,y:33,width:1512,height:124)
 let contentRect=CGRect(x:0,y:121,width:1512,height:861)
 let tabs=row(42,17,"",0,tabRect), unified=row(42,18,"",0,unifiedRect)
 let contentBody=row(42,19,"Named content",0,contentRect)
 let stack=[chromeBand,tabs,unified,contentBody]
 let stacked=chrome(stack)!
 precondition(stacked.window == 19 && stacked.occluders.contains(unifiedRect))
 let fullScreen=CGRect(x:0,y:0,width:1512,height:982)
 let stackedCrop=visibleRegion(of:stacked,on:[fullScreen])!.rect
 precondition(stackedCrop == CGRect(x:2,y:159,width:1508,height:821))
 for band in [bandRect,tabRect,unifiedRect] {precondition(!stackedCrop.intersects(band))}
 let panel=CGRect(x:631,y:-375,width:1138,height:1867)
 let withPanel=chrome([row(80,20,"Foreign panel",3,panel)]+stack)!
 precondition(visibleRegion(of:withPanel,on:[fullScreen])?.rect == CGRect(x:2,y:159,width:627,height:821))
 let allCovered=chrome([row(80,21,"Screenshot",101,fullScreen)]+stack)!
 precondition(visibleRegion(of:allCovered,on:[fullScreen]) == nil)
 precondition(chrome([chromeBand,tabs,foreign,unified,contentBody])?.window == 14)
 precondition(chrome([chromeBand,tabs,row(42,18,"Incognito",0,unifiedRect),contentBody])?.window == 14)
 var unsharedUnified=unified;unsharedUnified[kCGWindowSharingState as String]=0
 precondition(chrome([chromeBand,tabs,unsharedUnified,contentBody])?.window == 14)
 precondition(chrome([chromeBand,row(42,17,"",0,CGRect(x:0,y:300,width:1512,height:47)),contentBody])?.window == 14)
 precondition(chrome([chromeBand,row(42,17,"",0,CGRect(x:0,y:74,width:1500,height:47)),contentBody])?.window == 14)
 let tooMany=(0..<7).map {row(42,30+$0,"",0,bandRect)}+[chromeBody]
 precondition(chrome(tooMany)?.window == 30)
 for key in [kCGWindowNumber,kCGWindowSharingState] {
   var incompleteBand=chromeBand; incompleteBand.removeValue(forKey:key as String)
   precondition(chrome([incompleteBand,chromeBody]) == nil)
 }
 let selected = pick([small,thin,browser])
 precondition(selected?.window == 9 && selected?.occluders == [topStrip,sideStrip])
 precondition(selected.flatMap { visibleRegion(of:$0,on:[article])?.rect } == CGRect(x:26,y:22,width:972,height:576))
 precondition(pick([small,thin]) == nil && pick([small,foreign,browser]) == nil)
 precondition(pick([row(55,11,"",0,topStrip),browser]) == nil)
 precondition(pick([row(42,11,"1Password",0,topStrip),browser]) == nil)
 var privateStrip = small
 privateStrip[kCGWindowSharingState as String] = 0
 precondition(pick([privateStrip,browser]) == nil)
 for key in [kCGWindowNumber,kCGWindowBounds,kCGWindowSharingState,kCGWindowOwnerPID,kCGWindowLayer] {
   var incomplete = small
   incomplete.removeValue(forKey:key as String)
   precondition(pick([incomplete,browser]) == nil)
 }
 func articleCrop(_ covers:[CGRect]) -> CGRect? {
   let overlays = covers.enumerated().map { row(80+$0.offset,100+$0.offset,"Test overlay",3,$0.element) }
   return pick(overlays+[row(42,9,"Article",0,article)]).flatMap { visibleRegion(of:$0,on:[article])?.rect }
 }
 precondition(articleCrop([toolbar]) == CGRect(x:2,y:62,width:996,height:536))
 let bottomCorner = CGRect(x:750,y:500,width:250,height:100)
 let middleBand = CGRect(x:2,y:62,width:996,height:436)
 precondition(articleCrop([toolbar,bottomCorner]) == middleBand)
 precondition(articleCrop([bottomCorner,toolbar]) == middleBand)
 precondition(articleCrop([article]) == nil)
 precondition(articleCrop([CGRect(x:1000,y:25,width:30,height:100)]) == article)

 // Exact raster comparison, unlike sparse hit points, cannot authorize a hidden pixel.
 func raster(_ w:Int,_ h:Int)->[UInt8] {Array(repeating:[UInt8(30),40,50,255],count:w*h).flatMap{$0}}
 let pixels=raster(20,15)
 precondition(largestVerifiedPixelRect(before:pixels,composite:pixels,after:pixels,width:20,height:15,minWidth:8,minHeight:6) == CGRect(x:0,y:0,width:20,height:15))
 var covered=pixels
 for y in 0..<15 {covered[(y*20+9)*4]=200}
 let actual=largestVerifiedPixelRect(before:pixels,composite:covered,after:pixels,width:20,height:15,minWidth:8,minHeight:6)!
 precondition(actual == CGRect(x:10,y:0,width:10,height:15))
 // A one-pixel badge missed by all nine probes is still excluded from the output.
 var badge=pixels;badge[(4*20+6)*4]=201
 let badgeSafe=largestVerifiedPixelRect(before:pixels,composite:badge,after:pixels,width:20,height:15,minWidth:8,minHeight:6)!
 precondition(!badgeSafe.contains(CGPoint(x:6.5,y:4.5)))
 var changed=pixels;changed[(9*20+14)*4]=202
 let stableOnly=largestVerifiedPixelRect(before:pixels,composite:pixels,after:changed,width:20,height:15,minWidth:8,minHeight:6)!
 precondition(!stableOnly.contains(CGPoint(x:14.5,y:9.5)))
 let hidden=Array(repeating:UInt8(0),count:pixels.count)
 precondition(ownsRegion(CGRect(x:0,y:0,width:20,height:15),hit:{_ in true}))
 precondition(largestVerifiedPixelRect(before:pixels,composite:hidden,after:pixels,width:20,height:15,minWidth:8,minHeight:6) == nil)
 precondition(largestVerifiedPixelRect(before:pixels,composite:pixels,after:[],width:20,height:15,minWidth:8,minHeight:6) == nil)
 let opaqueMask=Array(repeating:UInt8(1),count:20*15)
 precondition(largestVerifiedPixelRect(before:pixels,composite:pixels,after:pixels,width:20,height:15,minWidth:8,minHeight:6,blocked:opaqueMask) == nil)
 var transparentMask=Array(repeating:UInt8(0),count:20*15);transparentMask[4*20+6]=1
 let transparentSafe=largestVerifiedPixelRect(before:pixels,composite:pixels,after:pixels,width:20,height:15,minWidth:8,minHeight:6,blocked:transparentMask)!
 precondition(!transparentSafe.contains(CGPoint(x:6.5,y:4.5)))
 // Canonical raster rows and CGImage crop coordinates must have the same
 // orientation; a vertical flip would approve a different, possibly hidden row.
 var oriented=pixels
 for y in 0..<15 {for x in 0..<20 {oriented[(y*20+x)*4]=UInt8(x);oriented[(y*20+x)*4+1]=UInt8(y)}}
 let provider=CGDataProvider(data:Data(oriented) as CFData)!
 let orientedImage=CGImage(width:20,height:15,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:80,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGBitmapInfo(rawValue:CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),provider:provider,decode:nil,shouldInterpolate:false,intent:.defaultIntent)!
 precondition(rgbaPixels(orientedImage) == oriented)
 let croppedPixels=rgbaPixels(orientedImage.cropping(to:CGRect(x:10,y:3,width:8,height:6))!)!
 precondition(croppedPixels[0] == 10 && croppedPixels[1] == 3)
 let eligible=selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",windows:[row(80,80,"Surface",3,side),a],canVerifySurface:{_,_ in true})!
 precondition(eligible.verificationSurfaces.count == 1 && visibleRegion(of:eligible,on:[screen])!.rect.width < 250)
 let candidates=visibleRegions(of:eligible,on:[screen],includeVerification:false)
 precondition(candidates.first!.rect == CGRect(x:0,y:0,width:500,height:300))
 let policyExcluded=selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",windows:[row(80,80,"Surface",3,side),a],canVerifySurface:{_,_ in false})!
 precondition(policyExcluded.verificationSurfaces.isEmpty)
 var unshareableSurface=row(80,80,"Surface",3,side);unshareableSurface[kCGWindowSharingState as String]=0
 let notShareable=selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",windows:[unshareableSurface,a],canVerifySurface:{_,_ in true})!
 precondition(notShareable.verificationSurfaces.isEmpty && visibleRegions(of:notShareable,on:[screen],includeVerification:false).first!.rect.width < 250)
 let privateSurface=selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",windows:[row(80,80,"Password Manager",3,side),a],canVerifySurface:{_,_ in true})!
 precondition(privateSurface.verificationSurfaces.isEmpty)
 precondition(selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",windows:[foreign,a],canVerifySurface:{_,_ in true}) == nil)
 // Equal-area alternatives prefer a central body over a corner; no mask
 // cell between disconnected islands is filled to manufacture a wider crop.
 let centredPixels=raster(32,24)
 var islands=Array(repeating:UInt8(1),count:32*24)
 for y in 0..<8 {for x in 0..<12 {islands[y*32+x]=0}}
 for y in 10..<18 {for x in 12..<24 {islands[y*32+x]=0}}
 precondition(largestVerifiedPixelRect(before:centredPixels,composite:centredPixels,after:centredPixels,width:32,height:24,minWidth:8,minHeight:6,blocked:islands) == CGRect(x:12,y:10,width:12,height:8))
 let dock=row(100,18,"Dock",Int(CGWindowLevelForKey(.dockWindow)),CGRect(x:0,y:0,width:1512,height:982))
 let surfaces=[dock,row(42,6,"Companion",3,side),a]
 let system=selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",windows:surfaces,isSystemDock:{$0==100})!
 precondition(visibleRegion(of:system,on:[screen]) == nil)
 let verified=visibleRegion(of:system,on:[screen],includeDock:false)!.rect
 precondition(!verified.intersects(side) && verified.width >= 230)
 precondition(ownsRegion(verified,hit:{verified.contains($0)}))
 precondition(!ownsRegion(verified,hit:{$0.x != verified.midX || $0.y != verified.midY}))
 let spoof=pick(surfaces)!
 precondition(spoof.dockSurfaces.isEmpty && visibleRegion(of:spoof,on:[screen],includeDock:false) == nil)
 let fallback = dockFallbackRegions(VisibleRegion(displayIndex:0,rect:verified))
 precondition(fallback.count >= 3 && fallback.first?.rect == verified)
 for candidate in fallback {
   precondition(verified.contains(candidate.rect) && !candidate.rect.intersects(side))
 }
 // A Dock hit vetoes the largest region; a strictly smaller clear part can pass.
 let retry = fallback.first { ownsRegion($0.rect,hit:{$0.y < verified.midY}) }
 precondition(retry != nil && retry!.rect != verified && verified.contains(retry!.rect))
 // A foreign display-size overlay is still a hard veto, even with a genuine Dock.
 let blocked = selectWindow(pid:42,name:"Fixture Reader",bundle:"org.study.Reader",
     windows:[dock,row(80,88,"Foreign",3,screen),a],isSystemDock:{$0==100})!
 precondition(visibleRegion(of:blocked,on:[screen],includeDock:false) == nil)
 precondition(pick([row(42,6,"1Password",3,side),a]) == nil)
 let offscreen=pick([row(42,9,"Document",0,CGRect(x:-100,y:10,width:600,height:400))])!
 let offscreenCut=visibleRegion(of:offscreen,on:[screen])!.rect
 precondition(screen.contains(offscreenCut) && offscreenCut.width < offscreen.rect.width)
 let second=CGRect(x:-800,y:-50,width:800,height:600)
 let across=visibleRegion(of:offscreen,on:[second,screen])!
 precondition(across.displayIndex == 1 && screen.contains(across.rect))
 precondition(pick([row(42,7,"FocusDesk · 今日概览 - Google Chrome"),a]) == nil)
 precondition(pick([row(42,7,"Outlook 邮箱 · FocusDesk — Safari"),a]) == nil)
 precondition(pick([row(42,7,"document.ts — FocusDesk"),a])?.window == 7)
 for privateTitle in ["Incognito", "Study – InPrivate", "Private Browsing", "无痕浏览", "隱私 – 私密瀏覽"] {
   precondition(pick([row(42,7,privateTitle),a]) == nil)
 }
 precondition(pick([a],"com.agilebits.onepassword7") == nil && pick([a],"com.apple.loginwindow") == nil)
 precondition(pick([row(42,3,"1Password — Vault"),a]) == nil && pick([]) == nil)
 let win=pick([a])!; precondition(opaquePageKey(salt:"1",window:win,title:"A") != opaquePageKey(salt:"1",window:win,title:"B"))
 precondition(opaquePageKey(salt:"1",window:win,title:"A") != opaquePageKey(salt:"2",window:win,title:"A"))
 }}
`);
  const native=fileURLToPath(new URL('../src/foreground-mac/FocusDeskCapture.swift',import.meta.url));
  await run('/usr/bin/xcrun',['--sdk','macosx','swiftc','-swift-version','5','-D','FOCUSDESK_CAPTURE_FIXTURES','-parse-as-library',native,runner,'-o',exe],{timeout:110_000});
  const names=['  ＷｅＣｈａｔ　','Ｗｅｉｘｉｎ','微信','Kelvin','ﬁle','Café','ΟΣ','İStudy','😀'.repeat(60),
    'ﬃ'.repeat(20),'ﬃ'.repeat(21),'ﬃ'.repeat(60),'A'.repeat(60),'A'.repeat(60)+'A','A'.repeat(60)+'B',' '.repeat(5),
    'App\u200b','App\ue000','App\u2028','App\u0001'];
  const variants=join(dir,'app-identities.json');
  await writeFile(variants,JSON.stringify(names.map(name=>({name,key:validCaptureApp(name)?captureAppKey(name):null}))));
  await run(exe,[variants],{timeout:5000});
});
