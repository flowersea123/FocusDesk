import {createHash,randomUUID} from 'node:crypto';
import {chmod,mkdir,open,readFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {validCalendarDay} from '../../contracts/calendar.ts';
import {DayModelError} from './day-assistant-model.ts';
import type {DayConversation} from '../../contracts/day-model-provider.ts';

function valid(value:unknown,date:string):value is DayConversation {
  const input=value as DayConversation;
  return Boolean(input && typeof input.version==='string' && input.version.length<=100 && typeof input.draft==='string' && input.draft.length<=4000 &&
    (input.pendingQuestion===undefined || (typeof input.pendingQuestion==='string' && input.pendingQuestion.length<=4000)) &&
    Array.isArray(input.exchanges) && input.exchanges.length<=100 && Array.isArray(input.expanded) && input.expanded.length<=500 && input.expanded.every(id=>typeof id==='string' && id.length<=300) &&
    input.exchanges.every(e=>e && typeof e.question==='string' && e.question.length<=4000 && e.answer?.date===date && Array.isArray(e.answer.paragraphs) && e.answer.paragraphs.every(p=>p && typeof p.text==='string' && Array.isArray(p.sourceIds) && p.sourceIds.every(id=>typeof id==='string')) &&
      Array.isArray(e.answer.sources) && e.answer.sources.every(source=>source && typeof source.id==='string' && typeof source.source==='string' && typeof source.text==='string')));
}

/** One private file per date and opaque recipient. The old shared file is read only for lazy migration. */
export function createDayConversations(dataPath:string) {
  const directory=dataPath+'.day-conversations';
  const legacy=dataPath+'.day-conversations.json';
  const queues=new Map<string,Promise<void>>();
  function identity(date:string,scope:string) {
    if (!validCalendarDay(date)||typeof scope!=='string'||!scope||scope.length>100) throw new DayModelError(400,'请选择有效日期和接收者。');
    const key=JSON.stringify([date,scope]);
    return {key,file:join(directory,date+'-'+createHash('sha256').update(key).digest('hex')+'.json')};
  }
  function serial<T>(key:string,run:()=>Promise<T>):Promise<T> {
    const operation=(queues.get(key) ?? Promise.resolve()).then(run);
    const settled=operation.then(()=>{},()=>{});queues.set(key,settled);
    void settled.then(()=>{if(queues.get(key)===settled)queues.delete(key);});
    return operation;
  }
  async function persist(file:string,value:DayConversation) {
    const temp=file+'.'+randomUUID()+'.tmp';
    try {
      await mkdir(directory,{recursive:true,mode:0o700});
      if(process.platform!=='win32')await chmod(directory,0o700);
      const handle=await open(temp,'wx',0o600);
      try {await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
      await rename(temp,file);
    } catch {throw new DayModelError(503,'本机对话未能保存，请保留此窗口后重试。');}
    finally {await rm(temp,{force:true}).catch(()=>{});}
  }
  async function load(date:string,key:string,file:string):Promise<DayConversation> {
    try {
      const value=JSON.parse(await readFile(file,'utf8'));
      if(!valid(value,date))throw Error('invalid');
      return value;
    } catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new DayModelError(503,'本机对话暂时无法读取，已阻止覆盖原记录。');}
    let value:DayConversation={version:'initial',draft:'',exchanges:[],expanded:[]};
    try {
      const old=JSON.parse(await readFile(legacy,'utf8'));
      if(!old||typeof old!=='object'||Array.isArray(old)||(old[key]!==undefined&&!valid(old[key],date)))throw Error('invalid');
      if(old[key]!==undefined)value=old[key];
    } catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new DayModelError(503,'旧版本机对话暂时无法读取，已阻止覆盖原记录。');}
    // Preserve the old version and original file; later edits touch only this recipient/day.
    await persist(file,value);return value;
  }
  async function read(date:string,scope:string) {
    const {key,file}=identity(date,scope);return serial(key,()=>load(date,key,file));
  }
  async function update(date:string,scope:string,input:DayConversation,recover=false) {
    const {key,file}=identity(date,scope);
    return serial(key,async()=>{
      if(!valid(input,date))throw new DayModelError(400,'对话记录格式无效，原记录未被覆盖。');
      const previous=await load(date,key,file);
      if(!recover && input.version!==previous.version)throw new DayModelError(409,'此日期的对话已在其他窗口更新。本窗口草稿仍保留，请重新读取后核对。');
      const known=new Set(previous.exchanges.map(item=>JSON.stringify(item)));
      const pendingQuestion=recover ? input.pendingQuestion ?? previous.pendingQuestion : input.pendingQuestion;
      const next={version:randomUUID(),draft:input.draft,...(pendingQuestion?{pendingQuestion}:{}),exchanges:recover ? [...previous.exchanges,...input.exchanges.filter(item=>!known.has(JSON.stringify(item)))].slice(-100) : input.exchanges,expanded:recover?[]:input.expanded};
      await persist(file,next);return next;
    });
  }
  return {read,update,recover:(date:string,scope:string,input:DayConversation)=>update(date,scope,input,true)};
}
