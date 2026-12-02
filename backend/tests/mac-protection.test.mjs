import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import vm from 'node:vm';
import {consoleLockDetector,macProtectionScript,createSecureInputProbe} from '../src/foreground-mac/secure-input.ts';
import {withMacFrameReaders} from '../src/foreground-mac/adapter.ts';

const flag=value=>({type:1,value});
const number=value=>({type:2,value});
const string=value=>({type:5,value});
const rows=(...values)=>({type:3,values,objectAtIndex(index){return this.values[index];}});
const row=(uid=567,on=true,done=true,locked=true)=>({type:4,objectForKey(key){
  return {kCGSSessionUserIDKey:typeof uid==='object'?uid:number(uid),
    kCGSSessionOnConsoleKey:typeof on==='object'?on:flag(on),
    kCGSessionLoginDoneKey:typeof done==='object'?done:flag(done),
    CGSSessionScreenIsLocked:typeof locked==='object'?locked:flag(locked)}[key];
}});
function detector(value,options={}) {
  const released=[];
  const $=Object.assign(key=>string(key),{
    CFGetTypeID:object=>object.type,CFBooleanGetTypeID:()=>1,CFNumberGetTypeID:()=>2,
    CFArrayGetTypeID:()=>3,CFDictionaryGetTypeID:()=>4,CFArrayGetCount:array=>array.values.length,
    IORegistryGetRootEntry:()=>options.root??42,
    IORegistryEntryCreateCFProperty:(_root,key)=>{assert.equal(key.value,'IOConsoleUsers');if(options.throwRead)throw Error('unavailable');return value;},
    getuid:()=>567,IOObjectRelease:root=>released.push(root),
  });
  const context=vm.createContext({$,ObjC:{unwrap:object=>object.value},consoleAvailable:options.available??true});
  vm.runInContext(consoleLockDetector,context);
  return {current:()=>vm.runInContext('confirmedCurrentConsoleLock()',context),released};
}

test('the production CF detector accepts only a unique logged-in current-user console with a strict lock boolean',()=>{
  const missingLock={...row(),objectForKey(key){return key==='CGSSessionScreenIsLocked'?undefined:row().objectForKey(key);}};
  const missingOn={...row(999),objectForKey(key){return key==='kCGSSessionOnConsoleKey'?undefined:row(999).objectForKey(key);}};
  const cases=[
    ['current',rows(row()),true],['background-other-user',rows(row(999,false),row()),true],
    ['other-user',rows(row(999)),false],['two-consoles',rows(row(),row(999)),false],
    ['off-console',rows(row(567,false)),false],['unlocked',rows(row(567,true,true,false)),false],
    ['not-logged-in',rows(row(567,true,false)),false],['missing-lock',rows(missingLock),false],
    ['numeric-lock',rows(row(567,true,true,number(1))),false],['string-lock',rows(row(567,true,true,string('true'))),false],
    ['ambiguous-other-row',rows(row(),missingOn),false],['boolean-uid',rows(row(flag(true))),false],
    ['string-uid',rows(row(string('567'))),false],['fractional-uid',rows(row(567.5)),false],
    ['bad-array',string('unknown'),false],['empty-array',rows(),false],['bad-row',rows(string('bad')),false],
    ['numeric-on-console',rows(row(567,number(1))),false],['numeric-login',rows(row(567,true,number(1))),false],
  ];
  for(const [name,value,expected] of cases){const probe=detector(value);assert.equal(probe.current(),expected,name);assert.deepEqual(probe.released,[42],name);}
  for(const options of [{root:0},{available:false},{throwRead:true}])assert.equal(detector(rows(row()),options).current(),false);
});

function workers(programs) {
  const children=[],exits=[];
  return {children,exits,launch(){
    const script=programs[Math.min(children.length,programs.length-1)];
    const child=spawn(process.execPath,['-e',script],{stdio:['pipe','pipe','ignore']});
    children.push(child);exits.push(once(child,'close'));return child;
  }};
}
const echo=values=>`let i=0;process.stdin.on('data',()=>process.stdout.write(${JSON.stringify(values)}[i++]??'0'));`;
const neutral={secureInput:false,screenLocked:false};

test('the probe returns fresh two-bit state and keeps the original active boolean semantics',async t=>{
  const f=workers([echo(['2','0','3','1','2','3'])]),probe=createSecureInputProbe(()=>f.launch());t.after(()=>probe.close());
  assert.equal(f.children.length,0);
  assert.deepEqual(await probe.state(),{secureInput:false,screenLocked:true});
  assert.deepEqual(await probe.state(),neutral);
  assert.deepEqual(await probe.state(),{secureInput:true,screenLocked:true});
  assert.equal(await probe.active(),true);assert.equal(await probe.active(),false);assert.equal(await probe.active(),true);
  assert.equal(f.children.length,1);probe.close();await f.exits[0];
  assert.deepEqual(await probe.state(),neutral);
});

