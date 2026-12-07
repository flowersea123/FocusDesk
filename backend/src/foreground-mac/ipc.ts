import { rulesForNativeCapture, validCaptureApp, type AppCaptureRule } from '../../../contracts/foreground-recorder.ts';
import { validCropGeometry, validNativeWindowTitle, type AppOnlySample, type CaptureEnd, type CaptureResult, type ForegroundFrame } from '../foreground-recorder.ts';
export type { ForegroundFrame } from '../foreground-recorder.ts';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtemp, chmod, writeFile, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';

type NativeSample = ForegroundFrame | AppOnlySample;
export interface ForegroundCapture {
  capture(signal?: AbortSignal, rules?: readonly AppCaptureRule[]): Promise<CaptureResult>;
  close(): Promise<void>;
}
export interface ForegroundOptions { signal?: AbortSignal; onStop?: (message: string, cause?: CaptureEnd) => void; metadataOnly?:boolean }
export class ForegroundError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
const canceled = () => new ForegroundError('ABORTED', '已停止本次前台记录。');
const jsonLine = (message: unknown) => JSON.stringify(message) + '\n';
const maxLine = 1_405_000;

function validSample(value: NativeSample): boolean {
  if (!value || !validCaptureApp(value.app)) return false;
  if ('kind' in value) return value.kind === 'app-only' && (value.reason === 'policy' || value.reason === 'obscured') &&
    Object.keys(value).every(key => ['kind','reason','app','windowTitle','pageKey'].includes(key)) &&
    (value.windowTitle===undefined && value.pageKey===undefined || value.reason==='obscured' &&
      validNativeWindowTitle(value.windowTitle) && typeof value.pageKey==='string' && /^[0-9a-f]{64}$/.test(value.pageKey));
  if (Object.keys(value).some(key => !['app','image','pageKey','pageTitle','windowTitle','partial','crop','sourceScope'].includes(key)) ||
      (value.sourceScope!==undefined && (value.sourceScope!=='visible-desktop' || !value.partial || !validCropGeometry(value.crop) || value.windowTitle!==undefined)) ||
      (value.windowTitle!==undefined && !validNativeWindowTitle(value.windowTitle)) ||
      (value.partial !== undefined && (value.partial !== true || value.pageTitle !== undefined)) ||
      ('crop' in value && (value.partial !== true || !validCropGeometry(value.crop))) ||
      !/^[0-9a-f]{64}$/.test(value.pageKey) ||
      (value.pageTitle !== undefined && (typeof value.pageTitle !== 'string' || [...value.pageTitle].length > 160)) ||
      typeof value.image !== 'string' || !value.image.startsWith('data:image/jpeg;base64,') || value.image.length > maxLine) return false;
  const encoded = value.image.slice(23);
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length > 4 && bytes.length <= 1_048_576 && bytes.toString('base64') === encoded && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
}

