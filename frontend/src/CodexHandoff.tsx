import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DayPacket } from './data/review-packet';
import { MAX_CODEX_HANDOFF_BODY_BYTES, MAX_CODEX_HANDOFF_RECORDS } from '../../contracts/codex-handoff-limits';
import { packReviewDay } from '../../contracts/review-transfer';
import { readableReviewDay } from '../../contracts/review-material';

const path = '/api/v1/focus-review/codex-handoff';
const keyFor = (date: string) => 'focusdesk.codex-handoff.v1.' + date;
type Ticket = { id: string; url?: string; expiresAt?: string };
function isCodexChatLink(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try { const url = new URL(value); return url.protocol === 'codex:' && (url.hostname === 'new' || (url.hostname === 'threads' && url.pathname === '/new')); }
  catch { return false; }
}

function remembered(date: string): Ticket | null {
  try {
    const id = sessionStorage.getItem(keyFor(date));
    return id ? {id} : null;
  } catch { return null; }
}

export default function CodexHandoff({ date, packet, onReady, onPending }: {
  date: string; packet?: DayPacket; onReady: (value: unknown, id: string) => boolean; onPending:(value:boolean)=>void;
}) {
  const [ticket, setTicket] = useState<Ticket | null>(() => remembered(date));
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const preparing = useRef<AbortController | null>(null);
  const limitId = useId();
  // Selection changes create a new packet. Filter typing leaves it unchanged, so
  // measure this actual POST body once and reuse the same string on submission.
  const prepared = useMemo(() => {
    if (!packet) return null;
    let body = JSON.stringify({consent:true,packet});
    const encoder = new TextEncoder();
    let bytes = encoder.encode(body).byteLength;
    if (bytes > MAX_CODEX_HANDOFF_BODY_BYTES && packet.scope.selected <= MAX_CODEX_HANDOFF_RECORDS) {
      const packed = packReviewDay(packet.days[0]);
      if (packed) {
        const transfer = JSON.stringify({consent:true, packet:{...packet, days:[packed]}});
        const reading = JSON.stringify({version:packet.version, scope:packet.scope, days:[readableReviewDay(packet.days[0])]});
        const required = Math.max(encoder.encode(transfer).byteLength, encoder.encode(reading).byteLength);
        if (required < bytes) { body = transfer; bytes = required; }
      }
    }
    const reasons:string[] = [];
    if (packet.scope.selected > MAX_CODEX_HANDOFF_RECORDS)
      reasons.push("Selected " + packet.scope.selected + ' 条，单次最多 ' + MAX_CODEX_HANDOFF_RECORDS + " records");
    if (bytes > MAX_CODEX_HANDOFF_BODY_BYTES)
      reasons.push("Selected material size " + Math.ceil(bytes / 1024) + ' KB，单次最多 ' + (MAX_CODEX_HANDOFF_BODY_BYTES / 1024) + ' KB');
    return {body, reason:reasons.length ? reasons.join('；') + '。请取消部分记录，或在下方“下载材料与插件”下载完整所选材料，再自行添加到 Codex。' : ''};
  }, [packet]);
  useEffect(() => () => preparing.current?.abort(), []);
  useEffect(() => { onPending(!!ticket && !done); }, [ticket, done, onPending]);
  function forget() {
    try { sessionStorage.removeItem(keyFor(date)); } catch { /* Optional on private browsers. */ }
    setTicket(null); setDone(false);
  }
  useEffect(() => {
    if (!ticket || done) return;
    const stop = new AbortController();
    let timer = 0;
    let busy = false;
    const endpoint = path + '?id=' + encodeURIComponent(ticket.id);
    const check = async () => {
      if (busy || stop.signal.aborted || document.hidden) return;
      busy = true; clearTimeout(timer);
      try {
        const res = await fetch(endpoint, {cache:'no-store', signal:AbortSignal.any([stop.signal, AbortSignal.timeout(8000)])});
        if (stop.signal.aborted) return;
        if (res.status === 404 || res.status === 410) { forget(); setError('上次交接已结束。可以重新选择材料。'); return; }
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (stop.signal.aborted) return;
        if (data.state === 'ready') {
          if (!onReady(data, ticket.id)) throw new Error();
          setDone(true); setError(''); return;
        }
        if (data.state !== 'pending') throw new Error();
        if (!ticket.url && isCodexChatLink(data.url)) setTicket({...ticket, url:data.url, expiresAt:data.expiresAt});
        setError('');
      } catch {
        if (!stop.signal.aborted) setError('暂时没能取回总结。可以在 Codex 查看答复，或稍后在这里重试。');
      } finally { busy = false; }
      if (!stop.signal.aborted) timer = window.setTimeout(check, 5000);
    };
    void check();
    document.addEventListener('visibilitychange', check);
    return () => { stop.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', check); };
  }, [ticket, done, onReady, refresh, date]);
  async function prepare() {
    if (!packet?.scope.selected || !prepared || prepared.reason || preparing.current) return;
    const ctrl = new AbortController(); preparing.current = ctrl; setWorking(true); setError('');
    try {
      const res = await fetch(path, { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin',
        body:prepared.body, signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(10000)]) });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(typeof body?.error === 'string' ? body.error : '未能准备本机材料。也可以先下载所选记录。');
      }
      const data = await res.json();
      if (!isCodexChatLink(data.url) || typeof data.id !== 'string' || !data.id) throw new Error();
      if (ctrl.signal.aborted) return;
      try { sessionStorage.setItem(keyFor(date), data.id); } catch { /* The current page still works. */ }
      setDone(false); setTicket({id:data.id,url:data.url,expiresAt:data.expiresAt});
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error && e.name === 'Error' && e.message ? e.message : '未能准备本机材料，所选记录仍在。');
    } finally { preparing.current = null; if (!ctrl.signal.aborted) setWorking(false); }
  }
  async function revoke() {
    if (!ticket || working) return;
    setWorking(true);
    try {
      const res = await fetch(path + '?id=' + encodeURIComponent(ticket.id), {method:'DELETE', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(8000)});
      if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error();
      forget(); setError('');
    } catch { setError('暂时无法清除本机交接文件，请重试。'); }
    finally { setWorking(false); }
  }
  if (!ticket && !packet && !error) return null;
  return <div className="codex-handoff">
    {!ticket && packet && <div className="gpt-submit">
      <p>先在本机备好材料。你在 Codex 确认发送后，GPT 才会生成总结，使用当前账号的 Codex 额度。</p>
      <button type="button" className="export-primary" disabled={working || !packet.scope.selected || !!prepared?.reason} aria-describedby={prepared?.reason ? limitId : undefined} onClick={() => void prepare()}>
        {working ? "Preparing materials…" : "Prepare " + packet.scope.selected + " records for Codex"}</button>
      {prepared?.reason && <p id={limitId} role="alert">{prepared.reason}</p>}</div>}
    {ticket && <>
      {!done && <p>{ticket.url && <a href={ticket.url}>Open prepared Codex chat</a>}{ticket.url ? '，在输入框点发送。' : '正在恢复本机交接。'}回到此页即可查看总结。{ticket.expiresAt && "Handoff expires at " + new Date(ticket.expiresAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}) + '。'}</p>}
      {done && <p role="status">已从 Codex 取回总结。</p>}
      {!done && <button type="button" className="review-link" onClick={() => setRefresh(n => n + 1)}>View result</button>}
      <button type="button" className="review-link" disabled={working} onClick={() => void revoke()}>Clear local handoff</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