test('malformed replies, exited services and launch errors cannot leave a cached positive lock',async t=>{
  const f=workers([echo(['2','12']),"process.stdin.on('data',()=>process.exit(0));",echo(['0','2'])]);
  const probe=createSecureInputProbe(()=>f.launch());t.after(()=>probe.close());
  assert.equal((await probe.state()).screenLocked,true);assert.deepEqual(await probe.state(),neutral);await f.exits[0];
  assert.deepEqual(await probe.state(),neutral);await f.exits[1];
  assert.deepEqual(await probe.state(),neutral);assert.equal((await probe.state()).screenLocked,true);
  const broken=createSecureInputProbe(()=>{throw Error('missing');});assert.deepEqual(await broken.state(),neutral);broken.close();
});

test('timeout and abort terminate the complete worker and the next query starts a fresh one',async t=>{
  const f=workers(["process.stdin.on('data',()=>{});",echo(['2'])]),probe=createSecureInputProbe(()=>f.launch());t.after(()=>probe.close());
  assert.deepEqual(await probe.state(),neutral);await f.exits[0];
  assert.equal((await probe.state()).screenLocked,true);probe.close();await f.exits[1];
  const canceled=workers(["process.stdin.on('data',()=>{});"]),other=createSecureInputProbe(()=>canceled.launch());t.after(()=>other.close());
  const stop=new AbortController(),pending=other.state(stop.signal);stop.abort();assert.deepEqual(await pending,neutral);await canceled.exits[0];
  assert.deepEqual(await other.state(AbortSignal.abort()),neutral);assert.equal(canceled.children.length,1);
});

test('idle expiry, the 128-query lifetime and concurrent reads retain the existing lifecycle',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=workers(["process.stdin.on('data',()=>process.stdout.write('2'))"]),probe=createSecureInputProbe(()=>f.launch());t.after(()=>probe.close());
  assert.equal((await probe.state()).screenLocked,true);t.mock.timers.tick(20_001);await f.exits[0];
  for(let i=0;i<129;i++)assert.equal((await probe.state()).screenLocked,true);
  assert.equal(f.children.length,3);await f.exits[1];probe.close();await f.exits[2];
  const slow=workers(["process.stdin.on('data',()=>setTimeout(()=>process.stdout.write('2'),30));"]);
  const concurrent=createSecureInputProbe(()=>slow.launch());t.after(()=>concurrent.close());
  const first=concurrent.state();assert.deepEqual(await concurrent.state(),neutral);assert.equal(await concurrent.active(),false);
  assert.equal((await first).screenLocked,true);assert.equal(slow.children.length,1);concurrent.close();await slow.exits[0];
});

test('empty-frame attribution prefers secure input, accepts only strict lock bits, and preserves legacy active probes',async()=>{
  let state={secureInput:false,screenLocked:true},calls=0,closed=0,deviceClosed=0;
  let frame=null;
  const capture=withMacFrameReaders({capture:async()=>frame,close:async()=>{deviceClosed++;}},
    {state:async()=>{calls++;return state;},active:async()=>assert.fail('do not query twice'),close(){closed++;}});
  assert.deepEqual(await capture.capture(),{kind:'unavailable',reason:'screen-locked'});
  state={secureInput:true,screenLocked:true};assert.deepEqual(await capture.capture(),{kind:'unavailable',reason:'secure-input'});
  for(const bad of [neutral,{},null,{secureInput:false,screenLocked:1},{secureInput:'false',screenLocked:true}]){state=bad;assert.equal(await capture.capture(),null);}
  const count=calls;frame={kind:'unavailable',reason:'window-timeout'};assert.equal(await capture.capture(),frame);assert.equal(calls,count);
  frame={kind:'app-only',app:'Fixture',reason:'policy'};assert.deepEqual(await capture.capture(),frame);assert.equal(calls,count);
  frame=null;await capture.capture(AbortSignal.abort());assert.equal(calls,count);
  await capture.close();assert.equal(closed,1);assert.equal(deviceClosed,1);
  let active=true;
  const legacy=withMacFrameReaders({capture:async()=>null,close:async()=>{}},{active:async()=>active,close(){}});
  assert.deepEqual(await legacy.capture(),{kind:'unavailable',reason:'secure-input'});active=false;assert.equal(await legacy.capture(),null);await legacy.close();
  const unavailable=withMacFrameReaders({capture:async()=>null,close:async()=>{}},{state:async()=>{throw Error('no service');},active:async()=>false,close(){}});
  assert.equal(await unavailable.capture(),null);await unavailable.close();
});

