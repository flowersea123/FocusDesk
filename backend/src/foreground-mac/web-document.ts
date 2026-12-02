import { validReadingDocument, validReadingSection } from '../../../contracts/screen-checkpoint.ts';
import { expandsPaperTitle, isBrowserChromeLabel, paperBrowser, paperInWindow } from '../arxiv-paper.ts';
import type { ForegroundFrame } from '../foreground-recorder.ts';
import { materialWindowTitle } from '../study-material.ts';
import { normalize } from '../reading-attribution.ts';
import { browserAddressText, recognizeWindowText, type WindowText } from './document-reader.ts';
import { arxivAbstractLayout } from './paper-reader.ts';
import { isVisibleDocumentApp, visibleDocumentFromText } from './visible-document.ts';
import { bodyPassages } from './body-passages.ts';

const navigationPage = /^(?:new tab|start page|settings|history|downloads|search(?: results)?|登录|登入|搜索(?:结果)?|新标签页|设置)(?:$|\s*[:：])/iu;
const searchSite = /^(?:Google Search|Bing Search|DuckDuckGo|Google 搜索|百度(?:一下)?|搜索结果)$/iu;
const browserSuffix = /\s+[-–—|]\s+(?:Google Chrome|Microsoft Edge|Mozilla Firefox|Safari|Chromium)$/iu;
const words = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function titleParts(frame: ForegroundFrame) {
  if (!paperBrowser(frame.app) || frame.paperTitleContradicted || materialWindowTitle(frame.pageTitle, frame.app)) return;
  if (frame.paper) return frame.paper.view === 'abstract' && frame.paper.title ? {headings:[frame.paper.title],source:'arxiv'} : undefined;
  const title = frame.pageTitle?.trim().replace(browserSuffix, '');
  if (!validReadingDocument(title) || isBrowserChromeLabel(title) || navigationPage.test(title)) return;
  const paper = paperInWindow(frame.app,title);
  if (paper) return paper.view === 'abstract' && paper.title ? {headings:[paper.title],source:undefined} : undefined;
  const parts = title.split(/\s+[-–—|｜]\s+/u);
  const source = parts.length > 1 ? parts.pop()?.trim() : undefined;
  if (source && searchSite.test(source)) return;
  const headings = [parts.join(' – ').trim(), parts[0]].filter(value =>
    words(value).length >= 7 && !isBrowserChromeLabel(value) && !navigationPage.test(value));
  if (headings.length) return { headings, source };
}

/** The page heading and text must be in the document pane. Browser chrome and
 * a small link in results or navigation are insufficient to verify a visit. */
export function webDocumentFromText(frame: ForegroundFrame, { width, height, boxes }: WindowText) {
  const title = titleParts(frame);
  if (!title) return;
  const addresses = boxes.flatMap(box => {
    if (box.y < 24 || box.y > 110 || box.x < 45 || box.x > 350) return [];
    const address = browserAddressText(box.text);
    if (!/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5})?(?:\/\S*)?$/iu.test(address)) return [];
    try { return [new URL(address.startsWith('http') ? address : 'https://' + address)]; }
    catch { return []; }
  });
  const matchesTitle = (line:string) => title.headings.some(text => words(text) === words(line));
  if (addresses.some(url => /(?:^|\.)(?:google|bing|duckduckgo|arxiv)\./iu.test(url.hostname) &&
      /^\/(?:search|results|list)(?:\/|$)/iu.test(url.pathname))) return;
  const abstract = arxivAbstractLayout({width,height,boxes});
  if (abstract) {
    if (!matchesTitle(abstract.title) && !title.headings.some(caption => expandsPaperTitle(caption,abstract.title))) return;
    const host = frame.paper?.view === 'abstract' || addresses.some(url => /^(?:www\.)?arxiv\.org$/iu.test(url.hostname) && /^\/abs\//u.test(url.pathname));
    const passages = bodyPassages({width,height,boxes},abstract.heading,true);
    return {title:abstract.title,...(host ? {source:'arxiv'} : {}), ...(passages.length ? {passages} : {})};
  }
  if (frame.paper) return;
  const headingBoxes = boxes.filter(box => box.y >= Math.min(115, height*.18) &&
    box.height >= Math.max(14, height*.025) && box.x >= width*.035);
  const main = headingBoxes.find(box => matchesTitle(box.text) && !(box.x < width*.17 &&
    headingBoxes.some(other => other.x > box.x + width*.17 && other.height > box.height*1.12)));
  const section = !main && headingBoxes.find(box => box.x >= width*.17 && validReadingSection(box.text.trim()) &&
    addresses.some(url => {
      try { return words(decodeURIComponent(url.hash.slice(1))) === words(box.text); }
      catch { return false; }
    }) && boxes.some(other => other.x < box.x - 60 && other.y >= 112 && matchesTitle(other.text)));
  const heading = main || section;
  if (!heading) return;
  const lines = new Set(boxes.filter(box => box.y > heading.y + heading.height * .64 && box.x >= heading.x - 32 &&
    box.x < heading.x + width*.15 && box.height >= 8 && box.height <= heading.height &&
    !/^(?:search|try it|learn more|table of contents|on this page|目录|延伸阅读)$/iu.test(box.text.trim()) &&
    (words(box.text).split(' ').length >= 5 || /\p{Script=Han}{12}/u.test(box.text))).map(box => words(box.text)));
  if (lines.size < 2) return;
  const site = title.source && addresses.flatMap(url => url.hostname.split('.').slice(0,-1))
    .find(label => label.length >= 3 && words(title.source!).split(' ').includes(label));
  const passages = bodyPassages({width,height,boxes},heading);
  const name = title.headings.find(text => words(text) === words(main?.text ?? '')) ?? title.headings[0];
  let visibleSection = section ? section.text.trim() : undefined;
  if (main && passages.length) {
    const layout = visibleDocumentFromText({width,height,boxes},frame.app);
    if (layout?.section && normalize(layout.title) === normalize(name)) visibleSection = layout.section;
  }
  return {title:name,...(site ? {source:site} : {}), ...(visibleSection ? {section:visibleSection} : {}), ...(passages.length ? {passages} : {})};
}

export async function readWebDocument(frame: ForegroundFrame, signal: AbortSignal) {
  if (signal.aborted || !isVisibleDocumentApp(frame.app) || frame.paperTitleContradicted) return;
  const nativeTitle = titleParts(frame);
  if (!nativeTitle && frame.paper) return;
  const window = await recognizeWindowText(frame.image, signal);
  signal.throwIfAborted();
  if (!window) return;
  const named = nativeTitle && webDocumentFromText(frame, window);
  if (named || frame.paper) return named;
  return visibleDocumentFromText(window,frame.app);
}
