import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import { windowsTextLayout, recognizeWindowsText, nativeWindowsText, windowsTextWithFallback } from '../src/foreground-platform/windows-text.ts';
import {recognizeOfflineText} from '../src/foreground-platform/offline-ocr.ts';
import {ocrJpeg} from '../src/foreground-platform/ocr-image.ts';
import { cropFromText } from '../src/visible-lesson.ts';
import { createScreenObservationService } from '../src/screen-observation.ts';
import { createDocumentReader } from '../src/foreground-mac/document-reader.ts';
import { isVisibleDocumentApp, visibleDocumentFromText } from '../src/foreground-mac/visible-document.ts';

// Browser-encoded two-pixel JPEG; OCR is supplied independently by the fixture below.
const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ+AD//Z';
const box = (text,x,y,width,height) => ({text,x,y,width,height});
const layout = {width:1000,height:700,boxes:[
  box('An unfamiliar viewer',20,30,190,18),
  box('Shoreline measurements',90,170,420,34),
  box('The reference marker remains above the highest water line.',90,245,440,24),
  box('A second observer records the distance from the fixed marker.',90,295,460,25),
]};
const assets=path.resolve(process.env.FOCUSDESK_TEST_OCR_ASSETS||fileURLToPath(new URL('../../.cache/m1-toolchain/windows-ocr/assets/',import.meta.url)));
let hasAssets=false;try {await access(path.join(assets,'manifest.json'));hasAssets=true;}catch{}
const bilingualImage=async()=>'data:image/jpeg;base64,'+(await readFile(new URL('./fixtures/windows-ocr/bilingual.jpg',import.meta.url))).toString('base64');

test('only a missing native API or language permits offline fallback; denials and failures never retry pixels',async()=>{
  const calls=[];
  const offline=async(image,signal)=>{calls.push(image);return layout;};
  for(const reason of ['api','language'])assert.equal(await windowsTextWithFallback({kind:'unavailable',reason},image,undefined,offline),layout);
  for(const reason of ['blocked','failure'])assert.equal(await windowsTextWithFallback({kind:'unavailable',reason},image,undefined,offline),undefined);
  assert.equal(await windowsTextWithFallback({kind:'content',layout},image,undefined,offline),layout);
  const stopped=new AbortController();stopped.abort();
  assert.equal(await windowsTextWithFallback({kind:'unavailable',reason:'language'},image,stopped.signal,offline),undefined);
  assert.equal(calls.length,2);assert.ok(calls.every(value=>value===image));
});

test('JPEG limits reject malformed data and oversized decoder allocations before native or offline OCR',async()=>{
  assert.equal(ocrJpeg(image)?.width,2);
  assert.equal(ocrJpeg('data:image/jpeg;base64,/9j/2Q=='),undefined);
  const bytes=Buffer.from(image.split(',')[1],'base64');
  const frame=bytes.indexOf(Buffer.from([0xff,0xc0]));bytes.writeUInt16BE(16000,frame+5);
  assert.equal(ocrJpeg('data:image/jpeg;base64,'+bytes.toString('base64')),undefined);
  assert.equal(await recognizeOfflineText('data:image/jpeg;base64,'+bytes.toString('base64')),undefined);
});

test('actual bundled scalar OCR reads English and Chinese offline and retains original JPEG geometry',{
  skip:!hasAssets&&process.platform!=='win32',timeout:20_000,
},async t=>{
  assert.ok(hasAssets,'Release testing requires preacquired OCR assets; no runtime downloads');
  const at=Date.now(),result=await recognizeOfflineText(await bilingualImage(),undefined,assets);
  assert.ok(result,'Bundled genuine scalar LSTM OCR must read the test JPEG');
  assert.equal(result.width,1200);assert.equal(result.height,700);
  const text=result.boxes.map(box=>box.text).join('\n');
  assert.match(text,/Coastal sensor calibration/u);
  assert.match(text,/海岸传感器校准记录/u);
  assert.match(text,/记录之前需要检查仪器的固定位置/u);
  assert.ok(result.boxes.every(box=>box.x>=0&&box.x+box.width<=1200&&box.y-box.height/2>=0&&box.y+box.height/2<=700));
  t.diagnostic(JSON.stringify({engine:'official scalar LSTM',languages:['eng','chi_sim'],elapsedMs:Date.now()-at,lines:result.boxes.length}));
});

