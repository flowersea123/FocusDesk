import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildInstaller, collectPayloadSources, stagePayload as realStagePayload } from '../../scripts/build-installer.mjs';
import { WINDOWS_OCR_LOCK, windowsOcrManifest } from '../../scripts/fetch-windows-ocr.mjs';
import { sha256 } from '../../scripts/fetch-runtime.mjs';

async function fakeWindowsOcr({ destination }) {
  await mkdir(destination, { recursive: true });
  for (const file of WINDOWS_OCR_LOCK.files) await writeFile(path.join(destination, file.path), 'OCR_ASSET_FIXTURE');
  await writeFile(path.join(destination, 'manifest.json'), JSON.stringify(windowsOcrManifest()));
}
function stagePayload(options) {
  return realStagePayload({ windowsOcrBuilder: fakeWindowsOcr, ...options });
}
async function fixture(t) {
  const temporary=await mkdtemp(path.join(os.tmpdir(),'focusdesk-installer-build-'));
  t.after(async()=>{
    if(path.dirname(path.resolve(temporary))!==path.resolve(os.tmpdir()) ||
      !path.basename(temporary).startsWith('focusdesk-installer-build-'))throw new Error('Unsafe test cleanup');
    await rm(temporary,{recursive:true,force:true});
  });
  const root=path.join(temporary,'source');
  const required=['backend/server.ts','backend/src/service.ts','backend/public/connect.html',
    'frontend/dist/index.html','frontend/dist/assets/app.js','contracts/daily-overview.ts','contracts/task-update.ts',
    'contracts/focus-update.ts','contracts/work-state.ts','contracts/display-snapshot.ts','contracts/display-fonts.ts',
    'scripts/desktop-host.mjs','scripts/desktop-logs.mjs','scripts/desktop-paths.mjs','scripts/import-client.mjs',
    'scripts/desktop-environment.mjs','docs/WINDOWS_DESKTOP.md'];
  const traps=['backend/data/tasks.json','backend/src/.env','frontend/dist/private_config.h',
    'frontend/dist/.env.production','frontend/dist/assets/app.js.map','frontend/dist/node_modules/secret.txt',
    'backend/src/foreground-platform/__pycache__/helper.pyc','backend/src/loose.pyc','backend/public/notes.eml',
    'frontend/dist/local.pem','backend/src/foreign.node','backend/src/foreign.dll','backend/src/foreign.dylib','backend/src/foreground-mac/Capture.swift','backend/src/foreground-mac/Recorder.app/Contents/MacOS/Recorder','contracts/fixtures/personal.json','firmware/focusdesk_live/private_config.h','config/personal.json'];
  for(const filename of [...required,...traps]) {
    await mkdir(path.dirname(path.join(root,filename)),{recursive:true});
    await writeFile(path.join(root,filename),traps.includes(filename)?'PRIVATE_TEST_SENTINEL':filename);
  }
  for(const name of ['react','react-dom','scheduler']) {
    const filename=path.join(root,'frontend/node_modules',name,'LICENSE');
    await mkdir(path.dirname(filename),{recursive:true}); await writeFile(filename,`${name} MIT LICENSE`);
  }
  await writeFile(path.join(root,'contracts/DISPLAY_FONT_LICENSE.txt'),'DISPLAY FONT LICENSE FIXTURE');
  const runtime={executable:path.join(temporary,'node.exe'),license:path.join(temporary,'LICENSE')};
  const launcher=path.join(temporary,'FocusDesk.exe');
  await writeFile(runtime.executable,'TEST_RUNTIME'); await writeFile(runtime.license,'TEST_LICENSE');
  await writeFile(launcher,'TEST_LAUNCHER');
  return {temporary,root,required,traps,runtime,launcher};
}
test('payload source whitelist includes runtime modules and excludes data/private/dev files',async t=>{
  const f=await fixture(t), sources=(await collectPayloadSources(f.root)).map(p=>p.split(path.sep).join('/'));
  assert.deepEqual(sources.sort(),[...f.required].sort());
  for(const trap of f.traps) assert(!sources.includes(trap));
  assert.equal(await readFile(path.join(f.root,'backend/data/tasks.json'),'utf8'),'PRIVATE_TEST_SENTINEL');
});
test('new staging contains only approved files, runtime license and native launcher with hashes',async t=>{
  const f=await fixture(t), destination=path.join(f.temporary,'fresh payload 中文');
  const payload=await stagePayload({projectRoot:f.root,destination,runtime:f.runtime,launcher:f.launcher,version:'0.1.0',withoutOutlook:true});
  assert.equal(payload.files.length,f.required.length+15);
  assert.equal(JSON.parse(await readFile(path.join(destination,'package.json'),'utf8')).type,'module');
  assert.equal(await readFile(path.join(destination,'runtime/LICENSE'),'utf8'),'TEST_LICENSE');
  assert.equal(await readFile(path.join(destination,'licenses/react.LICENSE.txt'),'utf8'),'react MIT LICENSE');
  assert.equal(await readFile(path.join(destination,'licenses/DISPLAY_FONT_LICENSE.txt'),'utf8'),'DISPLAY FONT LICENSE FIXTURE');
  const fontLicense=payload.files.find(item=>item.path==='licenses/DISPLAY_FONT_LICENSE.txt');
  assert.equal(fontLicense.sha256,sha256(Buffer.from('DISPLAY FONT LICENSE FIXTURE')));
  assert(!payload.files.some(item=>item.path.includes('node_modules')));
  const runtimeFile=payload.files.find(item=>item.path==='runtime/node.exe');
  assert.equal(runtimeFile.sha256,sha256(Buffer.from('TEST_RUNTIME')));
  await assert.rejects(access(path.join(destination,'backend/data/tasks.json')));
  await assert.rejects(stagePayload({projectRoot:f.root,destination,runtime:f.runtime,launcher:f.launcher,version:'0.1.0',withoutOutlook:true}),/EEXIST/);
  assert.equal(await readFile(path.join(destination,'runtime/node.exe'),'utf8'),'TEST_RUNTIME');
});
test('missing built UI fails before creating staging',async t=>{
  const f=await fixture(t), destination=path.join(f.temporary,'no output');
  await rm(path.join(f.root,'frontend/dist/index.html'));
  await assert.rejects(stagePayload({projectRoot:f.root,destination,runtime:f.runtime,launcher:f.launcher,version:'0.1.0',withoutOutlook:true}),/ENOENT/);
  await assert.rejects(access(destination));
});