test('late protection bits cannot attribute an aborted or closed probe',async()=>{
  const f=workers(["process.stdin.on('data',()=>setTimeout(()=>process.stdout.write('2'),50));"]);
  const probe=createSecureInputProbe(()=>f.launch()),pending=probe.state();probe.close();assert.deepEqual(await pending,neutral);await f.exits[0];
  let resolve;const stop=new AbortController();
  const capture=withMacFrameReaders({capture:async()=>null,close:async()=>{}},{state:()=>new Promise(done=>resolve=done),active:async()=>false,close(){}});
  const sample=capture.capture(stop.signal);await new Promise(done=>setImmediate(done));stop.abort();resolve({secureInput:false,screenLocked:true});
  assert.equal(await sample,null);await capture.close();
});

test('the actual Mac worker reads only protection bits without requesting capture permissions',{skip:process.platform!=='darwin'},async t=>{
  const probe=createSecureInputProbe();t.after(()=>probe.close());
  const state=await probe.state();assert.equal(typeof state.secureInput,'boolean');assert.equal(typeof state.screenLocked,'boolean');
  assert.deepEqual(Object.keys(state).sort(),['screenLocked','secureInput']);
  const capture=withMacFrameReaders({capture:async()=>null,close:async()=>{}},probe);
  const sample=await capture.capture();assert.ok(sample===null || ['screen-locked','secure-input'].includes(sample.reason));
  t.diagnostic(JSON.stringify({state,emptyFrameReason:sample?.reason??null}));await capture.close();
});


test('the actual production script keeps secure-input fast and available even when optional IOKit fails',()=>{
  for(const failImport of [false,true]) {
    const output=[];let reads=0,rootReads=0;
    const $=Object.assign(value=>({dataUsingEncoding:()=>Buffer.from(value)}),{
      NSUTF8StringEncoding:4,
      NSFileHandle:{fileHandleWithStandardInput:{readDataOfLength(){return {length:reads++===0?1:0};}},
        fileHandleWithStandardOutput:{writeData:value=>output.push(value.toString())}},
      IsSecureEventInputEnabled:()=>1,
      IORegistryGetRootEntry(){rootReads++;throw Error('unavailable');},
    });
    const ObjC={import(name){if(failImport && name==='IOKit')throw Error('unavailable');},bindFunction(){},unwrap:object=>object.value};
    const context=vm.createContext({$,ObjC});vm.runInContext(macProtectionScript,context);vm.runInContext('run()',context);
    assert.deepEqual(output,['1']);assert.equal(rootReads,0);
  }
});

test('real Foundation CF objects reject numeric or string substitutes for lock and console booleans',{skip:process.platform!=='darwin'},async()=>{
  const fixture=`
ObjC.import('Foundation');ObjC.import('CoreFoundation');var consoleAvailable=false;
${consoleLockDetector}
function run() {
  var own=567,passed=0;
  function flag(v){return $.NSNumber.numberWithBool(v);}
  function num(v){return $.NSNumber.numberWithInt(v);}
  function row(uid,on,done,locked){
    var d=$.NSMutableDictionary.alloc.init;
    [['kCGSSessionUserIDKey',uid],['kCGSSessionOnConsoleKey',on],['kCGSessionLoginDoneKey',done],['CGSSessionScreenIsLocked',locked]].forEach(function(v){if(v[1]!==undefined)d.setObjectForKey(v[1],$(v[0]));});
    return d;
  }
  function yes(){return row(num(own),flag(true),flag(true),flag(true));}
  function rows(){var a=$.NSMutableArray.alloc.init;Array.prototype.forEach.call(arguments,function(v){a.addObject(v);});return a;}
  function check(value,expected){if(confirmedLockFromRows(value,own)!==expected)throw Error('CF fixture failed');passed++;}
  check(rows(yes()),true);
  check(rows(row(num(999),flag(false),flag(true),flag(true)),yes()),true);
  check(rows(row(num(999),flag(true),flag(true),flag(true))),false);
  check(rows(yes(),row(num(999),flag(true),flag(true),flag(true))),false);
  check(rows(row(num(own),flag(false),flag(true),flag(true))),false);
  check(rows(row(num(own),flag(true),flag(true),flag(false))),false);
  check(rows(row(num(own),flag(true),flag(false),flag(true))),false);
  check(rows(row(num(own),flag(true),flag(true))),false);
  check(rows(row(num(own),flag(true),flag(true),num(1))),false);
  check(rows(row(num(own),flag(true),flag(true),$('true'))),false);
  check(rows(yes(),row(num(999),undefined,flag(true),flag(true))),false);
  check(rows(row(flag(true),flag(true),flag(true),flag(true))),false);
  check(rows(row($('567'),flag(true),flag(true),flag(true))),false);
  check($('unavailable'),false);check(rows(),false);check(rows($('bad')),false);
  return JSON.stringify({passed:passed});
}`;
  const {stdout}=await promisify(execFile)('/usr/bin/osascript',['-l','JavaScript','-e',fixture],{timeout:5000,maxBuffer:10_000});
  assert.deepEqual(JSON.parse(stdout),{passed:16});
});
