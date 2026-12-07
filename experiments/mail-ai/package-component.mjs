// Build a self-contained Outlook component for an explicit target; never copy a dependency tree.
import { createRequire } from 'node:module';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export function keyringPackage(platform, arch) {
  if (!['x64', 'arm64'].includes(arch) || !['win32', 'darwin'].includes(platform))
    throw Error('Outlook packaging supports Windows/macOS x64 and arm64 targets.');
  return `@napi-rs/keyring-${platform}-${arch}${platform === 'win32' ? '-msvc' : ''}`;
}
export function validateNativeBinary(bytes, platform, arch) {
  if (platform === 'win32') {
    const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : 0;
    const machine = arch === 'x64' ? 0x8664 : 0xaa64;
    if (bytes.length < pe + 6 || bytes.toString('ascii', 0, 2) !== 'MZ' ||
        bytes.toString('ascii', pe, pe + 4) !== 'PE\0\0' || bytes.readUInt16LE(pe + 4) !== machine)
      throw Error('Outlook native binary does not match the Windows target architecture.');
  } else {
    const magic = bytes.length >= 8 && bytes.readUInt32LE(0);
    const cpu = arch === 'arm64' ? 0x100000c : 0x1000007;
    if (magic !== 0xfeedfacf || bytes.readUInt32LE(4) !== cpu)
      throw Error('Outlook native binary does not match the macOS target architecture.');
  }
}
async function regular(filename) {
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Expected a regular component file: ' + filename);
}
export async function packageOutlook({ destination, platform = process.platform, arch = process.arch,
  projectRoot = path.resolve(here, '../..'), dependenciesDir = path.join(projectRoot, 'experiments/mail-ai/node_modules') } = {}) {
  const source = path.join(projectRoot, 'experiments/mail-ai');
  const dest = path.resolve(destination);
  const nativePackage = keyringPackage(platform, arch);
  try { await lstat(dest); throw Error('The output directory already exists.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const lock = JSON.parse(await readFile(path.join(source, 'package-lock.json'), 'utf8'));
  const packageDir = name => path.join(dependenciesDir, name);
  const checked = new Set();
  async function checkPackage(name) {
    if (checked.has(name)) return;
    const wanted = lock.packages?.['node_modules/' + name];
    let metadata;
    try { metadata = JSON.parse(await readFile(path.join(packageDir(name), 'package.json'), 'utf8')); }
    catch (error) { throw Error('Missing locked Outlook dependency: ' + name, { cause: error }); }
    if (!wanted || metadata.version !== wanted.version) throw Error('Outlook dependency differs from lock: ' + name);
    checked.add(name);
    return metadata;
  }
  for (const [name, value] of Object.entries(lock.packages ?? {}))
    if (name.startsWith('node_modules/') && !value.optional) await checkPackage(name.slice(13));
  const native = await checkPackage(nativePackage);
  if (!native.os?.includes(platform) || !native.cpu?.includes(arch) || path.basename(native.main) !== native.main)
    throw Error('Outlook native package has unexpected target metadata.');
  const binary = path.join(packageDir(nativePackage), native.main);
  await regular(binary);
  validateNativeBinary(await readFile(binary), platform, arch);
  const fromFrontend = createRequire(path.join(projectRoot, 'frontend/package.json'));
  const esbuild = fromFrontend('esbuild');
  await mkdir(path.dirname(dest), { recursive: true });
  const stage = await mkdtemp(path.join(path.dirname(dest), '.outlook-'));
  try {
    const { metafile } = await esbuild.build({
      absWorkingDir: source, entryPoints: ['trial.mjs'], outfile: path.join(stage, 'component.mjs'),
      nodePaths: [path.resolve(dependenciesDir)], platform: 'node', target: 'node24', format: 'esm',
      bundle: true, minify: true, metafile: true, legalComments: 'eof',
      banner: { js: "import {createRequire as createRuntimeRequire} from 'node:module';const require=createRuntimeRequire(import.meta.url);" },
      plugins: [{ name: 'system-credential-vault', setup(build) {
        build.onResolve({ filter: /^@napi-rs\/keyring$/ }, () => ({ path: './keyring.cjs', external: true }));
      } }],
    });
    for (const name of ['trial.html', 'outlook-ui.js', 'mail-plan-ui.js']) {
      await regular(path.join(source, name));
      await copyFile(path.join(source, name), path.join(stage, name));
    }
    await copyFile(binary, path.join(stage, 'keyring.node'));
    await writeFile(path.join(stage, 'keyring.cjs'), "module.exports.AsyncEntry = require('./keyring.node').AsyncEntry;\n");
    const packages = new Set(['@napi-rs/keyring', nativePackage]);
    for (const input of Object.keys(metafile.inputs)) {
      const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input.replaceAll('\\', '/'));
      if (match) {
        const absolute = path.resolve(source, input);
        const relative = path.relative(path.resolve(dependenciesDir), absolute);
        if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
          throw Error('Outlook bundler resolved a dependency outside the supplied locked tree.');
        packages.add(match[1]);
      }
    }
    const notices = [];
    for (const name of [...packages].sort()) {
      await checkPackage(name);
      const dir = packageDir(name);
      const labels = (await readdir(dir)).filter(f => /^(?:licen[cs]e|notice|copying)(?:\.|$)/i.test(f)).sort();
      if (!labels.length) throw Error('No license file for ' + name);
      for (const label of labels) await regular(path.join(dir, label));
      notices.push(name, (await Promise.all(labels.map(f => readFile(path.join(dir, f), 'utf8')))).join('\n'));
    }
    await writeFile(path.join(stage, 'THIRD-PARTY.txt'), notices.join('\n\n'));
    await writeFile(path.join(stage, 'component-target.json'), JSON.stringify({ format: 1, platform, arch, nativePackage,
      credentialStore: platform === 'win32' ? 'Windows Credential Manager (DPAPI)' : 'macOS Keychain' }, null, 2) + '\n');
    await rename(stage, dest);
    return { directory: dest, platform, arch, nativePackage };
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [destination, platform = process.platform, arch = process.arch] = process.argv.slice(2);
  if (!destination || process.argv.length > 5) throw Error('Usage: node package-component.mjs <new directory> [win32|darwin] [x64|arm64]');
  await packageOutlook({ destination, platform, arch });
}
