import { validArxivId, type ArxivPaper, type ReadingPosition, type ScreenCheckpoint } from '../../contracts/screen-checkpoint.ts';

export type ReaderPage = {id:string; title:string; position:ReadingPosition; abstract?:string};
export type ReaderResult = {recorded:true; taskId:string | null} | {recorded:false; reason:'paused' | 'policy' | 'duplicate'};

export function paperIdKey(id: string) {
  return id.toLowerCase().replace(/v\d+$/u, '');
}

/** macOS can elide the middle of a long tab caption. Both visible ends must
 * match the same complete heading before using text from the body or cache. */
export function expandsPaperTitle(caption: string, complete?: string): boolean {
  if (!complete || /…|\.{3}/u.test(complete)) return false;
  const normal = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const ends = caption.split(/…+|\.{3,}/u).map(normal);
  if (ends.length !== 2 || ends.some(s=>s.length<4)) return false;
  const body = normal(complete);
  return body.length > ends[0].length + ends[1].length && body.startsWith(ends[0]) && body.endsWith(ends[1]);
}

/** macOS reports an application name, Win32 a process name and X11 a window class. */
export function paperBrowser(app?: string): boolean {
  return /^(?:(?:google[ -])?chrome(?:[ -](?:beta|canary|dev|stable))?|chromium(?:-browser)?|(?:microsoft[ -])?edge|msedge|(?:mozilla[ -])?firefox|safari|brave(?:[ -]browser)?|arc|vivaldi|opera)(?:\.exe)?$/iu.test(app ?? '');
}

// Electron and Chromium derivatives can present the same agent. Apply the more private
// browser preference when the HTTP reader cannot distinguish two members of that family.
export function readerBrowserFamily(app:string) {
  if (!paperBrowser(app)) return;
  if (/firefox/iu.test(app)) return 'firefox';
  if (/safari/iu.test(app)) return 'safari';
  if (/edge/iu.test(app)) return 'edge';
  return 'chromium';
}

/** Browser locations and publication banners are not names of the open article. */
export function isBrowserChromeLabel(value: string): boolean {
  const text = value.trim();
  return /^(?:https?:\/\/|file:\/\/|www\.|(?:[a-z\d-]+\.)+(?:org|com|net|dev|edu|gov|io|co|cn|uk)(?:[/:?#]|$))\S*$/iu.test(text) ||
    /^(?:\/|(?:[\w.~-]+\/){2,})[^\s<>]+$/u.test(text) ||
    /^(?:\.?\.?\/)?[^\s<>]+\.(?:html?|xhtml|php|aspx?)(?:[?#]\S*)?$/iu.test(text) ||
    /^(?:[^|｜]+\s*[|｜]\s*)?(?:research article|journal article|original research|期刊论文|研究论文)(?:\s*[|｜]\s*[^|｜]+)?$/iu.test(text) ||
    /^(?:arxiv(?:\.org)?|untitled|new tab|home|documentation|documentation home|search(?: results)?|导航|搜索(?:结果)?|首页|新标签页|未命名)$/iu.test(text);
}

// Recognize article-like titles on paper hosts. Author, discovery and search pages are too broad.
export function paperWindowTitle(row: Pick<ScreenCheckpoint,'source'|'paperTitleContradicted'|'appName'|'pageTitle'>): string | undefined {
  if (row.source !== 'automatic' || row.paperTitleContradicted || !paperBrowser(row.appName) || !row.pageTitle) return;
  const match = /^(.+?)\s+[|｜–—-]\s+(?:alphaXiv|arXiv(?:\.org)?)$/iu.exec(row.pageTitle.trim());
  if (!match) return;
  const title = match[1].trim();
  if (/^(?:search|browse|explore|authors?|搜索|探索|首页|热门|作者)(?:\b|[\s:：]|$)/iu.test(title)) return;
  const words = title.match(/\p{L}+/gu) ?? [];
  if (/\[\d{4}\.\d{4,5}(?:v\d+)?\]/u.test(title) || words.length >= 5 ||
      (/[:：]/u.test(title) && words.length >= 3) || /\p{Script=Han}{10}/u.test(title)) return title;
}

/** Recover explicit arXiv identities from older checkpoints and non-macOS window titles. */
export function paperInWindow(app: string | undefined, value?: string): ArxivPaper | undefined {
  if (!value || !paperBrowser(app)) return;
  const label = value.trim().replace(/\s+[-–—|]\s+(?:Google Chrome|Microsoft Edge|Mozilla Firefox|Safari|Chromium)$/iu, '')
    .replace(/\s+[-–—|]\s+(?:arXiv(?:\.org)?|alphaXiv)$/iu, '');
  const bracket = /^\[(?:arxiv:\s*)?([^\]]+)\]\s+(.+)$/iu.exec(label);
  if (bracket && validArxivId(bracket[1])) return {id:bracket[1].toLowerCase(), view:'abstract', title:bracket[2].trim()};
  const address = /^(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(abs|pdf)\/(.+?)(?:\.pdf)?\/?(?:[?#].*)?$/iu.exec(label);
  if (address && validArxivId(address[2])) return {id:address[2].toLowerCase(), view:address[1].toLowerCase() === 'pdf' ? 'pdf' : 'abstract'};
  const filename = /^(?:arxiv:\s*)?(.+?)\.pdf$/iu.exec(label);
  if (filename && validArxivId(filename[1])) return {id:filename[1].toLowerCase(), view:'pdf'};
}

export function recordedPaper(row: ScreenCheckpoint) {
  if (row.source !== 'automatic' || row.paperTitleContradicted) return;
  return row.paper ?? paperInWindow(row.appName, row.pageTitle);
}

export function knownPaperTitle(rows: ScreenCheckpoint[], id: string): string | undefined {
  const key = paperIdKey(id);
  let recent: string | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const paper = recordedPaper(rows[i]);
    if (!paper?.title || paperIdKey(paper.id) !== key) continue;
    recent ??= paper.title;
    if (!/…|\.{3}/u.test(recent) || expandsPaperTitle(recent,paper.title)) return paper.title;
  }
  return recent;
}
