import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WindowText } from '../foreground-mac/document-reader.ts';
import {ocrJpeg} from './ocr-image.ts';

const script = fileURLToPath(new URL('./windows-ocr.ps1', import.meta.url));
let command: Promise<string> | undefined;

/** Validate the native layout before it can corroborate material or privacy decisions. */
export function windowsTextLayout(value: unknown): WindowText | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as WindowText;
  if (!Number.isInteger(row.width) || !Number.isInteger(row.height) || row.width < 1 || row.height < 1 ||
      row.width > 8192 || row.height > 8192 || !Array.isArray(row.boxes) || row.boxes.length > 100) return;
  const boxes: WindowText['boxes'] = [];
  for (const box of row.boxes) {
    if (!box || typeof box.text !== 'string' || !box.text.trim() || box.text.length > 240 ||
        /[\p{Cc}\p{Zl}\p{Zp}]/u.test(box.text) ||
        ![box.x,box.y,box.width,box.height].every(n => typeof n === 'number' && Number.isFinite(n)) ||
        box.x < 0 || box.width! <= 0 || box.height <= 0 || box.x + box.width! > row.width + 1 ||
        box.y - box.height / 2 < -1 || box.y + box.height / 2 > row.height + 1) return;
    // Copy only native text and geometry. Native output cannot assert provenance flags.
    boxes.push({text:box.text,x:box.x,y:box.y,width:box.width,height:box.height});
  }
  return {width:row.width,height:row.height,boxes};
}

type NativeTiming = {startupMs:number; recognitionMs:number};
type NativeText = ({kind:'content'; layout:WindowText} | {kind:'unavailable';reason:'api'|'language'|'blocked'|'failure';stage?:string}) & {timing?:NativeTiming};
type Budgets = {startupMs:number; recognitionMs:number};

// Starting the CLR/WinRT host has a separate, abortable cold-start ceiling.
// Ready hosts proceed immediately; only the post-handshake limit sees pixels.
export const NATIVE_OCR_BUDGETS:Budgets={startupMs:20_000,recognitionMs:5500};

/** Policy/capability handshake precedes all image transmission. */
export function connectWindowsOcr(child:ChildProcessWithoutNullStreams,image:string,signal:AbortSignal|undefined,
  budgets:Budgets):Promise<NativeText> {
  const jpeg=ocrJpeg(image);
  return new Promise(resolve=>{
    const at=Date.now();let readyAt=0,done=false,buffer='',size=0;
    let timer:ReturnType<typeof setTimeout>;
    function finish(result:NativeText) {
      if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      child.stdin.destroy();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      resolve({...result,timing:{startupMs:(readyAt||Date.now())-at,recognitionMs:readyAt?Date.now()-readyAt:0}});
    }
    const failure=(stage:string)=>finish({kind:'unavailable',reason:'failure',stage});
    const abort=()=>failure('cancelled');
    timer=setTimeout(()=>failure('startup-timeout'),budgets.startupMs);
    signal?.addEventListener('abort',abort,{once:true});
    child.stdout.setEncoding('utf8');child.stderr.resume();
    child.stdout.on('data',(chunk:string)=>{
      if(done)return;size+=Buffer.byteLength(chunk);buffer+=chunk;
      if(size>120_000)return failure('protocol');
      let end;
      while(!done&&(end=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
        try {
          const output=JSON.parse(line);
          if(!readyAt&&output?.type==='ready'&&Object.keys(output).length===1) {
            if(!jpeg)return failure('input');
            readyAt=Date.now();clearTimeout(timer);
            timer=setTimeout(()=>failure('recognition-timeout'),budgets.recognitionMs);
            child.stdin.end(image.slice(image.indexOf(',')+1));
          } else if(output&&['api','language','blocked','failure'].includes(output.unavailable)) {
            finish({kind:'unavailable',reason:output.unavailable,...(typeof output.stage==='string'?{stage:output.stage}:{})});
          } else {
            const layout=windowsTextLayout(output);
            if(!readyAt||!jpeg||!layout||layout.width!==jpeg.width||layout.height!==jpeg.height)return failure('protocol');
            finish({kind:'content',layout});
          }
        } catch {failure('protocol');}
      }
    });
    child.stdin.on('error',()=>failure('connection'));
    child.once('error',()=>failure('launch'));
    child.once('close',()=>failure(readyAt?'recognition-closed':'startup-closed'));
    if(signal?.aborted)abort();
    if(!jpeg)failure('input');
  });
}

/** Native capability diagnostics contain no captured text or error details. */
export async function nativeWindowsText(image:string,signal?:AbortSignal):Promise<NativeText> {
  const jpeg=ocrJpeg(image);
  if (process.platform !== 'win32' || signal?.aborted || !jpeg) return {kind:'unavailable',reason:'failure'};
  let source: string;
  try { source = await (command ??= readFile(script, 'utf8')); } catch { command = undefined; return {kind:'unavailable',reason:'failure'}; }
  if (signal?.aborted) return {kind:'unavailable',reason:'failure'};
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if(signal?.aborted)return {kind:'unavailable',reason:'failure'};
  // No policy overrides, elevation, alternate interpreter, profiles or raw diagnostic logs.
  const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{windowsHide:true,stdio:'pipe'});
  return connectWindowsOcr(child,image,signal,NATIVE_OCR_BUDGETS);
}

/** Only an absent native API/language permits the bundled, fully offline reader. */
export async function recognizeWindowsText(image:string,signal?:AbortSignal,
  offline?: (image:string,signal?:AbortSignal)=>Promise<WindowText|undefined>):Promise<WindowText|undefined> {
  const native=await nativeWindowsText(image,signal);
  return windowsTextWithFallback(native,image,signal,offline);
}

export async function windowsTextWithFallback(native:NativeText,image:string,signal?:AbortSignal,
  offline: (image:string,signal?:AbortSignal)=>Promise<WindowText|undefined> = async (image,signal) =>
    (await import('./offline-ocr.ts')).recognizeOfflineText(image,signal)):Promise<WindowText|undefined> {
  if(signal?.aborted)return;
  if(native.kind==='content')return native.layout;
  if(native.reason==='api'||native.reason==='language')return offline(image,signal);
}
