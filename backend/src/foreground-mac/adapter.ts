import { createPaperReader } from './paper-reader.ts';
import { createDocumentReader } from './document-reader.ts';
import { createSecureInputProbe, type MacProtectionProbe } from './secure-input.ts';
import { captureModeFor } from '../../../contracts/foreground-recorder.ts';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir, release } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connectForegroundHelper, ForegroundError, type ForegroundCapture, type ForegroundOptions } from './ipc.ts';

export type { ForegroundFrame, ForegroundCapture, ForegroundOptions } from './ipc.ts';
export { ForegroundError } from './ipc.ts';
const run = promisify(execFile);
const directory = dirname(fileURLToPath(import.meta.url));
const cache = join(homedir(), 'Library', 'Caches', 'FocusDesk', 'ForegroundCapture');
const appName = 'FocusDesk Screen Recorder.app';
const bundleIdentifier = 'app.focusdesk.ScreenRecorder';
const app = join(cache, appName);
const swift = join(directory, 'FocusDeskCapture.swift');
const plist = join(directory, 'Info.plist');
const unsupported = '前台自动记录需要 macOS 14 或更新版本。';
const toolsMissing = '首次使用需要 Apple Command Line Tools。安装后重新开始记录即可。';

function supportedOS(): boolean { return process.platform === 'darwin' && Number(release().split('.')[0]) >= 23; }
async function buildKey() {
  const [source, info] = await Promise.all([readFile(swift), readFile(plist)]);
  return createHash('sha256').update(source).update(info).update(process.arch + ':mac14-release-v1').digest('hex');
}
const selectionPath = join(cache,'screen-recorder-selection.json');
const legacyApp = join(cache,'FocusDesk Capture.app');
const legacyStable = join(homedir(),'Applications','FocusDesk Capture.app');
const legacyBuild = '8d45181314f52dbb106c82aef75eb8d1497d2e02062fb25be5f804489888d790';
const legacyCDHash = '2ea7e25cdb5a2d805bbe6d1037c54f8207d58528';
const updateRequired = () => new ForegroundError('HELPER_UPDATE_REQUIRED', '已选择的 FocusDesk Screen Recorder 身份或记录不一致。请检查已授权版本，现有助手已保留。');
interface HelperSelection {
  schemaVersion:1; appPath:string; bundleIdentifier:string; buildKey:string;
  executableSha256:string; cdhash:string; receiptPath:string; receiptSha256:string;
}
/** A selected generation is attested by both its index and immutable receipt. */
export function validForegroundSelection(value:unknown, rawReceipt:unknown, key:string): value is HelperSelection {
  if (!value || typeof value!=='object' || Array.isArray(value) || !rawReceipt || typeof rawReceipt!=='object' || Array.isArray(rawReceipt)) return false;
  const index=value as HelperSelection, receipt=rawReceipt as Record<string,unknown>;
  const fields=['schemaVersion','appPath','bundleIdentifier','buildKey','executableSha256','cdhash','receiptPath','receiptSha256'];
  if (Object.keys(index).length!==fields.length || fields.some(field=>!Object.hasOwn(index,field)) ||
      index.schemaVersion!==1 || receipt.schemaVersion!==1 || receipt.displayName!=='FocusDesk Screen Recorder' ||
      index.bundleIdentifier!==bundleIdentifier || index.buildKey!==key || !/^[0-9a-f]{64}$/u.test(index.buildKey) ||
      !/^[0-9a-f]{64}$/u.test(index.executableSha256) || !/^[0-9a-f]{40}$/u.test(index.cdhash) || !/^[0-9a-f]{64}$/u.test(index.receiptSha256) ||
      typeof index.appPath!=='string' || typeof index.receiptPath!=='string' || !isAbsolute(index.appPath) || !isAbsolute(index.receiptPath) ||
      !index.appPath.endsWith('/'+appName) || dirname(index.appPath)!==dirname(index.receiptPath)) return false;
  return ['appPath','bundleIdentifier','buildKey','executableSha256','cdhash'].every(field=>receipt[field]===index[field as keyof HelperSelection]);
}
async function exists(path:string) {
  try { await lstat(path); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return false;
    throw error;
  }
}
async function selected() { return await exists(selectionPath) || await exists(app); }
async function signing(appPath:string, identifier:string, expectedCDHash?:string) {
  await run('/usr/bin/codesign',['--verify','--strict',appPath],{timeout:5000});
  const {stderr}=await run('/usr/bin/codesign',['-d','--verbose=4',appPath],{timeout:5000});
  const lines=stderr.split('\n');
  if (!lines.includes('Identifier='+identifier)) return;
  const cdhash=lines.find(line=>line.startsWith('CDHash='))?.slice(7);
  return cdhash && (!expectedCDHash || cdhash===expectedCDHash) ? cdhash : undefined;
}
async function legacyCurrent():Promise<boolean> {
  try {
    if (!(await lstat(legacyApp)).isSymbolicLink() || (await lstat(legacyStable)).isSymbolicLink() ||
        await realpath(legacyApp)!==legacyStable || await readFile(join(legacyApp,'Contents/Resources/build-key'),'utf8')!==legacyBuild) return false;
    await access(join(legacyApp,'Contents/MacOS/FocusDeskCapture'),constants.X_OK);
    return !!await signing(legacyApp,'app.focusdesk.ForegroundCapture',legacyCDHash);
  } catch { return false; }
}
export async function verifySelectedForegroundHelper(key:string, indexFile=selectionPath, launchPath=app):Promise<boolean> {
  try {
    const indexInfo=await lstat(indexFile);
    if (indexInfo.isSymbolicLink() || indexInfo.uid!==process.getuid?.()) return false;
    const index=JSON.parse(await readFile(indexFile,'utf8')) as HelperSelection;
    if (typeof index.receiptPath!=='string') return false;
    const receiptInfo=await lstat(index.receiptPath);
    if (receiptInfo.isSymbolicLink() || receiptInfo.uid!==process.getuid?.()) return false;
    const receipt=await readFile(index.receiptPath);
    if (createHash('sha256').update(receipt).digest('hex')!==index.receiptSha256 || !validForegroundSelection(index,JSON.parse(receipt.toString('utf8')),key) ||
        await realpath(launchPath)!==index.appPath || (await lstat(index.appPath)).isSymbolicLink() ||
        await readFile(join(launchPath,'Contents/Resources/build-key'),'utf8')!==key) return false;
    const binary=join(launchPath,'Contents/MacOS/FocusDeskCapture');
    await access(binary,constants.X_OK);
    if (createHash('sha256').update(await readFile(binary)).digest('hex')!==index.executableSha256) return false;
    return !!await signing(launchPath,bundleIdentifier,index.cdhash);
  } catch { return false; }
}
async function current(key:string) { return verifySelectedForegroundHelper(key); }
async function indexFreshHelper(key:string) {
  const executable=join(app,'Contents/MacOS/FocusDeskCapture');
  const cdhash=await signing(app,bundleIdentifier);
  if (!cdhash) throw updateRequired();
  const identity={schemaVersion:1,appPath:await realpath(app),bundleIdentifier,displayName:'FocusDesk Screen Recorder',buildKey:key,
    executableSha256:createHash('sha256').update(await readFile(executable)).digest('hex'),cdhash};
  const receiptPath=join(cache,'identity.json');
  const receipt=JSON.stringify(identity,null,2)+'\n';
  await writeFile(receiptPath,receipt,{mode:0o600,flag:'wx'});
  const index={schemaVersion:1,appPath:identity.appPath,bundleIdentifier,buildKey:key,executableSha256:identity.executableSha256,cdhash,
    receiptPath,receiptSha256:createHash('sha256').update(receipt).digest('hex')};
  await writeFile(selectionPath,JSON.stringify(index,null,2)+'\n',{mode:0o600,flag:'wx'});
}
async function compiler() {
  try {
    // Check the selected toolchain before xcrun so discovery never opens an installer.
    await run('/usr/bin/xcode-select', ['-p'], {timeout:4000});
    const {stdout} = await run('/usr/bin/xcrun', ['--sdk','macosx','--find','swiftc'], {timeout:5000});
    return stdout.trim();
  } catch { throw new ForegroundError('DEVELOPER_TOOLS', toolsMissing); }
}
export async function foregroundSupport(): Promise<{supported: boolean; message: string}> {
  if (!supportedOS()) return {supported:false, message:unsupported};
  try {
    if (!await current(await buildKey())) {
      if (await selected()) throw updateRequired();
      if (!await legacyCurrent()) await compiler();
    }
    return {supported:true, message:'可跟随当前前台应用。首次开始时由 macOS 请求录屏权限。'};
  } catch (error) { return {supported:false, message:error instanceof ForegroundError ? error.message : '当前版本缺少前台采集助手。'}; }
}

