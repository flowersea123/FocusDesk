// Assemble the optional Outlook component from the locked dependencies used by the mail project.
import { createRequire } from 'node:module';
import { copyFile, lstat, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dest = process.argv[2] && path.resolve(process.argv[2]);
if (!dest || process.argv.length !== 3 || process.platform !== 'darwin') {
  throw new Error('Usage on macOS: node package-macos.mjs <new backend/optional-outlook directory>');
}
if (
  await lstat(dest).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  })
)
  throw new Error('The output directory already exists.');
const fromFrontend = createRequire(path.join(here, '../../frontend/package.json'));
const nativePackage = '@napi-rs/keyring-darwin-' + process.arch;
const nativeBinary = createRequire(import.meta.url).resolve(nativePackage);
const stage = await mkdtemp(path.join(path.dirname(dest), '.outlook-'));
try {
  const { metafile } = await fromFrontend('esbuild').build({
    absWorkingDir: here,
    entryPoints: ['trial.mjs'],
    outfile: path.join(stage, 'component.mjs'),
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    minify: true,
    metafile: true,
    legalComments: 'eof',
    banner: {
      js: "import {createRequire as createRuntimeRequire} from 'node:module';const require=createRuntimeRequire(import.meta.url);",
    },
    plugins: [
      {
        name: 'macos-keychain',
        setup(build) {
          build.onResolve({ filter: /^@napi-rs\/keyring$/ }, () => ({
            path: './keyring.cjs',
            external: true,
          }));
        },
      },
    ],
  });
  await Promise.all(
    ['trial.html', 'outlook-ui.js', 'mail-plan-ui.js'].map((name) =>
      copyFile(path.join(here, name), path.join(stage, name)),
    ),
  );
  await copyFile(nativeBinary, path.join(stage, 'keyring.node'));
  await writeFile(
    path.join(stage, 'keyring.cjs'),
    "module.exports.AsyncEntry = require('./keyring.node').AsyncEntry;\n",
  );
  const packages = new Set(['@napi-rs/keyring', nativePackage]);
  for (const input of Object.keys(metafile.inputs)) {
    const match = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input);
    if (match) packages.add(match[1]);
  }
  const notices = [];
  for (const pkg of [...packages].sort()) {
    const dir = path.join(here, 'node_modules', pkg);
    const labels = (await readdir(dir))
      .filter((f) => /^(?:licen[cs]e|notice|copying)(?:\.|$)/i.test(f))
      .sort();
    if (!labels.length) throw new Error('No license file for ' + pkg);
    notices.push(pkg, (await Promise.all(labels.map((f) => readFile(path.join(dir, f), 'utf8')))).join('\n'));
  }
  await writeFile(path.join(stage, 'THIRD-PARTY.txt'), notices.join('\n\n'));
  await rename(stage, dest);
} finally {
  await rm(stage, { recursive: true, force: true });
}
