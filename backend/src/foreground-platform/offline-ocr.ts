import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import type {WindowText} from '../foreground-mac/document-reader.ts';
import {ocrJpeg} from './ocr-image.ts';
import {windowsTextLayout} from './windows-text.ts';

const worker=fileURLToPath(new URL('./offline-ocr-worker.mjs',import.meta.url));
const bundled=fileURLToPath(new URL('../../assets/windows-ocr/',import.meta.url));
let active=false;

/** Isolated scalar WASM with prebundled models; no runtime acquisition or image files. */
export function recognizeOfflineText(image:string,signal?:AbortSignal,assetDirectory=bundled):Promise<WindowText|undefined> {
  const jpeg=ocrJpeg(image);
  if(active||signal?.aborted||!jpeg)return Promise.resolve(undefined);
  active=true;
  return new Promise(resolve=>{
    const child=execFile(process.execPath,['--max-old-space-size=192','--max-semi-space-size=8',
      '--wasm-max-mem-pages=4096',worker,path.resolve(assetDirectory)],{
      signal,timeout:8000,killSignal:'SIGKILL',maxBuffer:120_000,windowsHide:true,
    },(error,stdout)=>{
      active=false;
      if(error||signal?.aborted)return resolve(undefined);
      try {
        const result=windowsTextLayout(JSON.parse(stdout));
        resolve(result?.width===jpeg.width&&result.height===jpeg.height?result:undefined);
      } catch {resolve(undefined);}
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(jpeg.bytes);
  });
}