/** The launcher passes only the private socket path to the named macOS app. */
export async function connectForegroundHelper(options: ForegroundOptions, launch: (socketPath: string) => Promise<void>, frameTimeoutMs = 12_000): Promise<ForegroundCapture> {
  const { signal, onStop } = options;
  if (signal?.aborted) throw canceled();
  // Darwin's sun_path is 104 bytes. The randomized directory is accessible only to this user.
  const directory = await mkdtemp('/tmp/focusdesk-cap-');
  const socketPath = join(directory, 'session.sock');
  const secret = randomBytes(32).toString('hex');
  const server = createServer();
  const connections = new Set<Socket>();
  const ready = Promise.withResolvers<void>();
  void ready.promise.catch(() => {});
  let peer: Socket | undefined;
  let started = false;
  let closed: Promise<void> | undefined;
  let id = 0;
  let pending: { id: number; resolve: (r: NativeSample | null) => void; reject: (e: Error) => void } | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => { void finish(canceled(), false); };

  function finish(error: Error, cause: CaptureEnd | false): Promise<void> {
    if (closed) return closed;
    const done = Promise.withResolvers<void>(); closed = done.promise;
    clearTimeout(startupTimer);
    signal?.removeEventListener('abort', abort);
    ready.reject(error); pending?.reject(error); pending = undefined;
    for (const socket of connections) socket.destroy();
    if (server.listening) server.close();
    void rm(directory, { recursive: true, force: true }).then(done.resolve, done.reject);
    if (started && cause) { try { onStop?.(error.message, cause); } catch { /* The native helper still closes. */ } }
    return closed;
  }
  function failure(message: string) { return new ForegroundError('HELPER_DISCONNECTED', message); }
  server.maxConnections = 4;
  server.on('connection', socket => {
    connections.add(socket);
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy());
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > maxLine) { socket.destroy(); return; }
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        let message;
        try { message = JSON.parse(buffer.slice(0, end)); } catch { socket.destroy(); return; }
        buffer = buffer.slice(end + 1);
        if (!peer) {
          const token = typeof message?.secret === 'string' ? Buffer.from(message.secret) : Buffer.alloc(0);
          if (message?.event !== 'hello' || token.length !== secret.length || !timingSafeEqual(token, Buffer.from(secret))) { socket.destroy(); return; }
          peer = socket; socket.setTimeout(0); server.close();
          // Older helpers ignore the optional flag and keep their original pixel-only protocol.
          socket.write(jsonLine(options.metadataOnly ? {op:'begin-metadata'} : {op:'begin',windowMetadata:true}));
        } else if (socket !== peer) { socket.destroy(); return; }
        else if (message?.event === 'ready' && !started) { started = true; clearTimeout(startupTimer); ready.resolve(); }
        else if (message?.event === 'stopped' || message?.event === 'error') {
          const error = new ForegroundError(String(message.code ?? 'STOPPED'), String(message.message ?? '前台记录已停止。'));
          void finish(error, message.event === 'stopped' ? 'user' : 'error'); return;
        } else if (message?.event === 'frame' && started && pending && pending.id === message.id) {
          if (message.frame !== null && !validSample(message.frame)) { void finish(failure('采集助手返回了无效的窗口画面。'), 'error'); return; }
          pending.resolve(message.frame); pending = undefined;
        }
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      connections.delete(socket);
      if (peer === socket) void finish(failure('采集助手连接已断开。'), 'disconnected');
    });
  });
  server.on('error', () => { void finish(failure('本机采集连接未能建立，请重试。'), 'error'); });
  try {
    await chmod(directory, 0o700);
    await writeFile(join(directory, 'secret'), secret, {mode: 0o600, flag: 'wx'});
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject); server.listen(socketPath, () => { server.off('error', reject); resolve(); });
    });
    await chmod(socketPath, 0o600);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) throw canceled();
    startupTimer = setTimeout(() => { void finish(failure('采集助手未准备就绪。请检查系统录屏权限后重试。'), false); }, 45_000);
    await launch(socketPath);
    await ready.promise;
  } catch (error) {
    await finish(error instanceof Error ? error : failure('启动采集助手失败。'), false);
    throw error;
  }
  return {
    async capture(frameSignal, rules) {
      if (frameSignal?.aborted) throw canceled();
      if (closed || !peer) throw failure('前台记录已停止。');
      if (pending) return null;
      const ticket = ++id;
      const result = Promise.withResolvers<CaptureResult>();
      pending = {id: ticket, ...result};
      const cancelFrame = () => {
        if (pending?.id === ticket) { pending = undefined; peer?.write(jsonLine({op:'cancel', id:ticket})); result.reject(canceled()); }
      };
      const timer = setTimeout(() => {
        if (pending?.id !== ticket) return;
        pending = undefined;
        peer?.write(jsonLine({op:'cancel',id:ticket}));
        result.resolve({kind:'unavailable',reason:'window-timeout'});
      }, frameTimeoutMs);
      frameSignal?.addEventListener('abort', cancelFrame, {once:true});
      peer.write(jsonLine({op:'capture', id:ticket, rules:rulesForNativeCapture(rules), ...(!options.metadataOnly ? {allowVisibleDesktop:true} : {})}));
      try { return await result.promise; }
      finally { clearTimeout(timer); frameSignal?.removeEventListener('abort', cancelFrame); }
    },
    close: () => finish(canceled(), false),
  };
}
