import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ownerCategories = new Set(['none', 'fixture', 'focusdesk', 'taskbar-shell', 'browser', 'system-onboarding', 'protected-system', 'unknown']);
const visibleDocument = sample => sample.fixturePresent && sample.inputDesktop === 'Default' &&
  sample.activeConsole === sample.session && sample.foreground === 'fixture' && sample.fixtureCenter === 'fixture';
const obstructed = sample => sample.fixturePresent && sample.inputDesktop === 'Default' && sample.activeConsole === sample.session &&
  (sample.fixtureCenter === 'system-onboarding' || (sample.stopPresent && sample.stopButtonCenter === 'system-onboarding') ||
    (sample.fixtureCenter === 'none' && sample.foreground === 'system-onboarding' && sample.foregroundCoversFixture));

export function observeDesktop(powershell, fixturePid, runtime) {
  const script = fileURLToPath(new URL('./capture-diagnostics.ps1', import.meta.url));
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', script,
    '-FixturePid', String(fixturePid), '-ProductRuntime', runtime], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const finished = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  // Startup/parser errors can precede the PowerShell trap. Extract location and code only.
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
  function exitDiagnostic() {
    const where = /:(\d{1,6})\s+char:(\d{1,6})/i.exec(stderr);
    const id = /FullyQualifiedErrorId\s*:\s*([A-Za-z0-9_.,-]{1,96})/.exec(stderr)?.[1] ?? 'unavailable';
    return `The independent desktop observer exited (code ${child.exitCode}, signal ${child.signalCode}, error ${id}, location ${where ? where[1] + ':' + where[2] : 'unavailable'}).`;
  }
  const transitions = [];
  let phase = 'before-start';
  let previous = '';
  let latest;
  let visibleSince;
  let obstructedSince;
  let confirmedDuringStart = false;
  let error;
  child.on('error', () => { error = 'The independent desktop observer could not launch.'; });
  lines.on('line', line => {
    try {
      const sample = JSON.parse(line);
      if (sample.observerError) {
        const { stage, code, id, line, column } = sample.observerError;
        if ([stage, code, id].every(value => typeof value === 'string' && /^[a-zA-Z0-9_.,-]{1,96}$/.test(value)) &&
            Number.isInteger(line) && Number.isInteger(column)) {
          error = `Windows desktop diagnostic failed during ${stage}: ${code} (${id}) at ${line}:${column}.`;
        } else { error = 'The Windows desktop diagnostic reported an unspecified failure.'; }
        return;
      }
      if (sample.nativePreflight) {
        const { foreground, fixturePoint, fixturePointRoot, stopPoint, sameRootAsForeground } = sample.nativePreflight;
        for (const surface of [foreground, fixturePoint, fixturePointRoot, stopPoint]) {
          if (!/^[a-zA-Z0-9_. -]{1,72}$/.test(surface.executable) || !/^[a-zA-Z0-9_!#. :()-]{1,128}$/.test(surface.class)) throw Error();
        }
        transitions.push(JSON.stringify({ phase, physical: { foreground, fixturePoint, fixturePointRoot, stopPoint, sameRootAsForeground } }));
        if (transitions.length > 32) transitions.shift();
        return;
      }
      if (![sample.foreground, sample.fixtureCenter, sample.stopButtonCenter].every(value => ownerCategories.has(value))) throw Error();
      const now = Date.now();
      if (latest && now - latest.time > 3500) { visibleSince = undefined; obstructedSince = undefined; }
      latest = { ...sample, time: now };
      visibleSince = visibleDocument(sample) ? (visibleSince ?? now) : undefined;
      obstructedSince = obstructed(sample) ? (obstructedSince ?? now) : undefined;
      if (phase === 'requested' && obstructedSince !== undefined && now - obstructedSince >= 700) confirmedDuringStart = true;
      const event = JSON.stringify({ phase, ...sample });
      if (previous !== event) {
        transitions.push(event);
        if (transitions.length > 32) transitions.shift();
        previous = event;
      }
    } catch { error = 'The independent desktop observer returned an invalid observation.'; }
  });
  return {
    setPhase(value) { phase = value; visibleSince = undefined; obstructedSince = undefined; },
    get latest() {
      if (error || child.exitCode !== null || child.signalCode !== null) throw Error(error ?? exitDiagnostic());
      return latest && Date.now() - latest.time <= 3500 ? latest : undefined;
    },
    get visible() { return this.latest && visibleSince !== undefined && latest.time - visibleSince >= 350; },
    get obstructed() { return this.latest && obstructedSince !== undefined && latest.time - obstructedSince >= 1000; },
    get confirmedDuringStart() { return confirmedDuringStart; },
    report() { transitions.forEach(event => console.error('Windows synthetic desktop:', event)); },
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await finished.catch(() => {});
      lines.close();
    },
  };
}