test('missing display font license fails before creating staging',async t=>{
  const f=await fixture(t), destination=path.join(f.temporary,'no font license output');
  await rm(path.join(f.root,'contracts/DISPLAY_FONT_LICENSE.txt'));
  await assert.rejects(stagePayload({projectRoot:f.root,destination,runtime:f.runtime,launcher:f.launcher,version:'0.1.0',withoutOutlook:true}),/ENOENT/);
  await assert.rejects(access(destination));
});
test('staging refuses runtime source and backend data directories',async t=>{
  const f=await fixture(t);
  for(const child of ['backend/src/new','frontend/dist/new','contracts/new','backend/data/new'])
    await assert.rejects(stagePayload({projectRoot:f.root,destination:path.join(f.root,child),runtime:f.runtime,launcher:f.launcher,version:'0.1.0',withoutOutlook:true}),/outside source/);
});
test('source junctions are refused rather than exported',async t=>{
  const f=await fixture(t), outside=path.join(f.temporary,'outside');
  await mkdir(outside); await writeFile(path.join(outside,'hidden.txt'),'PRIVATE_TEST_SENTINEL');
  await symlink(outside,path.join(f.root,'frontend/dist/leak'),'junction');
  await assert.rejects(collectPayloadSources(f.root),/symlink/);
});
test('Inno uses per-user installation, graceful wait and no user-data removal section',async()=>{
  const source=await readFile(new URL('../../installer/FocusDesk.iss',import.meta.url),'utf8');
  assert.match(source,/PrivilegesRequired=lowest/);
  assert.match(source,/DefaultDirName=\{localappdata\}\\Programs\\FocusDesk/);
  assert.match(source,/ewWaitUntilTerminated/);
  assert.match(source,/function PrepareToInstall/);
  assert.match(source,/function InitializeUninstall/);
  assert.match(source,/CloseApplications=no/);
  assert.doesNotMatch(source,/^\[UninstallDelete\]/m);
  assert.doesNotMatch(source,/^\[Registry\]/m);
  assert.doesNotMatch(source,/Name: "desktopicon"[^\n]*Flags: unchecked/);
});
test('app version overrides are refused for normal release builds',async()=>{
  await assert.rejects(buildInstaller({testAppVersion:'0.1.1'}),/requires isolated test user data/);
});

