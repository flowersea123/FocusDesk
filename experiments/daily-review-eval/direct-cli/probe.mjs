/** Explicit opt-in synthetic diagnostics; no real FocusDesk files are read. */
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCodexReview, runCodexCommand, cliEnvironment} from './runner.ts';

const args = process.argv.slice(2);
const command = args.includes('--codex') ? args[args.indexOf('--codex') + 1]
  : process.platform === 'darwin' ? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' : 'codex';
const signal = AbortSignal.timeout(90_000);
try {
  if (args.includes('--network-only')) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'focusdesk-network-synthetic-'));
    try {
      const output = await runCodexCommand(command, ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral',
        '--sandbox', 'read-only', '--skip-git-repo-check', '-C', dir, '--json', '-m', 'gpt-6-astra',
        '--enable', 'respect_system_proxy', '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"', '-'],
      '这是无任何私人内容的网络连通测试。仅回复 CONNECTION_OK，不使用任何工具。',
      {cwd: dir, env: cliEnvironment(), signal});
      for (const line of output.split('\n')) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') console.log(event.item.text);
        if (event.type === 'turn.completed') console.log(JSON.stringify({completed: true, usage: event.usage}));
      }
    } finally {await rm(dir, {recursive: true, force: true});}
  } else {
    const result = await createCodexReview({command, timeoutMs: 90_000})({consent: true, packet: {
      version: 1, scope: {available: 1, selected: 1}, days: [{id: 'synthetic-day', date: '2026-11-30', timezone: 'Asia/Shanghai',
        coverage: {partial: true}, records: [{id: 'synthetic-row', at: '2026-11-30T10:00:00+08:00', kind: 'manual',
          source: 'synthetic', text: '虚构展览海报 v3 中文校样完成，英文日期待核对，负责人尚未确认。'}]}],
    }}, signal);
    console.log(JSON.stringify(result));
  }
} catch (error) {
  console.error(error.code ?? 'PROBE_FAILED', error.message);
  process.exitCode = 1;
}
