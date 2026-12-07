import { spawn } from 'node:child_process';
import { once } from 'node:events';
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
    '-FixturePid', String(fixturePid), '-ProductRuntime', runtime], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const finished = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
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
      if (error || child.exitCode !== null || child.signalCode !== null) throw Error(error ?? 'The independent desktop observer exited.');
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
