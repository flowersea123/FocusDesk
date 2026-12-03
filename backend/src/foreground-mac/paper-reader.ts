import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { ForegroundFrame } from './ipc.ts';
import { validReadingDocument, type ArxivPaper } from '../../../contracts/screen-checkpoint.ts';
import { expandsPaperTitle, paperIdKey, paperInWindow } from '../arxiv-paper.ts';
import { browserAddressText, recognizeWindowText, type WindowText } from './document-reader.ts';

type Box = { text: string; x: number; y: number; height: number };
const script = fileURLToPath(new URL('./paper-header.js', import.meta.url));
const paperId = '(?:[0-9]{4}\\.[0-9]{4,5}|[a-z][a-z0-9.-]*\\/[0-9]{7})(?:v[1-9][0-9]*)?';
const heading = new RegExp('^\\[(' + paperId + ')\\]\\s+(.+)$', 'i');
const address = new RegExp('^(?:https?://)?(?:www\\.)?arxiv\\.org/(abs|pdf)/(' + paperId + ')(?:\\.pdf)?(?:[?#][^\\s]*)?/?$', 'i');
const translationPanel = /^(?:翻译此页(?:面)?|翻譯這個網頁|翻譯此頁(?:面)?|translate (?:this )?page)\s*[？?]?$/iu;
const shownAddress = /^(?:https?:\/\/)?(?:[\p{L}\d-]+\.)+[a-z]{2,}(?::\d{1,5})?(?:\/\S*)?$/iu;
const addressRegion = (box: Box) => box.y >= 24 && box.y <= 125 && box.x >= 46 && box.x <= 335;

export function paperFromHeader(title: string, boxes: Box[]): ArxivPaper | undefined {
  // Tab labels and links inside a paper are not proof of the displayed URL. Only
  // accept an entire address in the Chrome address bar region, below the tab strip.
  for (const box of boxes) {
    if (!addressRegion(box)) continue;
    const url = address.exec(browserAddressText(box.text));
    if (!url) continue;
    const id = url[2];
    if (url[1].toLowerCase() === 'abs') {
      const abstract = heading.exec(title.trim());
      return { id, view: 'abstract', ...(abstract && paperIdKey(abstract[1]) === paperIdKey(id) ? { title: abstract[2] } : {}) };
    }
    const paper: ArxivPaper = { id, view: 'pdf' };
    // Chrome places the page number, slash and total on the same row as zoom.
    for (const zoom of boxes.filter(b => b.y > box.y + 9 && b.y < box.y + 135 && /\d+\s*%/.test(b.text))) {
      const line = boxes.filter(b => Math.abs(b.y - zoom.y) <= Math.max(5, zoom.height * .55) && b.x <= zoom.x + 1)
        .sort((a, b) => a.x - b.x).map(b => b.text).join(' ');
      const pair = /(?:^|\s)([1-9]\d{0,4})\s*\/\s*([1-9]\d{0,4})(?=\s|$)/.exec(line);
      if (pair && +pair[1] <= +pair[2]) {
        paper.position = { page: +pair[1], total: +pair[2] };
        break;
      }
    }
    return paper;
  }
}

export function paperTitleFromFirstPage({width, height, boxes}: WindowText) {
  const body = boxes.filter(box => box.y >= Math.max(120, height*.17) && box.x > width*.14);
  const abstract = body.find(box => /^(?:abstract|摘要)\s*[:：]?$/iu.test(box.text.trim()));
  if (!abstract) return;
  const candidates = body.filter(box => box.y < abstract.y - 12 && box.height >= Math.max(13,height*.018) &&
    box.height < height*.10 && (box.width === undefined || box.width > box.height*3) &&
    box.text.trim().length >= 9 && !shownAddress.test(box.text.trim()) &&
    (/\p{Script=Han}{7}/u.test(box.text) || (box.text.match(/\p{L}{2,}/gu) ?? []).length >= 2) &&
    !/(?:^|\s)(?:arxiv:|(?:arx)?iv:)|\b\d{4}\.\d{4,5}(?:v\d+)?\b|@|https?:|^(?:proceedings|published|preprint|copyright)/iu.test(box.text))
    .sort((a,b) => b.height - a.height || a.y - b.y);
  const first = candidates[0];
  if (!first) return;
  const adjacent = candidates.filter(box => Math.abs(box.y - first.y) <= first.height * 1.55 && box.height >= first.height*.84);
  const title = adjacent.sort((a,b) => a.y - b.y || a.x - b.x).map(box => box.text.trim()).join(' ');
  if (validReadingDocument(title)) return title;
}

