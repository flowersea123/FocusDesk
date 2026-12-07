import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validReadingDocument, validReadingPosition, validReadingSection } from '../../../contracts/screen-checkpoint.ts';
import type { ForegroundFrame } from '../foreground-recorder.ts';
import { materialWindowTitle } from '../study-material.ts';

type Box = { text: string; x: number; y: number; height: number; width?: number; interior?:true; parentText?:string; interfaceOnly?:true };
export type WindowText = { width: number; height: number; boxes: Box[] };
export const browserAddressText = (text: string) => text.trim().replace(/^(?:[-—–·]+|(?:[×✕X]\s+)?[°○◯])\s+/u,'').replace(/\s*\/\s*/gu,'/');
const script = fileURLToPath(new URL('./paper-header.js', import.meta.url));
const presentationApp = /^(?:Microsoft PowerPoint|PowerPoint|POWERPNT|Keynote|WPS(?: Office)?|WPS 演示|wpp|LibreOffice Impress)(?:\.exe)?$/iu;

function documentTitle(frame: ForegroundFrame) {
  const namedFile = materialWindowTitle(frame.pageTitle, frame.app);
  if (namedFile) return namedFile;
  const title = frame.pageTitle?.trim().replace(/\s+[–—-]\s+(?:PowerPoint|Keynote|Google Chrome|Microsoft Edge|Firefox|Safari|WPS(?: Office)?|Preview|预览)$/iu, '');
  if (!validReadingDocument(title)) return;
  if (presentationApp.test(frame.app) && !/^(?:PowerPoint|Keynote|WPS(?: Office)?|(?:presentation|untitled|演示文稿|未命名)(?:\s*\d+)?)$/iu.test(title)) return title;
}

export function documentFromText(title: string, isPresentation: boolean, { width, height, boxes }: WindowText) {
  const counters = boxes.flatMap(box => {
    const text = box.text.trim().normalize('NFKC');
    const nearWindowEdge = box.y < Math.min(150, height * .18) || box.y > height * .90;
    // A complete label can share an OCR box with the neighboring zoom percentage.
    const labelText = text.replace(/\s+\d{1,3}\s*%$/u,'');
    const label = nearWindowEdge && /^(?:(?:slide|page)\s+([1-9]\d{0,4})\s*(?:of|\/)\s*([1-9]\d{0,4})|第?\s*([1-9]\d{0,4})\s*(?:页|张)?\s*(?:\/\s*(?:共\s*)?|[,，]?\s*共\s*)([1-9]\d{0,4})\s*(?:页|张))$/iu.exec(labelText);
    const bare = /^([1-9]\d{0,4})\s*\/\s*([1-9]\d{0,4})$/u.exec(text);
    const nearViewerControls = box.y < Math.min(170, height * .22) && boxes.some(other =>
      /^\d{2,3}\s*%$/u.test(other.text.trim()) && Math.abs(box.y - other.y) <= 8 && Math.abs(box.x - other.x) < 220);
    const match = label ?? (nearViewerControls ? bare : null);
    if (!match) return [];
    const position = { page: Number(match[1] ?? match[3]), total: Number(match[2] ?? match[4]) };
    return validReadingPosition(position) ? [position] : [];
  });
  const first = counters[0];
  const position = first && counters.every(counter => counter.page === first.page && counter.total === first.total) ? first : undefined;
  // Presentation editors may repeat their slide text in the left thumbnail pane.
  // Prefer a distinctly larger heading inside the upper half of the main canvas.
  const candidates = boxes.filter(box => box.x >= width * .18 && box.y >= Math.max(92, height * .16) && box.y < height * .48 &&
    box.height >= height * .022 && validReadingSection(box.text.trim()) && /\p{L}{2}/u.test(box.text) &&
    !/\.(?:pdf|pptx?)$|^(?:slide|page|第)\s*\d/iu.test(box.text));
  const section = isPresentation ? candidates.sort((a,b) => b.height - a.height || a.y - b.y)[0]?.text.trim() : undefined;
  return position || section ? { title, ...(section ? { section } : {}), ...(position ? { position } : {}) } : undefined;
}

export function recognizeWindowText(image: string, signal?: AbortSignal, mode: 'window'|'visible-crop' = 'window'): Promise<WindowText | undefined> {
  if (process.platform === 'win32') return import('../foreground-platform/windows-text.ts').then(({recognizeWindowsText}) => recognizeWindowsText(image,signal));
  if (process.platform !== 'darwin') return Promise.resolve(undefined);
  return new Promise(resolve => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', script, mode], {
      timeout: 5500, killSignal: 'SIGKILL', maxBuffer: 120_000, signal,
    }, (error, stdout) => {
      if (error) return resolve(undefined);
      try {
        const result = JSON.parse(stdout) as WindowText;
        resolve(result.width > 0 && result.height > 0 && Array.isArray(result.boxes) ? result : undefined);
      } catch { resolve(undefined); }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'));
  });
}

/** Extract document controls and a possible slide heading from the existing frame. */
export function createDocumentReader(recognize = recognizeWindowText) {
  let recent: { digest: string; key: string; retryAt: number; blocked?:true; document?: ForegroundFrame['document'] } | undefined;
  return async (frame: ForegroundFrame, signal?: AbortSignal): Promise<ForegroundFrame> => {
    if (frame.partial || frame.paper || frame.paperTitleContradicted || signal?.aborted) return frame;
    const title = documentTitle(frame);
    const {isVisibleDocumentApp} = await import('./visible-document.ts');
    if (!title && !isVisibleDocumentApp(frame.app)) return frame;
    const digest = createHash('sha256').update(frame.image).digest('hex');
    if (!recent || recent.digest !== digest || recent.key !== frame.pageKey || Date.now() >= recent.retryAt) {
      const text = await recognize(frame.image, signal);
      signal?.throwIfAborted();
      const {documentInFrame,blockedDocumentSurface} = await import('./web-document.ts');
      const blocked=text && blockedDocumentSurface(text);
      recent = { digest, key: frame.pageKey, retryAt: text ? Infinity : Date.now() + 15_000,
        ...(blocked ? {blocked:true} : {}),
        document: text && !blocked ? (documentInFrame(frame,text) ?? (title ? documentFromText(title,
          presentationApp.test(frame.app) || /\.(?:pptx?|ppsx?|odp|key)$/iu.test(title), text) : undefined)) : undefined };
    }
    return recent.blocked ? {...frame,documentSurfaceBlocked:true} : recent.document ? { ...frame, document: recent.document } : frame;
  };
}
