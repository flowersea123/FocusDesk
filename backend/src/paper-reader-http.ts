import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { validArxivId, validArxivPaper, validReadingPosition } from '../../contracts/screen-checkpoint.ts';
import { checkPrivateRequest, privateInput, privateJson } from './checkpoint-http.ts';
import type { ReaderPage, ReaderResult } from './arxiv-paper.ts';
import { CheckpointError } from './checkpoint-store.ts';
import { WriteRequestError } from './write-policy.ts';

type Visit = {id:string; title:string; abstract?:string; at:number; delivered:boolean; lastSequence:number; lastPage?:number; total?:number; pending:Promise<void>};

function invalid(message:string, status = 400): never { throw new CheckpointError(status,message); }

function decodeAttribute(value:string):string {
  const named:Record<string,string> = {amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '};
  return value.replace(/&(amp|quot|apos|lt|gt|nbsp|#\d+|#x[\da-f]+);/gi,(match,entity:string) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? match;
    const cp = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2),16) : Number(entity.slice(1));
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
  }).replace(/\s+/gu,' ').trim();
}

// Only arXiv's fixed article and PDF routes are reachable. Do not forward cookies, arbitrary URLs or redirects.
async function articleBytes(fetcher:typeof fetch, id:string, pdf:boolean, signal:AbortSignal) {
  const limit = pdf ? 64 * 1024 * 1024 : 512 * 1024;
  const resource = pdf ? 'pdf' : 'abs';
  const response = await fetcher('https://arxiv.org/' + resource + '/' + id, {redirect:'error', signal});
  const reader = response.body?.getReader();
  if (!reader) invalid('arXiv 暂未返回论文。',502);
  try {
    if (!response.ok) invalid(response.status === 404 ? 'arXiv 没有找到这篇论文。' : 'arXiv 暂不可用，请稍后重试。',response.status === 404 ? 404 : 502);
    const expected = pdf ? 'application/pdf' : 'text/html';
    if (response.headers.get('content-type')?.split(';')[0].trim() !== expected) invalid('arXiv 返回了不同类型的文件。',502);
    if (Number(response.headers.get('content-length')) > limit) invalid('该论文超过阅读器的文件大小限制。',413);
    const chunks:Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) invalid('该论文超过阅读器的文件大小限制。',413);
      chunks.push(part.value);
    }
    return Buffer.concat(chunks,size);
  } finally { await reader.cancel().catch(() => {}); }
}

