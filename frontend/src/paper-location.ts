import { validArxivId } from '../../contracts/screen-checkpoint';

export function paperLocation(input: string) {
  let id = input.trim().replace(/^arxiv:\s*/i, '');
  let page = 1;
  if (/^https?:\/\//i.test(id)) {
    try {
      const url = new URL(id);
      if (!['arxiv.org', 'www.arxiv.org'].includes(url.hostname) || url.username || url.password || url.port) return;
      const match = /^\/(?:abs|pdf)\/(.+?)(?:\.pdf)?\/?$/i.exec(url.pathname);
      if (!match) return;
      id = decodeURIComponent(match[1]);
      page = pageFromHash(url.hash);
    } catch { return; }
  }
  if (validArxivId(id)) return { id, page };
}

export function pageFromHash(hash: string) {
  const value = new URLSearchParams(hash.replace(/^#/, '')).get('page') || '';
  return /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}

/** A pre-rendered background page is never a visit. Cancel short glances and stale retries. */
export function watchVisiblePage(current: () => number | undefined, report: (page: number, sequence: number) => Promise<boolean>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sequence = 0;
  let candidate: number | undefined;
  let delivered: number | undefined;
  let stopped = false;
  function visible() {
    return document.visibilityState === 'visible' && document.hasFocus() ? current() : undefined;
  }
  function check() {
    const page = visible();
    if (stopped || candidate === page) return;
    candidate = page;
    clearTimeout(timer);
    const visit = ++sequence;
    if (page === undefined || page === delivered) return;
    async function save(number: number) {
      if (stopped || visit !== sequence || visible() !== number) return;
      // This page may commit even if the user returns to the previous one before the response.
      delivered = undefined;
      const success = await report(number, visit).catch(() => false);
      if (stopped || sequence !== visit) return;
      if (success) delivered = number;
      else timer = setTimeout(save, 7500, number);
    }
    timer = setTimeout(save, 1500, page);
  }
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  window.addEventListener('blur', check);
  return { check, stop() {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('focus', check);
    window.removeEventListener('blur', check);
  } };
}
