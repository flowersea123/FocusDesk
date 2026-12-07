import { validReadingDocument, validReadingSection } from '../../../contracts/screen-checkpoint.ts';
import { isPrivateVisibleText, visibleTopicText } from '../../../contracts/visible-topic.ts';
import { isBrowserChromeLabel, paperBrowser } from '../arxiv-paper.ts';
import type { VisibleDocument } from '../foreground-recorder.ts';
import { hasBodyQuote, normalize } from '../reading-attribution.ts';
import { bodyPassages } from './body-passages.ts';
import { documentFromText, type WindowText } from './document-reader.ts';

type Box = WindowText['boxes'][number];
const reader = /^(?:Preview|预览|預覽|Adobe Acrobat(?: Reader)?(?: DC)?|Acrobat|AcroRd32|Skim|Books|图书|圖書|SumatraPDF|Okular|Evince|Document Viewer|PDF Expert|Zotero)(?:\.exe)?$/iu;
const editor = /^(?:Microsoft Word|Word|WINWORD|Pages|LibreOffice(?: Writer)?|OpenOffice(?: Writer)?|WPS(?: Office| 文字)?|TextEdit|文本编辑)(?:\.exe)?$/iu;
const abstract = /^(?:abstract|摘要)\s*[:：]?$/iu;
const section = /^(?:\d{1,2}(?:\.\d{1,2})*(?:[.)、]\s*|\s+)\p{L}|第[一二三四五六七八九十百\d]+[章节部分]\s*\p{L})/u;
const byline = /^(?:(?:[Ww]ritten by|[Pp]ublished by|[Uu]pdated by|[Bb]y)\s+\p{Lu}[\p{L}.’'-]+\s+\p{Lu}|(?:作者|撰文|审校)\s*[:：]\s*\p{L})/u;
const citation = /^(?:\[\s*\d{1,3}\s*\]|【\d{1,3}】|\d{1,3}\.\s+\p{Lu}[^.]{0,40},\s*[A-Z]\.)/u;
const chatOrResults = /^(?:new chat|new conversation|you said|(?:chatgpt|claude|gemini) said|message (?:assistant|chatgpt|claude|gemini)|ask (?:anything|chatgpt|gemini)|(?:send|type) a message|reply to claude|search results(?: for .*)?|about [\d,.]+ results|新对话|开启新对话|你说|发送消息|给.{1,12}发消息|搜索结果(?:[：:].*)?)[ .…:：]*$/iu;
const references = /^(?:references|bibliography|works cited|参考文献|参考资料)\s*[:：]?$/iu;
const containsSecret = (line:string) => isPrivateVisibleText(line.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu,''));

const endX = (b:Box) => b.x + (b.width ?? 0);
const sameColumn = (a:Box,b:Box,width:number) => Math.abs(a.x-b.x) <= width*.09 ||
  (a.width !== undefined && b.width !== undefined && Math.min(endX(a),endX(b)) - Math.max(a.x,b.x) >= Math.min(a.width,b.width)*.4);

export function isVisibleDocumentApp(app?:string) {
  return paperBrowser(app) || reader.test(app ?? '') || editor.test(app ?? '');
}

/** A native editor's filename is usable only when its own visible title control
 * and document prose agree. No filesystem, accessibility tree or old frame. */
function documentInEditor(window:WindowText,app:string,pageTitle:string,prose:Box[],bodySize:number):VisibleDocument|undefined {
  if (!editor.test(app)) return;
  const title = pageTitle.trim().replace(/\s+[-–—|]\s+(?:Microsoft Word|Word|Pages|LibreOffice(?: Writer)?|OpenOffice(?: Writer)?|WPS(?: Office| 文字)?|TextEdit|文本编辑)$/iu,'');
  if (!validReadingDocument(title) || isPrivateVisibleText(title) ||
      /^(?:untitled|document|未命名|文档)(?:\s*\d+)?(?:\.[a-z]+)?$/iu.test(title)) return;
  const stem = title.replace(/\.(?:docx?|odt|rtf|pages|txt)$/iu,'');
  const matches = (text:string) => [title,stem].some(name=>normalize(name)===normalize(text));
  const labels = window.boxes.filter(b=>matches(b.text) && b.y < window.height*.18);
  if (labels.length !== 1) return;
  const label = labels[0];
  // Two visible document titles indicate an attachment/file list or split view.
  if (window.boxes.some(b=>b!==label && /\.(?:docx?|odt|rtf|pages|txt)$/iu.test(b.text) && !matches(b.text))) return;
  const position = documentFromText(title,false,window)?.position;
  const heading = window.boxes.find(b=>matches(b.text) && b.y > window.height*.18 && b.height >= bodySize*1.25);
  if (!position && !heading) return;
  const body = prose.filter(b=>b.y > (heading?.y ?? window.height*.18) + (heading?.height ?? 0) &&
    b.x > window.width*.12 && endX(b) < window.width*.94 && (b.width ?? 0) > window.width*.25);
  const first = body[0];
  if (!first) return;
  const column = window.boxes.filter(b=>sameColumn(first,b,window.width));
  if (excludesDocument(column,bodySize)) return;
  const chapter = column.filter(b=>b.y < first.y && b.y > window.height*.18 &&
    b.height >= bodySize*1.08 && section.test(b.text) && validReadingSection(b.text)).at(-1);
  const start = chapter ?? heading ?? {...first,y:first.y-first.height*1.5};
  const passages = verifiedPassages({...window,boxes:column},start,body);
  if (passages.length < 2) return;
  return {title,...(position ? {position} : {}),...(chapter ? {section:chapter.text} : {}),passages};
}

function titleLine(b:Box) {
  return validReadingDocument(b.text) && !!visibleTopicText(b.text) && !isBrowserChromeLabel(b.text) &&
    !/^[“"‘「『>:：]|[…]|\.{3}|\.pdf$|^\[?\d{4}\.\d{4,5}|^(?:slide|page)\s+\d|^\w+:\/\//iu.test(b.text) &&
    !abstract.test(b.text) && !byline.test(b.text) && !references.test(b.text) && !section.test(b.text) &&
    !citation.test(b.text) && /\p{L}{2}/u.test(b.text);
}

function excludesDocument(column:Box[],bodySize:number) {
  return column.some(b => chatOrResults.test(b.text) || containsSecret(b.text)) ||
    (column.some(b => /^(?:you|user|你|用户)$/iu.test(b.text)) && column.some(b => /^(?:assistant|助手)$/iu.test(b.text))) ||
    column.some(b => references.test(b.text) && b.height >= bodySize*1.2) ||
    column.filter(b => citation.test(b.text)).length >= 2;
}

function verifiedPassages(window:WindowText,start:Box,body:Box[]) {
  const first = body[0];
  if (!first || !body.some(b => Math.abs(b.x-first.x) < window.width*.045 && b.y-first.y > first.height*.6 &&
    b.y-first.y <= Math.max(window.height*.09,first.height*4) && normalize(b.text) !== normalize(first.text))) return [];
  // A centered section heading may introduce a left-aligned paragraph.
  return bodyPassages(window,{...start,x:first.x,height:Math.max(start.height,first.height)}).filter(p => !isPrivateVisibleText(p));
}

function documentInViewer(window:WindowText,prose:Box[],bodySize:number): VisibleDocument | undefined {
  const {width,height,boxes} = window;
  const files = boxes.filter(file => {
    if (!/\.pdf$/iu.test(file.text) || file.y < 10 || file.y >= Math.min(150,height*.18)) return false;
    const row = boxes.filter(b => b.x >= endX(file) && Math.abs(b.y-file.y) <= Math.min(9,file.height*.5));
    const nearby = row.filter(b => b.x-endX(file) <= width*.25 || /^\d{1,3}\s*%$/u.test(b.text));
    return nearby.some(b => /(?:^|\s)\d{1,3}\s*%$/u.test(b.text)) &&
      !!documentFromText(file.text,false,{...window,boxes:nearby})?.position;
  });
  if (files.length !== 1) return;
  const file = files[0], title = file.text;
  if (boxes.some(b => b !== file && /\.pdf$/iu.test(b.text) && Math.abs(b.y-file.y) <= file.height*.5)) return;
  const stem = /^([\p{L}\p{N}][\p{L}\p{N} _()（）'’–—-]*)\.pdf$/iu.exec(title)?.[1];
  if (!stem || !validReadingDocument(title) || isPrivateVisibleText(title)) return;
  const words = (stem.match(/\p{L}{2,}/gu) ?? []).filter(w => !/^(?:untitled|document|file|paper|final|copy|download|scan|version)$/iu.test(w));
  if ((!/\p{Script=Han}{4}/u.test(stem) && words.length < 2) || /^(?:未命名|下载文件|扫描文档|文档副本)/u.test(stem)) return;
  // Reject conflicting page controls anywhere in the same image, and filenames
  // at the top of a list whose next entries continue directly below this one.
  const position = documentFromText(title,false,window)?.position;
  if (!position || position.page < 2 || boxes.some(b => b.y > file.y && b.y-file.y < height*.28 &&
    Math.abs(b.x-file.x) < width*.045 && /\.pdf$/iu.test(b.text))) return;
  const body = prose.filter(b => b.y > file.y + file.height*2 && b.x < width*.50 &&
    (b.width ?? 0) >= width*.24 && endX(b) > width*.42 && b.height <= bodySize*1.35 &&
    !section.test(b.text) && !/\.pdf$/iu.test(b.text));
  if (!body.length) return;
  const first = body[0], column = boxes.filter(b => sameColumn(first,b,width));
  if (excludesDocument(column,bodySize)) return;
  const heading = column.filter(b => b.y < first.y && first.y-b.y <= Math.max(height*.12,b.height*4) &&
    b.y > file.y+file.height && b.height >= bodySize*1.08 && validReadingSection(b.text) &&
    !isPrivateVisibleText(b.text) && section.test(b.text)).at(-1);
  const passages = verifiedPassages({...window,boxes:column},heading ?? file,body);
  if (passages.length) return {title,position,...(heading ? {section:heading.text} : {}),passages};
}

/** Infer only the document visible in these pixels. A headline needs a document
 * landmark and independently readable prose in the same column. No cross-frame state. */
export function visibleDocumentFromText(input: WindowText, app?: string, pageTitle = ''): VisibleDocument | undefined {
  if (!isVisibleDocumentApp(app)) return;
  const {width,height} = input;
  const boxes = input.boxes.filter(b => typeof b.text === 'string' && b.text.trim() &&
    [b.x,b.y,b.height,endX(b)].every(Number.isFinite) && b.height > 0 && b.x >= 0 && endX(b) <= width + 1 &&
    b.y - b.height*.5 >= -1 && b.y + b.height*.5 <= height + 1)
    .map(b => ({...b,text:b.text.trim()})).sort((a,b) => a.y-b.y || a.x-b.x);
  const prose = boxes.filter(b => hasBodyQuote(b.text) && !isPrivateVisibleText(b.text) && !citation.test(b.text));
  if (prose.length < 2) return;
  const heights = prose.map(b => b.height).sort((a,b) => a-b);
  const bodySize = heights[Math.floor((heights.length-1)/2)];
  const native = app && documentInEditor({width,height,boxes},app,pageTitle,prose,bodySize);
  if (native) return native;
  const viewer = documentInViewer({width,height,boxes},prose,bodySize);
  if (viewer) return viewer;
  // Contributor grids can OCR taller than the title. Parallel name columns
  // with visible email bylines above an abstract distinguish this block.
  const abs = boxes.find(b => abstract.test(b.text));
  const authors = abs && boxes.filter(b => b.y < abs.y && b.y > height*.06);
  const name = /^\p{Lu}[\p{L}.'’-]+(?:\s+\p{Lu}[\p{L}.'’-]+){1,3}$/u;
  const grid = authors?.some(b => /\S+@\S+\.\S+/u.test(b.text)) && authors.find(b => name.test(b.text) &&
    authors.some(other => name.test(other.text) && Math.abs(other.y-b.y) < b.height*.45 && other.x-endX(b) > width*.04));
  const headings = boxes.filter(b => !(grid && abs && b.y >= grid.y-grid.height*.45 && b.y < abs.y) &&
    b.y > height*.035 && b.y < height*.75 && b.x > 1 && endX(b) < width-1 &&
    b.height >= bodySize*1.3 && b.height < height*.14 && titleLine(b));
  if (!headings.length) return;
  const largest = Math.max(...headings.map(b => b.height));
  const lines = headings.filter(b => b.height >= largest*.82);
  // A single wrapped headline has successive lines in one column. Two rivals
  // (e.g. result cards, adjacent articles or a second pane) are ambiguous.
  if (lines.some((b,i) => i > 0 && (!sameColumn(b,lines[i-1],width) ||
    b.y-lines[i-1].y < largest*.65 || b.y-lines[i-1].y > largest*1.65))) return;
  const title = lines.map(b => b.text).join(' ');
  if (!validReadingDocument(title) || isPrivateVisibleText(title) ||
    (!/\p{Script=Han}{3}/u.test(title) && (title.match(/\p{L}{2,}/gu) ?? []).length < 2)) return;
  const heading = lines[0], last = lines.at(-1)!;
  const column = boxes.filter(b => sameColumn(heading,b,width));
  if (excludesDocument(column,bodySize)) return;
  const after = column.filter(b => b.y > last.y + last.height*.65);
  const author = after.find(b => byline.test(b.text));
  const headingBelow = after.find(b => abstract.test(b.text) ||
    (section.test(b.text) && b.height >= bodySize*1.08 && validReadingSection(b.text) && !isPrivateVisibleText(b.text)));
  // A byline can precede the chapter heading. Read from that heading unless the
  // article already starts between them.
  const landmark = headingBelow && (!author || !prose.some(b => b.y > author.y && b.y < headingBelow.y)) ? headingBelow : author;
  const repeated = column.some(b => b.y + b.height < heading.y && b.height < heading.height*.85 &&
    normalize(b.text.split(/\s+[|｜–—]\s+/u)[0]) === normalize(title));
  if (!landmark && !repeated) return;
  const start = landmark ?? last;
  const body = after.filter(b => b.y > start.y + start.height*.5 && b.height < largest*.8 && prose.includes(b));
  const first = body[0];
  if (!first || first.y-start.y > Math.max(start.height*6,height*.13)) return;
  const passages = verifiedPassages({width,height,boxes:column},start,body);
  if (!passages.length) return;
  const position = documentFromText(title,false,{width,height,boxes})?.position;
  let visibleSection = landmark && !byline.test(landmark.text) ? landmark.text : undefined;
  if (visibleSection && landmark && paperBrowser(app) && !abstract.test(visibleSection)) {
    // A list of chapter links or a heading inside a recommendation is not the article's location.
    const intervening = after.some(b => b !== landmark && b.y < first.y && !byline.test(b.text));
    if (intervening || landmark.height < bodySize * 1.25) visibleSection = undefined;
  }
  return {title, ...(visibleSection ? {section:visibleSection} : {}), ...(position ? {position} : {}), passages};
}