/** Build under a Darwin lock, even when two local Hubs start at the same time. */
async function buildLocked() {
  const key = await buildKey();
  if (await current(key)) return;
  if (await selected()) throw updateRequired();
  const binary = await compiler();
  const stage = await mkdtemp(join(cache, 'build-'));
  const candidate = join(stage, appName);
  const contents = join(candidate, 'Contents');
  try {
    await mkdir(join(contents,'MacOS'),{recursive:true});
    await mkdir(join(contents,'Resources'));
    await Promise.all([copyFile(plist,join(contents,'Info.plist')),writeFile(join(contents,'Resources/build-key'),key)]);
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    const { stdout } = await run('/usr/bin/xcrun',['--sdk','macosx','--show-sdk-path'],{timeout:5000});
    await run(binary,['-swift-version','5','-parse-as-library','-O','-target',arch+'-apple-macosx14.0','-sdk',stdout.trim(),swift,'-o',join(contents,'MacOS/FocusDeskCapture')],{timeout:120_000,maxBuffer:256_000});
    await run('/usr/bin/codesign',['--force','--sign','-','--identifier',bundleIdentifier,candidate],{timeout:15_000});
    await run('/usr/bin/codesign',['--verify','--strict',candidate],{timeout:5000});
    if (await selected()) throw updateRequired();
    // A fresh explicit first start only. Never replace an already selected app.
    await rename(candidate,app);
    await indexFreshHelper(key);
  } finally { await rm(stage,{recursive:true,force:true}); }
}
export async function prepareForegroundHelper(): Promise<string> {
  if (!supportedOS()) throw new ForegroundError('UNSUPPORTED', unsupported);
  if (await current(await buildKey())) return app;
  if (await selected()) throw updateRequired();
  // Before explicit new-generation selection only, retain the exact approved old helper.
  if (await legacyCurrent()) return legacyApp;
  await compiler();
  await mkdir(cache,{recursive:true,mode:0o700});
  const info = await lstat(cache);
  if (!info.isDirectory() || info.uid !== process.getuid?.()) throw new ForegroundError('BUILD','采集助手缓存目录不可用。');
  await chmod(cache,0o700);
  try {
    await run('/usr/bin/lockf',['-k','-t','120',join(cache,'.build.lock'),process.execPath,fileURLToPath(import.meta.url),'--build-locked'],{timeout:150_000,maxBuffer:256_000});
  } catch { throw new ForegroundError('BUILD','未能编译本机采集助手。请检查 Apple Command Line Tools 与 macOS 14 或更新的 SDK。'); }
  return app;
}
export async function openForegroundCapture(options: ForegroundOptions = {}): Promise<ForegroundCapture> {
  if (options.signal?.aborted) throw new ForegroundError('ABORTED', '已停止本次前台记录。');
  const helper = await prepareForegroundHelper();
  const device = await connectForegroundHelper(options, async socket => {
    try { await run('/usr/bin/open',['-g','-n','-a',helper,'--args','--session',socket],{timeout:10_000}); }
    catch { throw new ForegroundError('LAUNCH','macOS 未能打开 FocusDesk Capture。请检查本机应用权限后重试。'); }
  });
  return withMacFrameReaders(device);
}

