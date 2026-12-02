import { randomUUID } from 'node:crypto';
import type { ForegroundFrame } from './foreground-recorder.ts';
import { validReadingDocument } from '../../contracts/screen-checkpoint.ts';

export interface VisibleReply { topic: string; excerpt: string }

function caption(title: string) {
  return title.normalize('NFKC').replace(/\s+[-–—|·]\s+(?:Google Chrome(?: Canary)?|Microsoft Edge|Chromium|Brave(?: Browser)?)$/iu, '').trim().toLowerCase();
}

export function validVisibleReply(value: unknown): value is VisibleReply {
  const r = value as VisibleReply | undefined;
  return !!r && validReadingDocument(r.topic) && typeof r.excerpt === 'string' && r.excerpt.length <= 320 &&
    r.excerpt.trim().length >= 8 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(r.excerpt);
}

/** The extension waits with only the tab caption. The recorder requests text
 * after the native privacy filter actually captured that foreground window. */
export function createVisibleReplyRequests() {
  interface Waiting { title: string; complete: (ticket: string | null) => void }
  interface Request { title: string; id: string; complete: (view?: VisibleReply) => void }
  const waiting = new Map<string,Waiting>();
  const requests = new Map<string,Request>();

  function wait(id: string, title: string, signal: AbortSignal) {
    if (signal.aborted || waiting.size >= 8 || !caption(title)) return Promise.resolve(null);
    waiting.get(id)?.complete(null);
    return new Promise<string | null>(resolve => {
      const cancel = () => complete(null);
      const timer = setTimeout(cancel, 9_000).unref();
      const complete = (ticket: string | null) => {
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        waiting.delete(id);
        resolve(ticket);
      };
      waiting.set(id,{title:caption(title),complete});
      signal.addEventListener('abort',cancel,{once:true});
    });
  }

  function capture(frame: ForegroundFrame, signal: AbortSignal): Promise<VisibleReply | undefined> {
    if (signal.aborted || !frame.pageTitle ||
      !/^(?:Google Chrome(?: Canary)?|Chrome|Chromium|Microsoft Edge|Edge|Brave(?: Browser)?)$/iu.test(frame.app)) return Promise.resolve(undefined);
    const title = caption(frame.pageTitle);
    const matches = [...waiting].filter(([,tab]) => tab.title === title);
    if (matches.length !== 1) return Promise.resolve(undefined);
    const [id,tab] = matches[0], ticket = randomUUID();
    return new Promise(resolve => {
      const cancel = () => complete();
      const timer = setTimeout(cancel, 700).unref();
      const complete = (view?: VisibleReply) => {
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        requests.delete(ticket);
        resolve(view);
      };
      requests.set(ticket,{id,title,complete});
      signal.addEventListener('abort',cancel,{once:true});
      tab.complete(ticket);
    });
  }

  function authorized(id: string, ticket: string, title: string) {
    const request = requests.get(ticket);
    return request?.id === id && caption(title) === request.title;
  }

  function answer(id: string, ticket: string, title: string, value: unknown) {
    const request = requests.get(ticket);
    if (!request || !authorized(id,ticket,title) || !validVisibleReply(value)) return false;
    request.complete({topic:value.topic.trim(),excerpt:value.excerpt.trim()});
    return true;
  }

  function reset() {
    for (const tab of waiting.values()) tab.complete(null);
    for (const request of requests.values()) request.complete();
  }
  return {wait, capture, authorized, answer, reset};
}
