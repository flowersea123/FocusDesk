import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { windowsTextLayout, recognizeWindowsText } from '../src/foreground-platform/windows-text.ts';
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

test('built-in Windows OCR reads a generated image without desktop sampling or a model', {skip:process.platform!=='win32',timeout:20_000}, async () => {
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
  const text = await recognizeWindowsText('data:image/jpeg;base64,'+stdout.trim(),new AbortController().signal);
  assert.ok(text,'Requires an installed Windows user OCR language; no desktop or external OCR fallback');
  assert.equal(text.width,1000);assert.equal(text.height,300);
  assert.match(text.boxes.map(box=>box.text).join(' '),/Coastal sensor calibration/iu);
  assert.ok(text.boxes.every(box=>box.y-box.height/2>=0&&box.y+box.height/2<=300));
});
