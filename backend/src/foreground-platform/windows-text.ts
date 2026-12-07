import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WindowText } from '../foreground-mac/document-reader.ts';

const script = fileURLToPath(new URL('./windows-ocr.ps1', import.meta.url));
let command: Promise<string> | undefined;

/** Validate the native layout before it can corroborate material or privacy decisions. */
export function windowsTextLayout(value: unknown): WindowText | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as WindowText;
  if (!Number.isInteger(row.width) || !Number.isInteger(row.height) || row.width < 1 || row.height < 1 ||
      row.width > 8192 || row.height > 8192 || !Array.isArray(row.boxes) || row.boxes.length > 100) return;
  const boxes: WindowText['boxes'] = [];
  for (const box of row.boxes) {
    if (!box || typeof box.text !== 'string' || !box.text.trim() || box.text.length > 240 ||
        /[\p{Cc}\p{Zl}\p{Zp}]/u.test(box.text) ||
        ![box.x,box.y,box.width,box.height].every(n => typeof n === 'number' && Number.isFinite(n)) ||
        box.x < 0 || box.width! <= 0 || box.height <= 0 || box.x + box.width! > row.width + 1 ||
        box.y - box.height / 2 < -1 || box.y + box.height / 2 > row.height + 1) return;
    // Copy only native text and geometry. Native output cannot assert provenance flags.
    boxes.push({text:box.text,x:box.x,y:box.y,width:box.width,height:box.height});
  }
  return {width:row.width,height:row.height,boxes};
}

/** Windows' local OCR reads only the JPEG already supplied by the visible recorder. */
export async function recognizeWindowsText(image: string, signal?: AbortSignal): Promise<WindowText | undefined> {
  if (process.platform !== 'win32' || signal?.aborted ||
      !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/u.test(image) || image.length > 1_398_140) return;
  let source: string;
  try { source = await (command ??= readFile(script, 'utf8')); } catch { command = undefined; return; }
  if (signal?.aborted) return;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => {
    // Run bundled commands normally; no ExecutionPolicy override, elevation or profile changes.
    // Restricted script-file policy does not prevent normal interactive commands. Application
    // control / constrained language failures abstain without switching to another OCR provider.
    const child = execFile(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',source], {
      timeout:5500,killSignal:'SIGKILL',maxBuffer:120_000,signal,windowsHide:true,encoding:'utf8',
    }, (error, stdout) => {
      if (error || signal?.aborted) return resolve(undefined);
      try { resolve(windowsTextLayout(JSON.parse(stdout))); } catch { resolve(undefined); }
    });
    child.stdin?.on('error', () => {});
    // Image bytes never appear in process arguments, files or diagnostic logs.
    child.stdin?.end(image.slice(image.indexOf(',') + 1));
  });
}