export function withMacFrameReaders(device: ForegroundCapture, secureInput: MacProtectionProbe = createSecureInputProbe()): ForegroundCapture {
  const readPaperHeader = createPaperReader();
  const readDocument = createDocumentReader();
  return { close() { secureInput.close(); return device.close(); }, async capture(signal, rules) {
    const frame = await device.capture(signal, rules);
    if (!frame) {
      if (signal?.aborted) return null;
      try {
        const state = secureInput.state ? await secureInput.state(signal) : {secureInput:await secureInput.active(signal),screenLocked:false};
        if (signal?.aborted) return null;
        // Preserve existing secure-input attribution if both protection signals are positive.
        if (state?.secureInput === true) return {kind:'unavailable',reason:'secure-input'};
        if (state?.secureInput === false && state.screenLocked === true) return {kind:'unavailable',reason:'screen-locked'};
      } catch { /* Missing or unreadable protection services do not explain an empty frame. */ }
      return null;
    }
    if ('kind' in frame && frame.kind === 'unavailable') return frame;
    const mode = captureModeFor(frame.app, rules);
    if (mode === 'skip') return null;
    if (mode === 'time-only') return {kind:'app-only',app:frame.app,reason:'policy'};
    // Header readers use positions in a whole window. Partial samples go straight to visible-content analysis.
    if ('kind' in frame || frame.partial) return frame;
    const paperFrame = await readPaperHeader(frame, signal);
    // The native helper confirmed the foreground app. A translation panel or a changing paper invalidates its content only.
    return paperFrame ? readDocument(paperFrame, signal) : {kind:'app-only',app:frame.app,reason:'obscured'};
  }};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--build-locked') await buildLocked();
  else if (process.argv[2] === '--prepare') console.log(await prepareForegroundHelper());
}
