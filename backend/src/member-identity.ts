import {createHash} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

/** Private, stable user + ChatGPT workspace fingerprint. Never a token or email. */
type ExecutionIdentity={fingerprint:string;workspaceId:string};
export type MemberIdentityProbe = (() => Promise<string|null>) & {executionBinding?:()=>Promise<ExecutionIdentity|null>};
const usable=(value:unknown):value is string=>typeof value==='string' && value.length>0 && value.length<=300 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
function claims(token:unknown):Record<string,unknown>|undefined {
  if(typeof token!=='string' || token.length>32000)return;
  const pieces=token.split('.');
  if(pieces.length!==3 || !/^[A-Za-z0-9_-]+$/u.test(pieces[1]))return;
  try {const value=JSON.parse(Buffer.from(pieces[1],'base64url').toString('utf8'));return value && typeof value==='object' && !Array.isArray(value) ? value : undefined;}catch{return;}
}

/** This is identity extraction from the same trusted local credential file the
 * official CLI uses, not token validation or a token-refresh/login operation. */
function bindingFromAuth(auth:unknown):ExecutionIdentity|null {
  if(!auth || typeof auth!=='object' || Array.isArray(auth))return null;
  const value=auth as Record<string,unknown>;
  if(value.auth_mode!==undefined && value.auth_mode!=='chatgpt' || value.OPENAI_API_KEY)return null;
  const tokens=value.tokens as Record<string,unknown>|undefined;
  if(!tokens || typeof tokens!=='object')return null;
  const decoded=[claims(tokens.id_token),claims(tokens.access_token)].filter((value):value is Record<string,unknown>=>!!value);
  if(!decoded.length)return null;
  const namespaces=decoded.map(c=>c['https://api.openai.com/auth']).filter((n):n is Record<string,unknown>=>!!n && typeof n==='object' && !Array.isArray(n));
  if(new Set(decoded.map(c=>c.sub).filter(usable)).size>1)return null;
  const users=namespaces.map(n=>n.chatgpt_user_id).filter(usable);
  if(!users.length)users.push(...decoded.map(c=>c.sub).filter(usable));
  const workspaces=[tokens.account_id,...namespaces.map(n=>n.chatgpt_account_id)].filter(usable);
  if(!users.length || !workspaces.length || new Set(users).size!==1 || new Set(workspaces).size!==1)return null;
  return {fingerprint:createHash('sha256').update(JSON.stringify(['focusdesk-member-v1',users[0],workspaces[0]])).digest('hex'),workspaceId:workspaces[0]};
}
export function memberIdentityFromAuth(auth:unknown):string|null {return bindingFromAuth(auth)?.fingerprint ?? null;}

export function createMemberIdentityProbe(authPath?:string):MemberIdentityProbe {
  const read=async()=>{
    const filename=authPath ?? join(process.env.CODEX_HOME || join(homedir(),'.codex'),'auth.json');
    try {
      const info=await stat(filename);
      if(!info.isFile() || info.size>1_000_000 || (process.platform!=='win32' &&
          (info.uid!==process.getuid?.() || (info.mode & 0o022)!==0)))return null;
      return bindingFromAuth(JSON.parse(await readFile(filename,'utf8')));
    }catch{return null;}
  };
  const probe:MemberIdentityProbe=async()=>(await read())?.fingerprint ?? null;
  probe.executionBinding=read;return probe;
}