function windowsPE(arch = 0x8664) {
  const bytes = Buffer.alloc(128); bytes.write('MZ'); bytes.writeUInt32LE(64, 0x3c);
  bytes.write('PE\0\0', 64); bytes.writeUInt16LE(arch, 68); return bytes;
}
async function fakeOutlook({ destination, platform, arch }) {
  assert.equal(platform, 'win32'); assert.equal(arch, 'x64');
  await mkdir(destination);
  for (const name of ['THIRD-PARTY.txt', 'component.mjs', 'keyring.cjs', 'mail-plan-ui.js', 'outlook-ui.js', 'trial.html'])
    await writeFile(path.join(destination, name), 'COMPONENT_FIXTURE');
  await writeFile(path.join(destination, 'keyring.node'), windowsPE());
  await writeFile(path.join(destination, 'component-target.json'), JSON.stringify({ format: 1, platform, arch,
    nativePackage: '@napi-rs/keyring-win32-x64-msvc' }));
}
test('Windows staging builds its explicit Outlook component and inventories its native binary', async t => {
  const f = await fixture(t);
  const result = await stagePayload({ projectRoot: f.root, destination: path.join(f.temporary, 'with Outlook'),
    runtime: f.runtime, launcher: f.launcher, version: '1.0.0', outlookBuilder: fakeOutlook });
  const native = result.files.find(file => file.path === 'backend/optional-outlook/keyring.node');
  assert.equal(native.sha256, sha256(windowsPE()));
});
test('Windows staging rejects foreign native code and unexpected account files from a component builder', async t => {
  const f = await fixture(t);
  for (const type of ['foreign-native', 'account-state']) {
    const outlookBuilder = async options => {
      await fakeOutlook(options);
      if (type === 'foreign-native') await writeFile(path.join(options.destination, 'keyring.node'), 'DARWIN_BINARY');
      else await writeFile(path.join(options.destination, 'outlook-auth.json'), 'PRIVATE_TEST_SENTINEL');
    };
    await assert.rejects(stagePayload({ projectRoot: f.root, destination: path.join(f.temporary, type),
      runtime: f.runtime, launcher: f.launcher, version: '1.0.0', outlookBuilder }), /Windows target architecture|Unexpected Outlook payload/);
  }
});

test('release upgrades retain the stable application identity and supplied numeric version', async t => {
  const f = await fixture(t);
  for (const version of ['0.1.0', '0.1.1']) {
    const result = await stagePayload({ projectRoot: f.root, destination: path.join(f.temporary, version),
      runtime: f.runtime, launcher: f.launcher, version, withoutOutlook: true });
    assert.equal(JSON.parse(await readFile(path.join(result.directory, 'package.json'), 'utf8')).version, version);
  }
  const inno = await readFile(new URL('../../installer/FocusDesk.iss', import.meta.url), 'utf8');
  assert.match(inno, /^AppId=FocusDesk\.Desktop$/m);
  assert.match(inno, /^AppVersion=\{#AppVersion\}$/m);
  assert.match(inno, /^ArchitecturesAllowed=x64compatible$/m);
  assert.match(inno, /^ArchitecturesInstallIn64BitMode=x64compatible$/m);
  assert.match(inno, /^MinVersion=10\.0$/m);
});

test('every payload inventories offline OCR files even when Outlook is explicitly omitted', async t => {
  const f = await fixture(t);
  const result = await stagePayload({ projectRoot: f.root, destination: path.join(f.temporary, 'offline OCR'),
    runtime: f.runtime, launcher: f.launcher, version: '1.0.0', withoutOutlook: true });
  for (const name of [...WINDOWS_OCR_LOCK.files.map(file => file.path), 'manifest.json']) {
    const entry = result.files.find(file => file.path === 'backend/assets/windows-ocr/' + name);
    assert.ok(entry, name);
    if (name !== 'manifest.json') assert.equal(entry.sha256, sha256(Buffer.from('OCR_ASSET_FIXTURE')));
  }
  await assert.rejects(stagePayload({ projectRoot: f.root, destination: path.join(f.temporary, 'missing OCR'),
    runtime: f.runtime, launcher: f.launcher, version: '1.0.0', withoutOutlook: true,
    windowsOcrBuilder: async ({ destination }) => { await mkdir(destination, { recursive: true }); } }), /Windows OCR payload files/);
});
