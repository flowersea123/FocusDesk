import { spawn } from 'node:child_process';
import { once } from 'node:events';

export interface MacProtectionState {
  secureInput: boolean;
  screenLocked: boolean;
}
export interface MacProtectionProbe {
  active(signal?: AbortSignal): Promise<boolean>;
  state?(signal?: AbortSignal): Promise<MacProtectionState>;
  close(): void;
}

// Shared verbatim with synthetic CF tests. Only system types and four session
// fields are inspected; no names, windows, contents or session rows leave JXA.
export const consoleLockDetector = `
function present(object) {
  return !!object && !(typeof object.isNil === 'function' && object.isNil());
}
function hasType(object, type) {
  return present(object) && Number($.CFGetTypeID(object)) === Number(type);
}
function confirmedLockFromRows(rows, currentUID) {
  if (!hasType(rows, $.CFArrayGetTypeID())) return false;
  var n = Number($.CFArrayGetCount(rows));
  var ownConsole, found = 0;
  for (var i = 0; i < n; i++) {
    var row = rows.objectAtIndex(i);
    if (!hasType(row, $.CFDictionaryGetTypeID())) return false;
    var onConsole = row.objectForKey('kCGSSessionOnConsoleKey');
    if (!hasType(onConsole, $.CFBooleanGetTypeID())) return false;
    if (ObjC.unwrap(onConsole) === true) { found++; ownConsole = row; }
  }
  if (found !== 1) return false;
  var owner = ownConsole.objectForKey('kCGSSessionUserIDKey');
  var done = ownConsole.objectForKey('kCGSessionLoginDoneKey');
  var locked = ownConsole.objectForKey('CGSSessionScreenIsLocked');
  if (!hasType(owner, $.CFNumberGetTypeID())) return false;
  var uid = ObjC.unwrap(owner);
  return Number.isSafeInteger(uid) && uid === currentUID &&
    hasType(done, $.CFBooleanGetTypeID()) && ObjC.unwrap(done) === true &&
    hasType(locked, $.CFBooleanGetTypeID()) && ObjC.unwrap(locked) === true;
}
function confirmedCurrentConsoleLock() {
  if (!consoleAvailable) return false;
  var root = 0;
  try {
    root = $.IORegistryGetRootEntry(0);
    if (!root) return false;
    var rows = $.IORegistryEntryCreateCFProperty(root, $('IOConsoleUsers'), null, 0);
    return confirmedLockFromRows(rows, Number($.getuid()));
  } catch (_) { return false; }
  finally { if (root) $.IOObjectRelease(root); }
}`;

// One request byte returns two bits: secure input (1), confirmed screen lock (2).
// Optional IOKit failure cannot disable the pre-existing Carbon protection bit.
export const macProtectionScript = `
ObjC.import('Carbon');
ObjC.import('Foundation');
ObjC.bindFunction('IsSecureEventInputEnabled', ['unsigned char', []]);
var consoleAvailable = false;
try {
  ObjC.import('CoreFoundation');
  ObjC.import('IOKit');
  ObjC.bindFunction('getuid', ['unsigned int', []]);
  consoleAvailable = true;
} catch (_) {}
${consoleLockDetector}
function run() {
  var input = $.NSFileHandle.fileHandleWithStandardInput;
  var output = $.NSFileHandle.fileHandleWithStandardOutput;
  var bytes = ['0','1','2','3'].map(function(value) { return $(value).dataUsingEncoding($.NSUTF8StringEncoding); });
  while (Number(input.readDataOfLength(1).length)) {
    var secure = $.IsSecureEventInputEnabled() ? 1 : 0;
    var locked = !secure && confirmedCurrentConsoleLock() ? 2 : 0;
    output.writeData(bytes[secure + locked]);
  }
}`;

const launchProbe = () => spawn('/usr/bin/osascript', ['-l','JavaScript','-e',macProtectionScript], {stdio:['pipe','pipe','ignore']});
// Bound bridge allocations even when an unavailable screen remains unchanged all day.
const maxQueriesPerWorker = 128;
function startProbe(launch: typeof launchProbe) {
  const child = launch();
  const ended = new AbortController();
  const finish = () => ended.abort();
  child.once('error', finish);
  child.once('close', finish);
  child.stdin.on('error', finish);
  return {child, ended, queries:0};
}
function neutral(): MacProtectionState { return {secureInput:false,screenLocked:false}; }

export function createSecureInputProbe(launch = launchProbe) {
  let worker: ReturnType<typeof startProbe> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let closed = false;
  function release() {
    clearTimeout(idle);
    worker?.ended.abort();
    worker?.child.stdin.end();
    worker?.child.kill();
    worker = undefined;
  }
  async function state(signal?: AbortSignal): Promise<MacProtectionState> {
    if (closed || pending || signal?.aborted) return neutral();
    pending = true;
    clearTimeout(idle);
    try {
      if (worker?.ended.signal.aborted) release();
      worker ??= startProbe(launch);
      const signals = [worker.ended.signal, AbortSignal.timeout(1500)];
      if (signal) signals.push(signal);
      const reply = once(worker.child.stdout, 'data', {signal:AbortSignal.any(signals)});
      worker.child.stdin.write('?');
      const [byte] = await reply;
      if (!closed && !signal?.aborted && Buffer.isBuffer(byte) && byte.length === 1 && byte[0] >= 48 && byte[0] <= 51) {
        const bits = byte[0] - 48;
        return {secureInput:!!(bits & 1),screenLocked:!!(bits & 2)};
      }
      release();
      return neutral();
    } catch {
      release();
      return neutral();
    } finally {
      pending = false;
      if (worker && ++worker.queries >= maxQueriesPerWorker) release();
      if (worker) idle = setTimeout(release, 20_000).unref();
    }
  }
  return {
    state,
    async active(signal?: AbortSignal): Promise<boolean> { return (await state(signal)).secureInput; },
    close() { closed = true; release(); },
  };
}