test('offline OCR cancels, works from installed layout, and rejects modified bundled code before loading it',{
  skip:!hasAssets&&process.platform!=='win32',timeout:20_000,
},async t=>{
  const input=await bilingualImage(),stop=new AbortController(),at=Date.now();
  const pending=recognizeOfflineText(input,stop.signal,assets);setTimeout(()=>stop.abort(),20);
  assert.equal(await pending,undefined);assert.ok(Date.now()-at<1500);
  const temporary=await mkdtemp(path.join(tmpdir(),'focusdesk-ocr-assets-'));
  t.after(()=>rm(temporary,{recursive:true,force:true}));
  const installedAssets=path.join(temporary,'backend/assets/windows-ocr'),installedSource=path.join(temporary,'backend/src/foreground-platform');
  await mkdir(installedSource,{recursive:true});await mkdir(path.dirname(installedAssets),{recursive:true});
  await cp(assets,installedAssets,{recursive:true});
  for(const file of ['offline-ocr.ts','offline-ocr-worker.mjs','windows-text.ts','ocr-image.ts'])
    await cp(new URL('../src/foreground-platform/'+file,import.meta.url),path.join(installedSource,file));
  await writeFile(path.join(temporary,'backend/package.json'),'{"type":"module"}');
  const installed=await import((await import('node:url')).pathToFileURL(path.join(installedSource,'offline-ocr.ts')).href);
  const result=await installed.recognizeOfflineText(input);
  assert.ok(result);assert.match(result.boxes.map(box=>box.text).join(' '),/海岸传感器校准记录/u);
  await writeFile(path.join(installedAssets,'tesseract-core-lstm.cjs'),'throw Error("modified code must not load");');
  assert.equal(await installed.recognizeOfflineText(input),undefined);
});

test('actual offline OCR of a credential marker blocks the complete image before model inference',{
  skip:!hasAssets&&process.platform!=='win32',timeout:20_000,
},async()=>{
  const input='data:image/jpeg;base64,'+(await readFile(new URL('./fixtures/windows-ocr/sensitive.jpg',import.meta.url))).toString('base64');
  const result=await recognizeOfflineText(input,undefined,assets);
  assert.ok(result);assert.match(result.boxes.map(box=>box.text).join(' '),/Password\s*:/iu);
  let calls=0;
  const service=createScreenObservationService({getTasks:async()=>[],readCrop:async()=>cropFromText(result,'msedge'),
    fetcher:async()=>{calls++;throw Error('private captured pixels must never reach a model');}});
  assert.equal(await service.foreground(input,new AbortController().signal,undefined,{appName:'msedge'}),null);
  assert.equal(calls,0);
});

test('Windows OCR center-y geometry retains literal text but rejects invalid/outside-frame layouts', () => {
  assert.deepEqual(windowsTextLayout(layout),layout);
  for (const entry of [null, {}, {...layout,width:0}, {...layout,boxes:Array(101).fill(layout.boxes[0])},
    {...layout,boxes:[{...layout.boxes[0],x:999}]}, {...layout,boxes:[{...layout.boxes[0],y:0}]},
    {...layout,boxes:[{...layout.boxes[0],height:NaN}]}, {...layout,boxes:[{...layout.boxes[0],text:'secret\nline'}]},
    {...layout,boxes:[{...layout.boxes[0],text:'x'.repeat(241)}]}]) assert.equal(windowsTextLayout(entry),undefined);
  const flagged = windowsTextLayout({...layout,boxes:[{...layout.boxes[0],interior:true,parentText:'untrusted',interfaceOnly:true}]});
  assert.deepEqual(flagged.boxes,[layout.boxes[0]]);
});

test('Windows OCR evidence reaches offline observations; sensitive OCR never reaches a model', async () => {
  let current = layout, modelCalls=0;
  const service = createScreenObservationService({getTasks:async()=>[],
    readCrop:async()=>cropFromText(windowsTextLayout(current),'Unknown Viewer'),
    fetcher:async()=>{modelCalls++;throw Error('model must not be required for verified literal prose');}});
  const signal = new AbortController().signal;
  const result = await service.foreground(image,signal,undefined,{appName:'Unknown Viewer'});
  assert.equal(result.activityEvidence.title,'Shoreline measurements');
  assert.deepEqual(result.activityEvidence.visibleLines,layout.boxes.slice(2).map(row=>row.text));
  assert.equal(result.taskId,null);assert.equal(result.progress,null);assert.deepEqual(result.completedParts,[]);
  current = {...layout,boxes:[...layout.boxes,box('Password: do-not-record',50,65,250,18)]};
  assert.equal(await service.foreground(image,signal,undefined,{appName:'Unknown Viewer'}),null);
  assert.equal(modelCalls,0);
});

