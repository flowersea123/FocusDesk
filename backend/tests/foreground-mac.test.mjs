import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { captureAppKey, validCaptureApp } from '../../contracts/foreground-recorder.ts';
import { connectForegroundHelper } from '../src/foreground-mac/ipc.ts';
import { foregroundSupport, openForegroundCapture } from '../src/foreground-mac/adapter.ts';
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
test('support detection is noninteractive and reports an unsupported operating system',async()=>{
  const support=await foregroundSupport();assert.equal(typeof support.message,'string');
  if(process.platform!=='darwin')assert.equal(support.supported,false);
});
test('the production selector rejects private and covered windows and changes keys on tab switches',{
  skip:process.platform!=='darwin',timeout:120_000,
},async t=>{
  if(!(await foregroundSupport()).supported){t.skip('macOS 14+ developer toolchain required');return;}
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
