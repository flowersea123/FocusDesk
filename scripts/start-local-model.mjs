import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const options = process.argv.slice(2);
const configFile = new URL('../.cache/local-model/config.json', import.meta.url);
const defaults = ['--offline', '--host', '127.0.0.1', '--port', '18187', '--alias', 'focusdesk-mail',
  '-c', '8192', '-np', '1', '--cache-ram', '0', '--sleep-idle-seconds', '60', '--reasoning-budget', '0', '--no-webui', '--log-disable'];

try {
  let config = {};
  try { config = JSON.parse(await readFile(configFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // An explicit model must use its own projector, even if a different pair is installed.
  const explicitModel = options.some(item => /^(?:-m|--model|--mmproj|-hf|--hf-repo)(?:=|$)/u.test(item));
  const folder = dirname(fileURLToPath(configFile));
  const fromConfig = !explicitModel && config.model && config.projector
    ? ['-m', resolve(folder,config.model), '--mmproj', resolve(folder,config.projector)] : [];
  if (!options.length && !fromConfig.length)
    throw Error('请指定主权重和视觉权重：npm run model -- -m <主权重> --mmproj <视觉权重>');
  const child = spawn(process.env.FOCUSDESK_LLAMA_SERVER ?? config.executable ?? 'llama-server',
    [...defaults, ...fromConfig, ...options], {stdio:'inherit'});
  for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => child.kill(signal));
  child.once('error', error => { console.error('无法启动本机模型：' + error.message); process.exitCode = 1; });
  child.once('exit', (code,signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1); });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
