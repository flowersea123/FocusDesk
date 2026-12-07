import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
  chmod,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { hashFile } from "./runtime.mjs";
const run = promisify(execFile),
  sourceRoot = fileURLToPath(new URL("../..", import.meta.url));
const required = [
  "backend/src",
  "backend/server.ts",
  "backend/public",
  "contracts",
  "package.json",
  "frontend",
  "launcher/macos",
  "experiments/mail-ai",
];
const excluded = (name) =>
  [
    "node_modules",
    ".git",
    ".cache",
    "tests",
    "test",
    "__tests__",
    "__pycache__",
    "coverage",
    "data",
  ].includes(name) ||
  name.startsWith(".env") ||
  /\.(?:test|spec)\.[^.]+$|\.(?:gguf|mlxst|safetensors|pem|key|pfx|p12|pyc|log|eml)$/i.test(
    name,
  ) ||
  name === "private_config.h";
export async function copyRuntimeTree(from, to) {
  const info = await lstat(from);
  if (info.isSymbolicLink())
    throw Error("Symbolic source entry is not distributable: " + from);
  if (info.isDirectory()) {
    await mkdir(to, { recursive: true });
    for (const item of await readdir(from))
      if (!excluded(item))
        await copyRuntimeTree(path.join(from, item), path.join(to, item));
  } else if (info.isFile())
    await cp(from, to, { force: false, errorOnExist: true });
  else throw Error("Unsupported runtime source entry");
}
export async function inventory(root, prefix = "") {
  const files = {};
  for (const name of (await readdir(path.join(root, prefix))).sort()) {
    const relative = path.posix.join(prefix, name),
      info = await lstat(path.join(root, relative));
    if (info.isSymbolicLink())
      throw Error("Symlink in app resources: " + relative);
    if (info.isDirectory())
      Object.assign(files, await inventory(root, relative));
    else if (info.isFile())
      files[relative] = await hashFile(path.join(root, relative));
    else throw Error("Unsupported packaged entry");
  }
  return files;
}
export function cleanBuildEnvironment(inherited, node) {
  const env = {
    ...inherited,
    PATH: path.dirname(node) + ":/usr/bin:/bin:/usr/sbin:/sbin",
  };
  for (const key of Object.keys(env))
    if (
      key.startsWith("VITE_") ||
      ["FOCUSDESK_TRIAL_PORT", "NODE_OPTIONS", "NODE_PATH"].includes(key)
    )
      delete env[key];
  return env;
}
async function absent(file) {
  try {
    await lstat(file);
    throw Error("Refusing to overwrite " + file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function command(exe, args, options = {}) {
  return run(exe, args, {
    timeout: 240_000,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
}
function xml(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
}
export async function packageMac({
  repo = sourceRoot,
  commit = "HEAD",
  output,
  node,
  nodeLicense,
  nodeSha256,
  dependencies,
  helperApp,
  buildHelper = false,
  arch = process.arch,
  signIdentity = "-",
  notaryProfile,
  outlookPackager,
  mailDependencies,
  withoutOutlook = false,
  dmg = true,
} = {}) {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(arch))
    throw Error("A macOS arm64 or x64 release host is required");
  if (
    !output ||
    !node ||
    !nodeLicense ||
    !dependencies ||
    (!helperApp && !buildHelper)
  )
    throw Error(
      "Required: --output --node --node-license --dependencies and --helper-app or --build-helper",
    );
  repo = path.resolve(repo);
  output = path.resolve(output);
  await absent(output);
  const rev = (
    await command("/usr/bin/git", [
      "-C",
      repo,
      "rev-parse",
      "--verify",
      commit + "^{commit}",
    ])
  ).stdout.trim();
  const head = (
    await command("/usr/bin/git", ["-C", repo, "rev-parse", "HEAD"])
  ).stdout.trim();
  if (
    rev !== head ||
    (
      await command("/usr/bin/git", [
        "-C",
        repo,
        "status",
        "--porcelain",
        "--untracked-files=no",
      ])
    ).stdout.trim()
  )
    throw Error(
      "Commit the release checkout; requested commit must be clean HEAD",
    );
  if ((await command(node, ["--version"])).stdout.trim() !== "v24.18.0")
    throw Error("Node v24.18.0 is required");
  if ((await command(node, ["-p", "process.arch"])).stdout.trim() !== arch)
    throw Error("Node runtime architecture mismatch");
  const nodeDigest = await hashFile(node);
  if (nodeSha256 && nodeSha256 !== nodeDigest)
    throw Error("Node runtime digest mismatch");
  const linkage = (await command("/usr/bin/otool", ["-L", node])).stdout;
  if (
    linkage
      .split("\n")
      .slice(1)
      .filter((x) => x.trim())
      .some((line) => !/^\s+(?:\/usr\/lib\/|\/System\/Library\/)/.test(line))
  )
    throw Error("Node runtime links non-system libraries");
  if (!(await readFile(nodeLicense, "utf8")).includes("Node.js"))
    throw Error("Node license is missing");
  const stage = await mkdtemp(path.join(tmpdir(), "focusdesk-macos-package-"));
  const clean = path.join(stage, "source"),
    volume = path.join(stage, "volume"),
    app = path.join(volume, "FocusDesk.app"),
    contents = path.join(app, "Contents"),
    resources = path.join(contents, "Resources");
  await mkdir(clean, { recursive: true });
  await mkdir(path.join(contents, "MacOS"), { recursive: true });
  await mkdir(resources, { recursive: true });
  try {
    const archive = path.join(stage, "source.tar");
    await command("/usr/bin/git", [
      "-C",
      repo,
      "archive",
      "--format=tar",
      "--output",
      archive,
      rev,
      ...required,
    ]);
    await command("/usr/bin/tar", ["-xf", archive, "-C", clean]);
    // Build exactly the committed frontend, with no .env/private source files or
    // prebuilt dist. Dependencies are copied, never symlinked into a live repo.
    const front = path.join(clean, "frontend");
    await rm(path.join(front, "dist"), { recursive: true, force: true });
    for (const name of await readdir(front)) {
      if (name === ".env.example") await rm(path.join(front, name));
      else if (name.startsWith(".env"))
        throw Error("Tracked frontend environment files are not distributable");
    }
    const lock = JSON.parse(
      await readFile(path.join(front, "package-lock.json"), "utf8"),
    );
    const installed = JSON.parse(
      await readFile(path.join(dependencies, ".package-lock.json"), "utf8"),
    );
    for (const [name, value] of Object.entries(lock.packages ?? {}))
      if (
        name &&
        value.version &&
        !value.optional &&
        (!installed.packages?.[name] ||
          installed.packages[name].version !== value.version)
      )
        throw Error("Installed frontend dependency differs from lock: " + name);
    await command("/bin/cp", [
      "-cR",
      path.resolve(dependencies),
      path.join(front, "node_modules"),
    ]).catch(async () =>
      cp(path.resolve(dependencies), path.join(front, "node_modules"), {
        recursive: true,
        dereference: false,
      }),
    );
    const env = cleanBuildEnvironment(process.env, node);
    await command(
      node,
      [path.join(front, "node_modules/typescript/bin/tsc"), "--noEmit"],
      { cwd: front, env },
    );
    await command(
      node,
      [path.join(front, "node_modules/vite/bin/vite.js"), "build"],
      { cwd: front, env },
    );
    const workbench = path.join(resources, "workbench");
    await mkdir(workbench, { recursive: true });
    for (const name of ["backend/src", "backend/public"])
      await copyRuntimeTree(path.join(clean, name), path.join(workbench, name));
    await mkdir(path.join(workbench, "contracts"));
    for (const name of await readdir(path.join(clean, "contracts")))
      if (/\.ts$|LICENSE|NOTICE/i.test(name) && !excluded(name))
        await cp(
          path.join(clean, "contracts", name),
          path.join(workbench, "contracts", name),
        );
    await cp(
      path.join(clean, "backend/server.ts"),
      path.join(workbench, "backend/server.ts"),
    );
    await cp(
      path.join(clean, "package.json"),
      path.join(workbench, "package.json"),
    );
    await copyRuntimeTree(
      path.join(front, "dist"),
      path.join(workbench, "frontend/dist"),
    );
    await writeFile(
      path.join(workbench, "focusdesk.config.json"),
      JSON.stringify({ host: "127.0.0.1", port: 8787 }) + "\n",
    );
    let mailLockSha256;
    if (!withoutOutlook) {
      const mailRoot = path.join(clean, "experiments/mail-ai");
      const mail = path.join(mailRoot, "package-macos.mjs");
      if (
        outlookPackager &&
        (await hashFile(outlookPackager)) !== (await hashFile(mail))
      )
        throw Error("Outlook packager is not from the target commit");
      const supplied =
        mailDependencies ?? path.join(repo, "experiments/mail-ai/node_modules");
      const mailLock = JSON.parse(
        await readFile(path.join(mailRoot, "package-lock.json"), "utf8"),
      );
      const mailInstalled = JSON.parse(
        await readFile(path.join(supplied, ".package-lock.json"), "utf8"),
      );
      for (const [name, value] of Object.entries(mailLock.packages ?? {}))
        if (
          name &&
          value.version &&
          !value.optional &&
          mailInstalled.packages?.[name]?.version !== value.version
        )
          throw Error(
            "Installed Outlook dependency differs from lock: " + name,
          );
      await command("/bin/cp", [
        "-cR",
        path.resolve(supplied),
        path.join(mailRoot, "node_modules"),
      ]).catch(() =>
        cp(path.resolve(supplied), path.join(mailRoot, "node_modules"), {
          recursive: true,
          dereference: false,
        }),
      );
      mailLockSha256 = await hashFile(path.join(mailRoot, "package-lock.json"));
      await command(
        node,
        [mail, path.join(workbench, "backend/optional-outlook")],
        { cwd: mailRoot, env },
      );
    }
    await mkdir(path.join(resources, "runtime/bin"), { recursive: true });
    await cp(node, path.join(resources, "runtime/bin/node"));
    await chmod(path.join(resources, "runtime/bin/node"), 0o755);
    await mkdir(path.join(resources, "licenses"), { recursive: true });
    await cp(nodeLicense, path.join(resources, "licenses/Node-LICENSE.txt"));
    const libraries = [
      "react",
      "react-dom",
      "scheduler",
      "pdfjs-dist",
      "@fontsource-variable/inter",
    ];
    for (const name of libraries) {
      const directory = path.join(dependencies, name);
      for (const file of await readdir(directory)) {
        if (
          /^LICENSE|^NOTICE|^COPYING/i.test(file) &&
          (await lstat(path.join(directory, file))).isFile()
        )
          await cp(
            path.join(directory, file),
            path.join(
              resources,
              "licenses",
              name.replaceAll("/", "-") + "-" + file,
            ),
          );
      }
    }
    try {
      await command("/usr/bin/git", [
        "-C",
        repo,
        "archive",
        "--format=tar",
        "--output",
        path.join(stage, "third-party.tar"),
        rev,
        "third_party",
      ]);
      await command("/usr/bin/tar", [
        "-xf",
        path.join(stage, "third-party.tar"),
        "-C",
        clean,
      ]);
      await copyRuntimeTree(
        path.join(clean, "third_party"),
        path.join(resources, "licenses/third_party"),
      );
    } catch (e) {
      if (!String(e.stderr ?? e.message).includes("did not match any files"))
        throw e;
    }
    const native = path.join(workbench, "backend/src/foreground-mac"),
      key = createHash("sha256")
        .update(await readFile(path.join(native, "FocusDeskCapture.swift")))
        .update(await readFile(path.join(native, "Info.plist")))
        .update((arch === "x64" ? "x64" : arch) + ":mac14-release-v1")
        .digest("hex");
    const bundledHelper = path.join(
      resources,
      "native/FocusDesk Screen Recorder.app",
    );
    await mkdir(path.dirname(bundledHelper), { recursive: true });
    if (buildHelper) {
      await mkdir(path.join(bundledHelper, "Contents/MacOS"), {
        recursive: true,
      });
      await mkdir(path.join(bundledHelper, "Contents/Resources"), {
        recursive: true,
      });
      await cp(
        path.join(native, "Info.plist"),
        path.join(bundledHelper, "Contents/Info.plist"),
      );
      await writeFile(
        path.join(bundledHelper, "Contents/Resources/build-key"),
        key,
      );
      await command("/usr/bin/xcrun", [
        "--sdk",
        "macosx",
        "swiftc",
        "-swift-version",
        "5",
        "-parse-as-library",
        "-O",
        "-file-prefix-map",
        clean + "=/FocusDeskSource",
        "-target",
        (arch === "x64" ? "x86_64" : arch) + "-apple-macos14.0",
        path.join(native, "FocusDeskCapture.swift"),
        "-o",
        path.join(bundledHelper, "Contents/MacOS/FocusDeskCapture"),
      ]);
      await command("/usr/bin/codesign", [
        "--force",
        "--sign",
        signIdentity,
        "--identifier",
        "app.focusdesk.ScreenRecorder",
        bundledHelper,
      ]);
    } else
      await command("/usr/bin/ditto", [path.resolve(helperApp), bundledHelper]);
    await command("/usr/bin/codesign", ["--verify", "--strict", bundledHelper]);
    const signature = (
      await command("/usr/bin/codesign", ["-d", "--verbose=4", bundledHelper])
    ).stderr.split("\n");
    if (
      (await readFile(
        path.join(bundledHelper, "Contents/Resources/build-key"),
        "utf8",
      )) !== key ||
      !signature.includes("Identifier=app.focusdesk.ScreenRecorder")
    )
      throw Error("Bundled helper is not this source generation");
    const helper = {
      path: "native/FocusDesk Screen Recorder.app",
      bundleIdentifier: "app.focusdesk.ScreenRecorder",
      buildKey: key,
      executableSha256: await hashFile(
        path.join(bundledHelper, "Contents/MacOS/FocusDeskCapture"),
      ),
      cdhash: signature.find((x) => x.startsWith("CDHash="))?.slice(7),
    };
    if (!/^[a-f0-9]{40}$/.test(helper.cdhash ?? ""))
      throw Error("Helper has no valid code hash");
    await mkdir(path.join(resources, "launcher"), { recursive: true });
    await cp(
      path.join(clean, "launcher/macos/runtime.mjs"),
      path.join(resources, "launcher/runtime.mjs"),
    );
    await cp(
      path.join(clean, "launcher/macos/model-runner.mjs"),
      path.join(resources, "launcher/model-runner.mjs"),
    );
    await command("/usr/bin/xcrun", [
      "--sdk",
      "macosx",
      "swiftc",
      "-swift-version",
      "5",
      "-parse-as-library",
      "-O",
      "-target",
      (arch === "x64" ? "x86_64" : arch) + "-apple-macos14.0",
      path.join(clean, "launcher/macos/FocusDesk.swift"),
      "-o",
      path.join(contents, "MacOS/FocusDesk"),
    ]);
    const icons = path.join(stage, "FocusDesk.iconset");
    await mkdir(icons);
    for (const size of [16, 32, 128, 256, 512])
      for (const scale of [1, 2])
        await command("/usr/bin/sips", [
          "-z",
          String(size * scale),
          String(size * scale),
          path.join(clean, "launcher/macos/FocusDesk.png"),
          "--out",
          path.join(
            icons,
            `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`,
          ),
        ]);
    await command("/usr/bin/iconutil", [
      "-c",
      "icns",
      icons,
      "-o",
      path.join(resources, "FocusDesk.icns"),
    ]);
    const metadata = JSON.parse(await readFile(path.join(clean, "package.json"), "utf8"));
    if (!/^\d+\.\d+\.\d+$/.test(metadata.version)) throw Error("Invalid app version");
    const info = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.focusdesk.Workbench</string><key>CFBundleName</key><string>FocusDesk</string><key>CFBundleDisplayName</key><string>FocusDesk</string><key>CFBundleExecutable</key><string>FocusDesk</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>${metadata.version}</string><key>CFBundleShortVersionString</key><string>${metadata.version}</string><key>FocusDeskSourceCommit</key><string>${rev}</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>CFBundleIconFile</key><string>FocusDesk.icns</string><key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>`;
    await writeFile(path.join(contents, "Info.plist"), info);
    const files = await inventory(resources),
      manifest = {
        schemaVersion: 1,
        product: "FocusDesk",
        sourceCommit: rev,
        arch,
        node: { version: "24.18.0", sha256: nodeDigest },
        helper,
        frontendLockSha256: await hashFile(
          path.join(front, "package-lock.json"),
        ),
        optionalOutlook: !withoutOutlook,
        ...(mailLockSha256 ? { mailLockSha256 } : {}),
        files,
      };
    await writeFile(
      path.join(resources, "package-manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    await command("/usr/bin/codesign", [
      "--force",
      "--sign",
      signIdentity,
      ...(signIdentity === "-" ? [] : ["--options", "runtime", "--timestamp"]),
      app,
    ]);
    await command("/usr/bin/codesign", ["--verify", "--strict", "--deep", app]);
    if (notaryProfile) {
      if (signIdentity === "-")
        throw Error("Notarization requires Developer ID signing");
      await command("/usr/bin/ditto", [
        "-c",
        "-k",
        "--keepParent",
        app,
        path.join(stage, "notarize.zip"),
      ]);
      await command(
        "/usr/bin/xcrun",
        [
          "notarytool",
          "submit",
          path.join(stage, "notarize.zip"),
          "--keychain-profile",
          notaryProfile,
          "--wait",
        ],
        { timeout: 900_000 },
      );
      await command("/usr/bin/xcrun", ["stapler", "staple", app]);
    }
    await symlink("/Applications", path.join(volume, "Applications"));
    await writeFile(
      path.join(volume, "Read me.txt"),
      "将 FocusDesk.app 拖到 Applications 后打开。资料保存在本机 Application Support；已有经核实的本机安装可沿用原资料库。\n此包不含个人资料、账户或模型。可选模型需要用户明确配置后才会接入。\n" +
        (signIdentity === "-"
          ? "此构建使用本机临时签名，未公证；macOS 可能需要用户确认打开。正式对外发行需 Developer ID 签名与公证。\n"
          : ""),
    );
    await mkdir(output, { recursive: false });
    await rename(app, path.join(output, "FocusDesk.app"));
    if (dmg) {
      await cp(path.join(output, "FocusDesk.app"), app, { recursive: true });
      await command("/usr/bin/hdiutil", [
        "create",
        "-srcfolder",
        volume,
        "-volname",
        "FocusDesk",
        "-format",
        "UDZO",
        path.join(output, `FocusDesk-${arch}.dmg`),
      ]);
      await command("/usr/bin/hdiutil", [
        "verify",
        path.join(output, `FocusDesk-${arch}.dmg`),
      ]);
    }
    const receipt = {
      sourceCommit: rev,
      arch,
      helperBuildKey: key,
      signing: signIdentity === "-" ? "ad-hoc" : "Developer ID",
      notarized: !!notaryProfile,
      nodeSha256: nodeDigest,
      app: "FocusDesk.app",
      ...(dmg
        ? {
            dmg: `FocusDesk-${arch}.dmg`,
            dmgSha256: await hashFile(
              path.join(output, `FocusDesk-${arch}.dmg`),
            ),
          }
        : {}),
    };
    await writeFile(
      path.join(output, "build-receipt.json"),
      JSON.stringify(receipt, null, 2) + "\n",
    );
    return receipt;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  (await realpath(process.argv[1])) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2),
    get = (name) => {
      const i = args.indexOf(name);
      return i < 0 ? undefined : args[i + 1];
    };
  packageMac({
    repo: get("--repo"),
    commit: get("--commit") ?? "HEAD",
    output: get("--output"),
    node: get("--node"),
    nodeLicense: get("--node-license"),
    nodeSha256: get("--node-sha256"),
    dependencies: get("--dependencies"),
    helperApp: get("--helper-app"),
    buildHelper: args.includes("--build-helper"),
    arch: get("--arch") ?? process.arch,
    signIdentity: get("--sign-identity") ?? "-",
    notaryProfile: get("--notary-profile"),
    outlookPackager: get("--outlook-packager"),
    mailDependencies: get("--mail-dependencies"),
    withoutOutlook: args.includes("--without-outlook"),
    dmg: !args.includes("--no-dmg"),
  })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
}
