// Disposable, local-only OCR. The only input is an already captured JPEG on stdin.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {ocrJpeg} from './ocr-image.ts';

globalThis.fetch=async()=>{throw Error('Offline OCR cannot access the network');};
const required=['tesseract-core-lstm.cjs','tesseract-core-lstm.wasm','eng.traineddata','chi_sim.traineddata'];
let stage='input';
try {
  const chunks=[];let size=0;
  for await(const chunk of process.stdin) {
    size+=chunk.length;if(size>1_048_576)throw Error();chunks.push(chunk);
  }
  const image=ocrJpeg('data:image/jpeg;base64,'+Buffer.concat(chunks).toString('base64'));
  if(!image)throw Error();
  const directory=process.argv[2];
  stage='manifest';
  const manifest=JSON.parse(await readFile(path.join(directory,'manifest.json'),'utf8'));
  if(manifest.format!==1||manifest.engine!=='tesseract.js-core'||manifest.version!=='6.0.0'||
      !Array.isArray(manifest.files))throw Error();
  const files=new Map();
  for(const name of required) {
    const entries=manifest.files.filter(row=>row.path===name);
    if(entries.length!==1||!Number.isInteger(entries[0].bytes)||entries[0].bytes<1||entries[0].bytes>8_388_608)throw Error();
    const bytes=await readFile(path.join(directory,name));
    if(bytes.length!==entries[0].bytes||createHash('sha256').update(bytes).digest('hex')!==entries[0].sha256)throw Error();
    files.set(name,bytes);
  }
  stage='engine';
  const core=createRequire(import.meta.url)(path.join(directory,required[0]));
  const module=await core({wasmBinary:files.get(required[1]),print(){},printErr(){},
    locateFile(name){if(name===required[1])return path.join(directory,name);throw Error('Unexpected external asset request');}});
  module.FS.writeFile('/eng.traineddata',files.get('eng.traineddata'));
  module.FS.writeFile('/chi_sim.traineddata',files.get('chi_sim.traineddata'));
  module.FS.writeFile('/input',image.bytes);
  const api=new module.TessBaseAPI();
  stage='language';
  if(api.Init(null,'eng+chi_sim',1)!==0)throw Error();
  api.SetVariable('tessedit_pageseg_mode','3');
  stage='decode';
  if(api.SetImageFile(1,0)!==0)throw Error();
  stage='recognize';
  api.Recognize(null);
  const tsv=api.GetTSVText();
  if(typeof tsv!=='string'||tsv.length>120_000)throw Error();
  const lines=new Map();
  stage='layout';
  for(const row of tsv.split('\n').slice(1)) {
    const fields=row.split('\t');
    if(fields[0]!=='5'||!fields[11]?.trim())continue;
    const [x,y,width,height]=fields.slice(6,10).map(Number),text=fields.slice(11).join('\t').trim();
    const key=fields.slice(1,5).join('/');
    if(!lines.has(key))lines.set(key,[]);
    lines.get(key).push({x,y,width,height,text});
  }
  if(lines.size>100)throw Error();
  const boxes=[...lines.values()].map(words=>{
    const x=Math.min(...words.map(w=>w.x)),top=Math.min(...words.map(w=>w.y));
    const right=Math.max(...words.map(w=>w.x+w.width)),bottom=Math.max(...words.map(w=>w.y+w.height));
    // Suppress artificial spaces between individual Chinese character words only.
    const text=words.map(w=>w.text).join(' ').replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,'');
    if(text.length>240)throw Error();
    return {text,x,y:(top+bottom)/2,width:right-x,height:bottom-top};
  });
  api.End();module.destroy(api);
  process.stdout.write(JSON.stringify({width:image.width,height:image.height,boxes}));
} catch {
  // Do not log source text, window titles, or native decoder/model diagnostics.
  process.stdout.write(JSON.stringify({unavailable:'failure',stage}));
}