// On an arXiv abstract the title follows the submission-date line in the main
// column. Browser tabs and the new address can update before the old body leaves.
export function arxivAbstractLayout({width,height,boxes}: WindowText) {
  const stamp = boxes.find(b => b.x < width*.4 && b.y >= height*.02 && /^[[(]?submitted on \d/iu.test(b.text.trim()));
  if (!stamp) return;
  const heading = boxes.filter(b => b.y > stamp.y + stamp.height*.7 && b.y <= stamp.y + stamp.height*4 &&
    Math.abs(b.x - stamp.x) <= Math.max(40,width*.035) && b.height > stamp.height*1.13 && validReadingDocument(b.text) &&
    b.text.trim().length >= 8 && /\p{L}/u.test(b.text)).sort((a,b) => a.y-b.y)[0];
  if (!heading) return;
  const rest = boxes.filter(b => b.y > heading.y + heading.height*.7 && b.y <= heading.y + heading.height*1.48 &&
    Math.abs(b.x-heading.x) < 24 && b.height >= heading.height*.74 && validReadingDocument(b.text));
  const parts = [heading,...rest.sort((a,b) => a.y-b.y)];
  const title = parts.map(b => b.text.trim()).join(' ');
  if (validReadingDocument(title)) return {title,heading:parts.at(-1)!};
}

function contradictsHeading(expected: string, observed: string) {
  const tokens = (s:string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const wanted = new Set(tokens(expected)), found = tokens(observed);
  return found.length >= 3 && found.filter(word => wanted.has(word)).length < found.length*.4;
}

function recognizeHeader(image: string, signal?: AbortSignal): Promise<Box[] | undefined> {
  return new Promise(resolve => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', script], {
      timeout: 3500, killSignal: 'SIGKILL', maxBuffer: 80_000, signal,
    }, (error, stdout) => {
      if (error) return resolve(undefined);
      try {
        const result = JSON.parse(stdout);
        resolve(Array.isArray(result) && result.every(b => b && typeof b.text === 'string' &&
          [b.x, b.y, b.height].every(Number.isFinite)) ? result : undefined);
      } catch { resolve(undefined); }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'));
  });
}

/** Per recorder session, keep only a digest and the recognized metadata. */
export function createPaperReader(recognize = recognizeHeader, readPage = recognizeWindowText) {
  let last: { digest: string; pageKey: string; retryAt: number; panel: boolean; paper?: ArxivPaper; contradicted?:true } | undefined;
  const rememberedTitles = new Map<string,string>();
  return async function read(frame: ForegroundFrame, signal?: AbortSignal): Promise<ForegroundFrame | null> {
    if (frame.app !== 'Google Chrome' || signal?.aborted) return frame;
    if (translationPanel.test(frame.pageTitle?.trim() ?? '')) return null;
    const digest = createHash('sha256').update(frame.image).digest('hex');
    if (!last || last.digest !== digest || last.pageKey !== frame.pageKey || Date.now() >= last.retryAt) {
      const boxes = await recognize(frame.image, signal);
      signal?.throwIfAborted();
      let paper = boxes ? paperFromHeader(frame.pageTitle ?? '', boxes) : undefined;
      const titlePaper = paperInWindow(frame.app, frame.pageTitle);
      let contradicted = titlePaper && !paper && boxes?.some(box => addressRegion(box) &&
        shownAddress.test(browserAddressText(box.text)) && !address.test(browserAddressText(box.text))) ? true : undefined;
      const candidate = paper ?? titlePaper;
      let transition = false;
      if (!contradicted && candidate?.view === 'abstract' && candidate.title &&
          (last?.pageKey !== frame.pageKey || last.paper?.id !== candidate.id || last.paper.title !== candidate.title ||
            /…|\.{3}/u.test(candidate.title))) {
        const window = await readPage(frame.image,signal);
        signal?.throwIfAborted();
        const bodyTitle = window && arxivAbstractLayout(window)?.title;
        if (bodyTitle && expandsPaperTitle(candidate.title,bodyTitle)) {
          paper = {...candidate,title:bodyTitle};
        } else if (bodyTitle && (/…|\.{3}/u.test(candidate.title) || contradictsHeading(candidate.title,bodyTitle))) {
          contradicted = true;
          transition = true;
          paper = undefined;
        }
      }
      if (paper) {
        const key = paperIdKey(paper.id);
        const loadedPdf = paper.view === 'pdf' && paper.position?.page === 1 &&
          titlePaper?.view === 'pdf' && !/^(?:https?:\/\/)?(?:www\.)?arxiv\.org\//iu.test(frame.pageTitle?.trim() ?? '');
        const firstPage = !rememberedTitles.has(key) && loadedPdf ?
          await readPage(frame.image, signal) : undefined;
        signal?.throwIfAborted();
        const previousTitle = rememberedTitles.get(key);
        const title = paper.title && expandsPaperTitle(paper.title,previousTitle) ? previousTitle :
          paper.title ?? previousTitle ?? (firstPage && paperTitleFromFirstPage(firstPage));
        if (title) {
          paper.title = title;
          rememberedTitles.set(key, title);
          if (rememberedTitles.size > 32) rememberedTitles.delete(rememberedTitles.keys().next().value!);
        }
      }
      const translationVisible = boxes?.some(box => translationPanel.test(box.text.trim()));
      // A translate bubble beside an unobscured address and PDF toolbar still leaves
      // direct evidence. Drop the bubble when those details cannot be verified.
      const panel = transition || (!!translationVisible && !(paper?.view === 'abstract' || paper?.position));
      last = { digest, pageKey: frame.pageKey, panel, paper, contradicted, retryAt: boxes ? Infinity : Date.now() + 15_000 };
    }
    if (last.panel) return null;
    return last.paper ? { ...frame, paper: last.paper } : last.contradicted ? {...frame,paperTitleContradicted:true} : frame;
  };
}
