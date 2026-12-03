import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, lstat, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MAX_CODEX_HANDOFF_BODY_BYTES as MAX_BYTES } from '../../contracts/codex-handoff-limits.ts';
import { checkPrivateRequest, privateJson } from './checkpoint-http.ts';
import { CodexReviewError } from './codex-review.ts';
import { checkWritePolicy, readUpdateBody, WriteRequestError } from './write-policy.ts';

const exec = promisify(execFile);
const TTL_MS = 30 * 60_000;
const OWNER_FILE='.focusdesk-handoff-owner.json';
const owner=()=>process.getuid?.().toString()??os.userInfo().username;
const notFound = () => new CodexReviewError(404, 'HANDOFF_NOT_FOUND', '这次交接已撤销或过期，请重新准备。');
const changed = () => new CodexReviewError(409, 'HANDOFF_CHANGED', '交接文件发生了意外变化，请重新创建。');

async function privateDirectory(dir:string) {
  if (process.platform !== 'win32') { await chmod(dir, 0o700); return; }
  // chmod does not set Windows access-control lists. Restrict the otherwise empty
  // directory before putting selected records in it; descendants inherit this ACL.
  const {stdout} = await exec('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {timeout:5000, windowsHide:true});
  const sid = stdout.match(/S-1-\d+(?:-\d+)+/)?.[0];
  if (!sid) throw new Error('Cannot identify Windows user');
  await exec('icacls.exe', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`], {timeout:5000, windowsHide:true});
}

export type WorkspaceOptions = {tempRoot?:string; ttlMs?:number; maxEntries?:number; now?:()=>number; signal?:AbortSignal};

type WorkspaceDefinition<Input, Ready> = {
  kind: 'review' | 'lookup';
  maxBytes: number;
  output: string;
  prepare: (value:unknown) => {input:Input; files:Record<string,string>};
  prompt: (input:Input) => string;
  result: (input:Input, value:unknown) => Ready;
};

export function createCodexWorkspace<Input, Ready>(definition:WorkspaceDefinition<Input, Ready>, options:WorkspaceOptions = {}) {
  const scope = definition.kind === 'review'
    ? { root:'focusdesk-codex-handoffs-', folder:'day-', application:'focusdesk-codex-handoff' }
    : { root:'focusdesk-tool-lookups-', folder:'question-', application:'focusdesk-tool-lookup' };
  type Entry = {dir:string; input:Input; expiresAt:number; ino:number; dev:number};
  const entries = new Map<string, Entry>();
  function location(entry:Entry) {
    return 'codex://new?' + new URLSearchParams({path:entry.dir, prompt:definition.prompt(entry.input)});
  }
  const now = options.now ?? Date.now;
  const ttl = Math.max(1, Math.min(options.ttlMs ?? TTL_MS, TTL_MS));
  const maximum = Math.max(1, Math.min(options.maxEntries ?? 8, 8));
  const tempRoot=options.tempRoot??os.tmpdir();
  let root:string|undefined, closed=false, queue:Promise<unknown>=Promise.resolve();
  function serial<T>(task:()=>Promise<T>):Promise<T> {
    const next=queue.then(task); queue=next.catch(()=>{}); return next;
  }
  async function remove(id:string) {
    const entry=entries.get(id); entries.delete(id);
    if(entry) await rm(entry.dir,{recursive:true,force:true});
  }
  async function prune() {
    for(const [id,entry] of entries) if(now()>=entry.expiresAt) await remove(id);
  }
  async function cleanExpiredRoots() {
    // Crash recovery touches only strictly named, private, same-owner directories
    // with this application's bounded ownership marker; no review files are read.
    for(const name of await readdir(tempRoot)) {
      if(!name.startsWith(scope.root) || !/^[A-Za-z0-9]{6}$/.test(name.slice(scope.root.length)))continue;
      const candidate=path.join(tempRoot,name);
      if(root && await realpath(candidate).catch(()=>null)===root)continue;
      const info=await lstat(candidate).catch(()=>null);
      if(!info?.isDirectory() || info.isSymbolicLink() || (process.getuid && (info.uid!==process.getuid() || (info.mode&0o077)!==0)))continue;
      let marker;
      try {
        const markerPath=path.join(candidate,OWNER_FILE),before=await lstat(markerPath);
        if(!before.isFile() || before.isSymbolicLink() || before.nlink!==1 || before.size>1024)continue;
        marker=await open(markerPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
        const details=await marker.stat();
        if(!details.isFile() || details.nlink!==1 || details.size>1024 || details.ino!==before.ino || details.dev!==before.dev)continue;
        const bytes=Buffer.alloc(1025),{bytesRead}=await marker.read(bytes,0,bytes.length,0);
        const value=JSON.parse(bytes.subarray(0,bytesRead).toString('utf8'));
        if(value.application!==scope.application || value.version!==1 || value.owner!==owner() ||
          !Number.isSafeInteger(value.expiresAt) || value.expiresAt>now())continue;
        await marker.close();marker=undefined;
        await rm(candidate,{recursive:true,force:true});
      } catch { /* Unknown or changed paths are never cleanup candidates. */ }
      finally {await marker?.close();}
    }
  }
  async function marker(expiresAt:number) {
    const file=await open(path.join(root!,OWNER_FILE),constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|(constants.O_NOFOLLOW??0),0o600);
    try {await file.writeFile(JSON.stringify({application:scope.application,version:1,owner:owner(),expiresAt}));} finally {await file.close();}
  }
  // Old roots can outlive a crashed Hub for at most one TTL after the next start.
  // The frequent expiry check only touches this instance's in-memory entries.
  const recovery=setTimeout(()=>{void serial(cleanExpiredRoots).catch(()=>{});},ttl);
  recovery.unref();
  const timer=setInterval(()=>{if(entries.size)void serial(prune).catch(()=>{});},Math.min(ttl,30_000));
  timer.unref();
  async function close() {
    closed=true; clearInterval(timer); clearTimeout(recovery); options.signal?.removeEventListener('abort',onAbort);
    await serial(async()=>{entries.clear(); if(root)await rm(root,{recursive:true,force:true});});
  }
  const onAbort=()=>{void close().catch(()=>{});}; options.signal?.addEventListener('abort',onAbort,{once:true});
  async function lookup(id:unknown) {
    if(closed || typeof id!=='string' || !/^[a-f0-9]{48}$/.test(id)) throw notFound();
    await prune(); const entry=entries.get(id); if(!entry)throw notFound();
    const info=await lstat(entry.dir).catch(()=>null);
    if(!info || !info.isDirectory() || info.isSymbolicLink() || info.ino!==entry.ino || info.dev!==entry.dev || await realpath(entry.dir)!==entry.dir)throw changed();
    return entry;
  }
  return {
    create(value:unknown) {
      const {input, files} = definition.prepare(value);
      return serial(async()=>{
        if(closed || options.signal?.aborted)throw new CodexReviewError(503,'HANDOFF_CLOSED','交接已关闭，请重新打开面板。');
        await prune();
        if(entries.size>=maximum)throw new CodexReviewError(429,'HANDOFF_LIMIT','待处理交接过多，请先撤销一份。');
        if(!root) {
          await cleanExpiredRoots();
          root=await realpath(await mkdtemp(path.join(tempRoot,scope.root)));
          try {await privateDirectory(root);} catch(error) {await rm(root,{recursive:true,force:true});root=undefined;throw error;}
        }
        await marker(Math.max(now()+ttl,...[...entries.values()].map(entry=>entry.expiresAt)));
        const id=randomBytes(24).toString('hex');
        const dir=await mkdtemp(path.join(root,scope.folder));
        try {
          await chmod(dir,0o700);
          for (const [name, contents] of Object.entries(files)) {
            await writeFile(path.join(dir,name),contents,{mode:0o600,flag:'wx'});
          }
          const info=await lstat(dir);
          const entry={dir,input,expiresAt:now()+ttl,ino:info.ino,dev:info.dev};
          entries.set(id,entry);
          return {id,url:location(entry),expiresAt:new Date(entry.expiresAt).toISOString()};
        } catch(error) {await rm(dir,{recursive:true,force:true});throw error;}
      });
    },
    read(id:unknown) { return serial(async()=>{
      const entry=await lookup(id), reportPath=path.join(entry.dir,definition.output);
      const info=await lstat(reportPath).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error;});
      if(!info)return {state:'pending' as const,url:location(entry),expiresAt:new Date(entry.expiresAt).toISOString()};
      if(!info.isFile() || info.isSymbolicLink() || info.nlink!==1 || info.size>definition.maxBytes)throw changed();
      let file;
      try {
        file=await open(reportPath,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
        const actual=await file.stat();
        if(!actual.isFile() || actual.nlink!==1 || actual.ino!==info.ino || actual.dev!==info.dev || actual.size>definition.maxBytes)throw changed();
        const current=await lstat(reportPath);
        if(!current.isFile() || current.isSymbolicLink() || current.ino!==actual.ino || current.dev!==actual.dev)throw changed();
        // Bounded read remains bounded if the producer appends after stat().
        const bytes=Buffer.alloc(definition.maxBytes+1);const {bytesRead}=await file.read(bytes,0,bytes.length,0);
        if(bytesRead>definition.maxBytes)throw changed();
        await file.chmod(0o600);
        let value:unknown;
        try {value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytesRead)));}
        catch {throw new CodexReviewError(502,'INVALID_REPORT','Codex 尚未写好有效报告，请稍后再检查。');}
        return definition.result(entry.input,value);
      } finally {await file?.close();}
    }); },
    revoke(id:unknown) { return serial(async()=>{await lookup(id);await remove(id as string);return {state:'revoked' as const};}); },
    close,
  };
}

type WorkspaceStore = {
  create(input:unknown): Promise<unknown>;
  read(id:unknown): Promise<unknown>;
  revoke(id:unknown): Promise<unknown>;
};

export function codexWorkspaceHttp(store:WorkspaceStore, maxRequestBytes=MAX_BYTES) {
  return async(request:IncomingMessage,response:ServerResponse)=>{
    try {
      checkPrivateRequest(request);
      const origin=request.headers.origin;
      if(origin!==`http://${request.headers.host}` && !(request.method==='GET' && !origin && request.headers['sec-fetch-site']==='same-origin'))
        throw new WriteRequestError(403,'LOCAL_ONLY','请在本机 FocusDesk 面板打开。');
      if(request.method==='POST') {
        checkWritePolicy(request.socket.remoteAddress,request.headers.host,origin,request.headers['content-type']);
        let input:unknown;
        try {input=JSON.parse(await readUpdateBody(request,8000,maxRequestBytes));}
        catch(error) {if(error instanceof WriteRequestError)throw error;throw new CodexReviewError(400,'INVALID_JSON','请求格式无效。');}
        privateJson(response,201,await store.create(input));return;
      }
      const id=new URL(request.url!,'http://localhost').searchParams.get('id');
      if(request.method==='GET') {privateJson(response,200,await store.read(id));return;}
      if(request.method==='DELETE') {
        checkWritePolicy(request.socket.remoteAddress,request.headers.host,origin,request.headers['content-type']);
        privateJson(response,200,await store.revoke(id));return;
      }
      response.setHeader('Allow','POST, GET, DELETE');privateJson(response,405,{error:'不支持此交接操作。'});
    } catch(error) {
      if(error instanceof CodexReviewError || error instanceof WriteRequestError)privateJson(response,error.status,{error:error.message,code:error.code});
      else privateJson(response,503,{error:'本机 Codex 交接暂时不可用，请重试。',code:'HANDOFF_UNAVAILABLE'});
    }
  };
}
