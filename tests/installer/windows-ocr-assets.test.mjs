import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { extractCoreEntries, validateWindowsOcrAssets, windowsOcrManifest, WINDOWS_OCR_LOCK } from '../../scripts/fetch-windows-ocr.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
function fixtureArchive(content = Buffer.from('SCALAR_CORE_FIXTURE')) {
  const name = 'package/tesseract-core-lstm.js';
  const header = Buffer.alloc(512);
  header.write(name); header.write(content.length.toString(8).padStart(11, '0') + '\0', 124); header[156] = 48;
  const archive = gzipSync(Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512), Buffer.alloc(1024)]));
  const spec = { format: 1, platform: 'win32', engine: 'tesseract.js-core', version: 'fixture', languages: ['eng', 'chi_sim'],
    tessdataCommit: 'fixture', archive: { bytes: archive.length, sha256: hash(archive),
      integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64') },
    files: [{ path: 'tesseract-core-lstm.cjs', archivePath: name, bytes: content.length,
      sha256: hash(content), source: 'https://example.invalid/fixture', license: 'Apache-2.0' }] };
  return { archive, spec, content };
}
test('pinned offline OCR consists of one external scalar LSTM core and exactly English/Simplified Chinese', () => {
  assert.deepEqual(WINDOWS_OCR_LOCK.languages, ['eng', 'chi_sim']);
  assert.equal(WINDOWS_OCR_LOCK.version, '6.0.0');
  assert.match(WINDOWS_OCR_LOCK.archive.url, /^https:\/\/registry\.npmjs\.org\/tesseract\.js-core\/-\/tesseract\.js-core-6\.0\.0\.tgz$/);
  assert.equal(WINDOWS_OCR_LOCK.tessdataCommit.length, 40);
  assert.deepEqual(WINDOWS_OCR_LOCK.files.map(file => file.path).sort(), [
    'CORE-LICENSE.txt', 'TESSDATA-LICENSE.txt', 'chi_sim.traineddata', 'eng.traineddata',
    'tesseract-core-lstm.cjs', 'tesseract-core-lstm.wasm']);
  assert.ok(WINDOWS_OCR_LOCK.files.reduce((sum, file) => sum + file.bytes, 0) < 10 * 1024 * 1024);
});
test('npm core extraction enforces archive integrity, exact selected entry and per-file hash', () => {
  const { archive, spec, content } = fixtureArchive();
  assert.deepEqual(extractCoreEntries(archive, spec).get('tesseract-core-lstm.cjs'), content);
  assert.throws(() => extractCoreEntries(Buffer.from('corrupt'), spec), /pinned integrity/);
  const wrongFile = structuredClone(spec); wrongFile.files[0].sha256 = '0'.repeat(64);
  assert.throws(() => extractCoreEntries(archive, wrongFile), /hash\/size mismatch/);
  const missing = structuredClone(spec); missing.files[0].archivePath = 'package/missing.js';
  assert.throws(() => extractCoreEntries(archive, missing), /Missing required/);
});
test('prepared assets reject missing resources, private extras, tampering and symlinks', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'focusdesk-ocr-assets-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { spec, content } = fixtureArchive();
  const core = path.join(directory, spec.files[0].path);
  await writeFile(core, content);
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(windowsOcrManifest(spec)));
  assert.equal((await validateWindowsOcrAssets(directory, spec)).files.length, 2);
  await writeFile(core, 'tampered');
  await assert.rejects(validateWindowsOcrAssets(directory, spec), /hash\/size mismatch/);
  await writeFile(core, content);
  const privateFile = path.join(directory, 'personal.eml');
  await writeFile(privateFile, 'PRIVATE_TEST_SENTINEL');
  await assert.rejects(validateWindowsOcrAssets(directory, spec), /unexpected/);
  await rm(privateFile);
  await rm(core);
  await assert.rejects(validateWindowsOcrAssets(directory, spec), /Missing/);
  const outside = path.join(directory, 'original');
  await writeFile(outside, content);
  try { await symlink(outside, core); } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      t.diagnostic('Windows runner cannot create file symlinks; other integrity cases completed.'); return;
    }
    throw error;
  }
  await rm(outside);
  await assert.rejects(validateWindowsOcrAssets(directory, spec), /regular file/);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8')).platform, 'win32');
});
