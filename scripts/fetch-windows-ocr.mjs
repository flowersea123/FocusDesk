// Build-time-only acquisition. Installed OCR reads its pinned files without network access.
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import lock from '../installer/windows-ocr-lock.json' with { type: 'json' };
import { DEFAULT_TOOL_CACHE, fileSha256, regularFile, verifiedDownload } from './fetch-runtime.mjs';

export const WINDOWS_OCR_LOCK = Object.freeze(lock);
export const DEFAULT_WINDOWS_OCR_CACHE = path.join(DEFAULT_TOOL_CACHE, 'windows-ocr');
export function windowsOcrManifest(spec = lock) {
  return { format: spec.format, platform: spec.platform, engine: spec.engine, version: spec.version,
    languages: spec.languages, tessdataCommit: spec.tessdataCommit,
    files: spec.files.map(({ path, bytes, sha256, source, license }) => ({ path, bytes, sha256, source, license })) };
}
function checkBytes(bytes, spec) {
  if (bytes.length !== spec.bytes || createHash('sha256').update(bytes).digest('hex') !== spec.sha256)
    throw Error('Windows OCR asset hash/size mismatch: ' + spec.path);
}
/** Extract only named regular files from the checksum-verified npm tar, with bounded decompression. */
export function extractCoreEntries(archive, spec = lock) {
  if (archive.length !== spec.archive.bytes || createHash('sha256').update(archive).digest('hex') !== spec.archive.sha256 ||
      'sha512-' + createHash('sha512').update(archive).digest('base64') !== spec.archive.integrity)
    throw Error('Windows OCR npm archive differs from pinned integrity.');
  const tar = gunzipSync(archive, { maxOutputLength: 64 * 1024 * 1024 });
  const wanted = new Map(spec.files.filter(file => file.archivePath).map(file => [file.archivePath, file]));
  const result = new Map();
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(value => value === 0)) break;
    const text = (start, length) => header.toString('utf8', start, start + length).replace(/\0.*$/s, '');
    const sizeText = text(124, 12).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw Error('Invalid OCR npm tar entry size.');
    const size = Number.parseInt(sizeText, 8), start = offset + 512;
    if (!Number.isSafeInteger(size) || size < 0 || start + size > tar.length) throw Error('Truncated OCR npm tar.');
    const name = (text(345, 155) ? text(345, 155) + '/' : '') + text(0, 100);
    const file = wanted.get(name);
    if (file) {
      if (![0, 48].includes(header[156]) || result.has(file.path)) throw Error('Unexpected OCR npm entry type or duplicate.');
      const bytes = tar.subarray(start, start + size);
      checkBytes(bytes, file); result.set(file.path, bytes);
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  if (result.size !== wanted.size) throw Error('Missing required scalar LSTM entry in OCR npm archive.');
  return result;
}
export async function validateWindowsOcrAssets(directory, spec = lock) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Expected a regular Windows OCR assets directory.');
  const expected = [...spec.files.map(file => file.path), 'manifest.json'].sort();
  const names = (await readdir(directory)).sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) throw Error('Missing or unexpected Windows OCR asset files.');
  await regularFile(path.join(directory, 'manifest.json'));
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(windowsOcrManifest(spec))) throw Error('Windows OCR manifest differs from lock.');
  for (const file of spec.files) {
    const filename = path.join(directory, file.path);
    await regularFile(filename);
    if ((await lstat(filename)).size !== file.bytes || await fileSha256(filename) !== file.sha256)
      throw Error('Windows OCR asset hash/size mismatch: ' + file.path);
  }
  return { directory: path.resolve(directory), manifest, files: expected };
}
export async function ensureWindowsOcrAssets({ cacheDir = DEFAULT_WINDOWS_OCR_CACHE, fetchImpl = fetch } = {}) {
  const cache = path.resolve(cacheDir), assets = path.join(cache, 'assets');
  let existing;
  try { existing = await lstat(assets); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (existing) return await validateWindowsOcrAssets(assets);
  await mkdir(cache, { recursive: true });
  const archive = await verifiedDownload({ url: lock.archive.url, filename: path.join(cache, 'downloads', lock.archive.name),
    expectedSha256: lock.archive.sha256, fetchImpl });
  const core = extractCoreEntries(await readFile(archive));
  const downloads = new Map();
  for (const file of lock.files.filter(item => !item.archivePath)) {
    const filename = await verifiedDownload({ url: file.source, filename: path.join(cache, 'downloads', file.downloadName),
      expectedSha256: file.sha256, fetchImpl });
    downloads.set(file.path, filename);
  }
  const temporary = await mkdtemp(path.join(cache, '.assets-'));
  try {
    for (const file of lock.files) {
      const destination = path.join(temporary, file.path);
      if (file.archivePath) await writeFile(destination, core.get(file.path), { flag: 'wx' });
      else await copyFile(downloads.get(file.path), destination, constants.COPYFILE_EXCL);
    }
    await writeFile(path.join(temporary, 'manifest.json'), JSON.stringify(windowsOcrManifest(), null, 2) + '\n', { flag: 'wx' });
    await validateWindowsOcrAssets(temporary);
    await rename(temporary, assets);
    return await validateWindowsOcrAssets(assets);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
export async function stageWindowsOcrAssets({ destination, assetsDir, cacheDir } = {}) {
  const assets = assetsDir ? await validateWindowsOcrAssets(path.resolve(assetsDir)) : await ensureWindowsOcrAssets({ cacheDir });
  await mkdir(path.dirname(destination), { recursive: true });
  await mkdir(destination);
  for (const file of assets.files) await copyFile(path.join(assets.directory, file), path.join(destination, file), constants.COPYFILE_EXCL);
  return await validateWindowsOcrAssets(destination);
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--cache-dir')) throw Error('Usage: node scripts/fetch-windows-ocr.mjs [--cache-dir PATH]');
  const result = await ensureWindowsOcrAssets({ cacheDir: args[1] });
  console.log(JSON.stringify({ directory: result.directory, files: result.files, bytes: lock.files.reduce((sum, file) => sum + file.bytes, 0) }, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