function metadata(html:string, field:string) {
  // arXiv emits quoted citation metadata. Other HTML, including article body links, is never retained.
  for (const [tag] of html.matchAll(/<meta\s+[^>]*>/giu)) {
    const attrs = Object.fromEntries([...tag.matchAll(/\s([\w:-]+)\s*=\s*(["'])(.*?)\2/gsu)].map(m=>[m[1].toLowerCase(),m[3]]));
    if (attrs.name === field && attrs.content) return decodeAttribute(attrs.content);
  }
}

function browserName(agent:string) {
  if (/Edg\//.test(agent)) return 'Microsoft Edge';
  if (/Firefox\//.test(agent)) return 'Firefox';
  if (/Chrome\//.test(agent)) return 'Google Chrome';
  if (/Safari\//.test(agent)) return 'Safari';
}

export function createPaperReaderHttp(record:(paper:ReaderPage, browser?:string, seenAt?:number)=>Promise<ReaderResult>, fetcher = fetch, now = Date.now) {
  const visits = new Map<string,Visit>();
  let fetching = 0;
  async function download(id:string,pdf:boolean,signal:AbortSignal) {
    if (fetching >= 4) invalid('阅读器正在载入其他论文，请稍后重试。',429);
    fetching++;
    try { return await articleBytes(fetcher,id,pdf,signal); }
    finally { fetching--; }
  }
  return async (req:IncomingMessage,res:ServerResponse,route:string) => {
    const disconnected = new AbortController();
    const close = () => disconnected.abort();
    res.once('close',close);
    const signal = AbortSignal.any([disconnected.signal,AbortSignal.timeout(45_000)]);
    try {
      checkPrivateRequest(req);
      const pdf = route === 'pdf';
      if (!['open','page','pdf'].includes(route)) invalid('没有这个阅读器操作。',404);
      if (req.method !== (pdf ? 'GET' : 'POST')) {
        res.setHeader('Allow',pdf ? 'GET' : 'POST');
        invalid('不支持此操作。',405);
      }
      const body = pdf ? {} : await privateInput(req);
      const at = now();
      for (const [key,visit] of visits) if (at - visit.at > 12 * 60 * 60_000) visits.delete(key);
      if (route === 'open') {
        if (!validArxivId(body.id) || Object.keys(body).length !== 1) invalid('请输入有效的 arXiv 编号。');
        const id = body.id.toLowerCase();
        const html = (await download(id,false,signal)).toString('utf8');
        const title = metadata(html,'citation_title');
        const cited = metadata(html,'citation_arxiv_id')?.toLowerCase();
        if (!title || !cited || cited.replace(/v\d+$/u,'') !== id.replace(/v\d+$/u,'') ||
            !validArxivPaper({id,view:'pdf',title})) invalid('无法核实这篇论文的标题。',502);
        const visitId = randomUUID();
        if (visits.size >= 64) visits.delete(visits.keys().next().value!);
        visits.set(visitId,{id,title,abstract:metadata(html,'citation_abstract')?.slice(0,6000),at,delivered:false,lastSequence:0,pending:Promise.resolve()});
        privateJson(res,200,{visitId,title,pdfUrl:'/api/v1/paper-reader/pdf?visit=' + visitId});
        return;
      }
      const key = pdf ? new URL(req.url!,'http://localhost').searchParams.get('visit') : body.visitId;
      const visit = visits.get(key);
      if (!visit) invalid('阅读会话已结束，请重新打开论文。',410);
      visit.at = at;
      if (pdf) {
        const bytes = await download(visit.id,true,signal);
        if (!bytes.subarray(0,5).equals(Buffer.from('%PDF-'))) invalid('arXiv 未返回有效的 PDF。',502);
        res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':bytes.length,'Cache-Control':'private, no-store',
          'X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});
        res.end(bytes);
        visit.delivered = true;
        return;
      }
      const position = {page:body.page,total:body.total};
      if (!validReadingPosition(position) || !Number.isSafeInteger(body.sequence) || body.sequence < 1 ||
          Object.keys(body).some(key=>!['visitId','page','total','sequence'].includes(key))) invalid('页码或阅读事件无效。');
      if (!visit.delivered) invalid('请先载入这篇 PDF。',409);
      const operation = visit.pending.then(async ():Promise<ReaderResult> => {
        if (visit.total && position.total !== visit.total) invalid('PDF 页数已经变化，请重新打开论文。',409);
        if (body.sequence <= visit.lastSequence) return {recorded:false,reason:'duplicate'};
        if (position.page === visit.lastPage) {
          visit.lastSequence = body.sequence;
          return {recorded:false,reason:'duplicate'};
        }
        const result = await record({id:visit.id,title:visit.title,position,abstract:visit.abstract},browserName(req.headers['user-agent'] ?? ''),at);
        if (result.recorded) {
          visit.lastPage = position.page;
          visit.total = position.total;
          visit.lastSequence = body.sequence;
        }
        return result;
      });
      visit.pending = operation.then(()=>{},()=>{});
      privateJson(res,200,await operation);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof CheckpointError || error instanceof WriteRequestError) privateJson(res,error.status,{error:error.message});
      else privateJson(res,502,{error:'无法载入或记录这篇论文，请稍后重试。'});
    } finally { res.removeListener('close',close); }
  };
}
