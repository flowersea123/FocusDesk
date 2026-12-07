import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const endpoint = 'http://127.0.0.1:18187';
const model = 'focusdesk-mail';

// Only the offline runner from the published source installation is eligible for migration.
const offlineArgs = [
  '--offline',
  '--host',
  '127.0.0.1',
  '--port',
  '18187',
  '--alias',
  model,
  '-c',
  '8192',
  '-np',
  '1',
  '--cache-ram',
  '0',
  '--sleep-idle-seconds',
  '60',
  '--reasoning-budget',
  '0',
  '--no-webui',
  '--log-disable',
];

async function listener() {
  let stdout;
  try {
    ({ stdout } = await exec('/usr/sbin/lsof', ['-nP', '-iTCP:18187', '-sTCP:LISTEN', '-Fpn'], {
      timeout: 2500,
    }));
  } catch (error) {
    if (error.code === 1 && !error.stdout && !error.stderr) return null;
    throw error;
  }
  const lines = stdout.trim().split('\n');
  const pids = lines.filter((line) => /^p\d+$/.test(line));
  if (
    pids.length !== 1 ||
    !lines.includes('n127.0.0.1:18187') ||
    lines.some((line) => line.startsWith('n') && line !== 'n127.0.0.1:18187')
  )
    throw Error('Model port has a different owner or address');
  return Number(pids[0].slice(1));
}

async function weightStamp(filename) {
  const info = await stat(filename, { bigint: true });
  if (!info.isFile() || info.size === 0n) throw Error('Missing installed model');
  return [info.dev, info.ino, info.size, info.mtimeNs].join(':');
}

function argumentsFor(plan) {
  return [...offlineArgs, '-m', plan.weights, '--mmproj', plan.projector];
}

function matches(info, plan) {
  const expected = argumentsFor(plan);
  return (
    info.uid === process.getuid() &&
    info.exe === plan.executable &&
    info.argv.length === expected.length + 1 &&
    expected.every((value, index) => info.argv[index + 1] === value)
  );
}

/** Called only after the existing workbench, library and publication record have been verified. */
export async function discoverLegacyModel({ projectRoot, inspectProcess, listen = listener }) {
  try {
    const pid = await listen();
    if (!pid) return null;
    const info = await inspectProcess(pid);
    if (info.pid !== pid || info.uid !== process.getuid() || path.basename(info.exe) !== 'llama-server')
      return null;
    const folder = await realpath(path.join(projectRoot, '.cache/local-model'));
    const config = path.join(folder, 'config.json'),
      metadata = await lstat(config);
    if (
      !metadata.isFile() ||
      metadata.uid !== process.getuid() ||
      metadata.mode & 0o022 ||
      metadata.size > 16384
    )
      return null;
    const saved = JSON.parse(await readFile(config, 'utf8'));
    if (
      saved.executable &&
      saved.executable !== 'llama-server' &&
      (await realpath(saved.executable)) !== info.exe
    )
      return null;
    const weights = await realpath(path.resolve(folder, saved.model));
    const projector = await realpath(path.resolve(folder, saved.projector));
    const plan = { kind: 'focusdesk-llama', endpoint, model, executable: info.exe, weights, projector };
    if (!matches(info, plan)) return null;
    const [weightsStamp, projectorStamp, binary] = await Promise.all([
      weightStamp(weights),
      weightStamp(projector),
      readFile(info.exe),
    ]);
    return {
      ...plan,
      weightsStamp,
      projectorStamp,
      executableSha256: createHash('sha256').update(binary).digest('hex'),
    };
  } catch {
    return null;
  }
}

/** Explicit endpoints are user settings. A migrated runner must still match its recorded installation. */
export async function ensureLocalModel(settings, { inspectProcess, listen = listener }) {
  if (!settings) return null;
  if (!settings.kind) {
    try {
      const url = new URL(settings.endpoint);
      if (
        typeof settings.model !== 'string' ||
        !settings.model.trim() ||
        settings.model.length > 120 ||
        url.protocol !== 'http:' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      )
        return null;
      return { endpoint: url.origin, model: settings.model };
    } catch {
      return null;
    }
  }
  if (settings.kind !== 'focusdesk-llama' || settings.endpoint !== endpoint || settings.model !== model)
    return null;
  let child;
  let ready = false;
  try {
    if (
      ![settings.executable, settings.weights, settings.projector].every(
        (p) => typeof p === 'string' && path.isAbsolute(p),
      ) ||
      path.basename(settings.executable) !== 'llama-server'
    )
      return null;
    const [a, b, binary] = await Promise.all([
      weightStamp(settings.weights),
      weightStamp(settings.projector),
      readFile(settings.executable),
    ]);
    if (
      a !== settings.weightsStamp ||
      b !== settings.projectorStamp ||
      createHash('sha256').update(binary).digest('hex') !== settings.executableSha256
    )
      return null;
    const pid = await listen();
    if (pid) return matches(await inspectProcess(pid), settings) ? { endpoint, model } : null;
    child = spawn(settings.executable, argumentsFor(settings), {
      cwd: path.dirname(settings.executable),
      detached: true,
      stdio: 'ignore',
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', LANG: process.env.LANG ?? 'en_US.UTF-8' },
    });
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    child.unref();
    const until = Date.now() + 10000;
    while (!failed && child.exitCode === null && Date.now() < until) {
      await delay(200);
      const owner = await listen();
      if (!owner) continue;
      ready = owner === child.pid && matches(await inspectProcess(owner), settings);
      return ready ? { endpoint, model } : null;
    }
  } catch {
    // An unavailable optional model must not block task, timeline or privacy controls.
  } finally {
    if (child?.pid && !ready && child.exitCode === null) child.kill();
  }
  return null;
}