test('Windows process names preserve native PDF/Word and PowerPoint document parsing', async () => {
  for (const app of ['WINWORD','winword.exe','AcroRd32','Acrobat.exe','SumatraPDF','msedge']) assert.equal(isVisibleDocumentApp(app),true,app);
  const native = {width:1200,height:820,boxes:[
    box('Coastal Sensor Field Notes',230,205,530,32),box('Abstract',230,320,100,22),
    box('Coastal instruments recorded the highest water level during each storm.',230,370,690,17),
    box('The inland stations recorded smaller peaks several hours later.',230,398,650,17),
  ]};
  assert.equal(visibleDocumentFromText(native,'AcroRd32')?.title,'Coastal Sensor Field Notes');
  const read = createDocumentReader(async()=>({width:1000,height:700,boxes:[box('Slide 4 of 12',120,670,130,18)]}));
  const frame = {image:'fixture',app:'POWERPNT',pageTitle:'Coastal Survey.pptx - PowerPoint',pageKey:'slide'};
  assert.deepEqual((await read(frame)).document,{title:'Coastal Survey.pptx',position:{page:4,total:12}});
});

test('native exclusions cover private browsing and FocusDesk reader/report/browser captions', async () => {
  const root = new URL('../src/foreground-platform/',import.meta.url);
  const sensitive = new RegExp((await readFile(new URL('sensitive-pattern.txt',root),'utf8')).trim(),'iu');
  const own = new RegExp((await readFile(new URL('focusdesk-pages.txt',root),'utf8')).trim(),'iu');
  for (const title of ['Vault - 1Password','Browser - InPrivate','Incognito - Chrome','隐私浏览 - Firefox']) assert.equal(sensitive.test(title),true,title);
  for (const title of ['FocusDesk · 今日概览 - Google Chrome','FocusDesk 正在记录前台窗口',
    'Coastal Sensor Field Notes · FocusDesk - Microsoft Edge','每日活动报告 · FocusDesk']) assert.equal(own.test(title),true,title);
  assert.equal(own.test('FocusDesk research notes - Word'),false);
});

test('Windows native capability and installed offline fallback read a generated image without desktop sampling or a model', {skip:process.platform!=='win32',timeout:30_000}, async t => {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const source = `Add-Type -AssemblyName System.Drawing
    $image = New-Object System.Drawing.Bitmap(1000,300)
    $graphics = [System.Drawing.Graphics]::FromImage($image)
    $graphics.Clear([System.Drawing.Color]::White)
    $font = New-Object System.Drawing.Font('Arial',36)
    $graphics.DrawString('Coastal sensor calibration', $font, [System.Drawing.Brushes]::Black, 45, 70)
    $bytes = New-Object System.IO.MemoryStream
    $image.Save($bytes, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    [Console]::Write([Convert]::ToBase64String($bytes.ToArray()))
    $bytes.Dispose(); $font.Dispose(); $graphics.Dispose(); $image.Dispose()`;
  const {stdout} = await promisify(execFile)(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{windowsHide:true,timeout:10_000,maxBuffer:1_400_000});
  const input='data:image/jpeg;base64,'+stdout.trim(),signal=new AbortController().signal;
  const native=await nativeWindowsText(input,signal);
  t.diagnostic(JSON.stringify(native.kind==='content'?{native:'available'}:{native:native.reason,stage:native.stage}));
  const text = await recognizeWindowsText(input,signal,(image,signal)=>recognizeOfflineText(image,signal,assets));
  assert.ok(text,'Windows release must read through native OCR or its installed local bundle, without manual dependencies');
  assert.equal(text.width,1000);assert.equal(text.height,300);
  assert.match(text.boxes.map(box=>box.text).join(' '),/Coastal sensor calibration/iu);
  assert.ok(text.boxes.every(box=>box.y-box.height/2>=0&&box.y+box.height/2<=300));
});
