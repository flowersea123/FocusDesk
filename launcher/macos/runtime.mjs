import path from "node:path";
import { homedir } from "node:os";
import { constants } from "node:fs";
import {
  access,
  chmod,
  cp,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const run = promisify(execFile);
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
export async function hashFile(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}
async function exists(file) {
  try {
    await lstat(file);
    return true;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}
async function privateJSON(file) {
  const info = await lstat(file);
  if (
    info.isSymbolicLink() ||
    !info.isFile() ||
    info.uid !== process.getuid() ||
    info.size > 256_000
  )
    fail("UNTRUSTED_LOCAL_FILE");
  return JSON.parse(await readFile(file, "utf8"));
}
async function atomicJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID();
  const fd = await open(temp, "wx", 0o600);
  try {
    await fd.writeFile(JSON.stringify(value, null, 2) + "\n");
    await fd.sync();
  } finally {
    await fd.close();
  }
  await rename(temp, file);
}
export function locations(
  resources,
  userRoot = path.join(homedir(), "Library/Application Support/FocusDesk"),
) {
  const root = path.resolve(userRoot);
  return {
    resources: path.resolve(resources),
    workbench: path.join(resources, "workbench"),
    userRoot: root,
    binding: path.join(root, "config/macos-install.json"),
    localModel: path.join(root, "config/local-model.json"),
    instance: path.join(root, "runtime/instance.json"),
    cache: path.join(homedir(), "Library/Caches/FocusDesk/ForegroundCapture"),
  };
}
export async function readManifest(resources, { verify = true } = {}) {
  const file = path.join(resources, "package-manifest.json"),
    m = JSON.parse(await readFile(file, "utf8"));
  if (
    m.product !== "FocusDesk" ||
    m.schemaVersion !== 1 ||
    !/^[a-f0-9]{40}$/.test(m.sourceCommit) ||
    !m.files ||
    !m.helper ||
    m.node.version !== "24.18.0"
  )
    fail("PACKAGE_INVALID");
  if (verify)
    for (const [name, digest] of Object.entries(m.files)) {
      if (
        path.isAbsolute(name) ||
        name.split("/").includes("..") ||
        !/^[a-f0-9]{64}$/.test(digest) ||
        (await hashFile(path.join(resources, name))) !== digest
      )
        fail("PACKAGE_INVALID");
    }
  return m;
}
async function verifyHelper(app, expected) {
  if ((await lstat(app)).isSymbolicLink()) fail("HELPER_INVALID");
  if (
    (await readFile(path.join(app, "Contents/Resources/build-key"), "utf8")) !==
    expected.buildKey
  )
    fail("HELPER_BUILD_MISMATCH");
  if (
    (await hashFile(path.join(app, "Contents/MacOS/FocusDeskCapture"))) !==
    expected.executableSha256
  )
    fail("HELPER_BINARY_MISMATCH");
  await run("/usr/bin/codesign", ["--verify", "--strict", app], {
    timeout: 6000,
  });
  const { stderr } = await run(
    "/usr/bin/codesign",
    ["-d", "--verbose=4", app],
    { timeout: 6000 },
  );
  if (
    !stderr.split("\n").includes("Identifier=" + expected.bundleIdentifier) ||
    !stderr.split("\n").includes("CDHash=" + expected.cdhash)
  )
    fail("HELPER_SIGNATURE_MISMATCH");
}
/** Bootstrap only a previously unselected profile. A selected authorized app is
 * always preserved; no compile, permission request or re-sign takes place. */
export async function initializeHelper(loc, m) {
  const { acquireDataLock, canonicalDataPath } = await import(
    pathToFileURL(path.join(loc.workbench, "backend/src/data-lock.ts"))
  );
  await mkdir(loc.cache, { recursive: true, mode: 0o700 });
  const lock = await acquireDataLock(path.join(loc.cache, "package-bootstrap"));
  try {
    const index = path.join(loc.cache, "screen-recorder-selection.json"),
      alias = path.join(loc.cache, "FocusDesk Screen Recorder.app");
    const { verifySelectedForegroundHelper } = await import(
      pathToFileURL(
        path.join(loc.workbench, "backend/src/foreground-mac/adapter.ts"),
      )
    );
    const journal = path.join(loc.cache, "package-bootstrap.json");
    const managedApp = await canonicalDataPath(
      path.join(
        loc.userRoot,
        "native",
        m.helper.buildKey,
        "FocusDesk Screen Recorder.app",
      ),
    );
    if (
      (await exists(index)) &&
      !(await exists(alias)) &&
      (await exists(journal))
    ) {
      const transaction = await privateJSON(journal),
        selected = await privateJSON(index);
      if (
        transaction.schemaVersion === 1 &&
        transaction.appPath === managedApp &&
        selected.appPath === managedApp &&
        transaction.indexSha256 === (await hashFile(index))
      ) {
        await verifyHelper(managedApp, m.helper);
        if ((await hashFile(selected.receiptPath)) !== selected.receiptSha256)
          fail("HELPER_INVALID");
        await symlink(managedApp, alias);
      }
    }
    if ((await exists(index)) || (await exists(alias))) {
      if (!(await verifySelectedForegroundHelper(m.helper.buildKey)))
        fail("EXISTING_HELPER_REQUIRES_REVIEW");
      await rm(journal, { force: true });
      return {
        preserved: true,
        buildKey: m.helper.buildKey,
        appPath: (await privateJSON(index)).appPath,
      };
    }
    const app = managedApp,
      receiptPath = path.join(path.dirname(app), "identity.json");
    await verifyHelper(path.join(loc.resources, m.helper.path), m.helper);
    if (!(await exists(app))) {
      await mkdir(path.dirname(app), { recursive: true, mode: 0o700 });
      const stage = path.join(path.dirname(app), ".install-" + randomUUID());
      await mkdir(stage, { mode: 0o700 });
      const temp = path.join(stage, "FocusDesk Screen Recorder.app");
      await run(
        "/usr/bin/ditto",
        [path.join(loc.resources, m.helper.path), temp],
        { timeout: 15_000 },
      );
      await verifyHelper(temp, m.helper);
      await rename(temp, app);
      await rm(stage, { recursive: true, force: true });
    }
    await verifyHelper(app, m.helper);
    const receipt = {
      schemaVersion: 1,
      displayName: "FocusDesk Screen Recorder",
      bundleIdentifier: m.helper.bundleIdentifier,
      appPath: app,
      buildKey: m.helper.buildKey,
      executableSha256: m.helper.executableSha256,
      cdhash: m.helper.cdhash,
    };
    await atomicJSON(receiptPath, receipt);
    const value = {
      schemaVersion: 1,
      appPath: app,
      bundleIdentifier: m.helper.bundleIdentifier,
      buildKey: m.helper.buildKey,
      executableSha256: m.helper.executableSha256,
      cdhash: m.helper.cdhash,
      receiptPath,
      receiptSha256: await hashFile(receiptPath),
    };
    const indexText = JSON.stringify(value, null, 2) + "\n";
    await atomicJSON(journal, {
      schemaVersion: 1,
      appPath: app,
      indexSha256: createHash("sha256").update(indexText).digest("hex"),
    });
    // An exclusive index commit cannot replace another app's selection.
    const fd = await open(index, "wx", 0o600);
    try {
      await fd.writeFile(indexText);
      await fd.sync();
    } finally {
      await fd.close();
    }
    try {
      await symlink(app, alias);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (!(await verifySelectedForegroundHelper(m.helper.buildKey)))
      fail("HELPER_INVALID");
    await rm(journal, { force: true });
    return { preserved: false, buildKey: m.helper.buildKey, appPath: app };
  } finally {
    await lock.release();
  }
}
export function safeLocalModel(value) {
  if (
    !value ||
    typeof value.endpoint !== "string" ||
    typeof value.model !== "string" ||
    !value.model.trim() ||
    value.model.length > 120
  )
    return null;
  try {
    const u = new URL(value.endpoint);
    if (
      u.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) &&
      !u.username &&
      !u.password &&
      u.pathname === "/" &&
      !u.search &&
      !u.hash
    )
      return { endpoint: u.origin, model: value.model };
  } catch {}
  return null;
}
async function modelRunner() {
  try {
    return await import("./model-runner.mjs");
  } catch (error) {
    if (error.code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}
async function modelConfig(loc, binding, inspector) {
  try {
    const settings = (await exists(loc.localModel))
      ? await privateJSON(loc.localModel)
      : binding?.localModel;
    if (!settings) return null;
    const runner = await modelRunner();
    return runner
      ? await runner.ensureLocalModel(settings, {
          inspectProcess: (pid) => inspectProcess(inspector, pid),
        })
      : null;
  } catch {
    return null;
  } // Optional model failure never prevents basic workbench access.
}

async function inspectProcess(inspector, pid) {
  if (!Number.isInteger(pid) || pid <= 1) fail("SERVICE_NOT_FOCUSDESK");
  const { stdout } = await run(inspector, ["--inspect-process", String(pid)], {
    timeout: 4000,
    maxBuffer: 32_000,
  });
  const info = JSON.parse(stdout);
  if (
    info.pid !== pid ||
    info.uid !== process.getuid() ||
    !Array.isArray(info.argv) ||
    !path.isAbsolute(info.exe)
  )
    fail("SERVICE_NOT_FOCUSDESK");
  return info;
}
async function listener(port) {
  const { stdout } = await run(
    "/usr/sbin/lsof",
    ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
    { timeout: 3000 },
  ).catch((e) => (e.code === 1 ? { stdout: "" } : Promise.reject(e)));
  const ids = [...new Set(stdout.trim().split(/\s+/).filter(Boolean))];
  if (!ids.length) return null;
  if (ids.length !== 1 || !/^\d+$/.test(ids[0])) fail("PORT_IN_USE");
  return Number(ids[0]);
}
function options(argv) {
  const result = {};
  for (let i = 2; i < argv.length; i += 2) {
    if (
      !["--host", "--port", "--data", "--dist", "--config"].includes(argv[i]) ||
      !argv[i + 1] ||
      result[argv[i]] !== undefined
    )
      fail("SERVICE_NOT_FOCUSDESK");
    result[argv[i]] = argv[i + 1];
  }
  return result;
}
async function verifyPage(port, site, files) {
  for (const name of [
    "index.html",
    ...Object.keys(files)
      .filter((name) => /^assets\/.*\.(?:js|css)$/.test(name))
      .slice(0, 2),
  ]) {
    if (!files[name]) fail("SERVICE_NOT_FOCUSDESK");
    const response = await fetch(
      `http://127.0.0.1:${port}/` + (name === "index.html" ? "" : name),
      { redirect: "error", signal: AbortSignal.timeout(3000) },
    );
    if (
      !response.ok ||
      createHash("sha256")
        .update(Buffer.from(await response.arrayBuffer()))
        .digest("hex") !== files[name] ||
      (await hashFile(path.join(site, name))) !== files[name]
    )
      fail("SERVICE_NOT_FOCUSDESK");
  }
}
/** Existing deployment reuse is authorized by an exact listener process,
 * published provenance and served static hashes, never a page title. */
export async function verifyExisting(loc, m, { port = 8787, inspector } = {}) {
  const pid = await listener(port);
  if (!pid) return null;
  const info = await inspectProcess(inspector, pid),
    argv = info.argv;
  if (
    argv.length < 2 ||
    !path.isAbsolute(argv[1]) ||
    path.basename(argv[1]) !== "server.ts" ||
    path.basename(path.dirname(argv[1])) !== "backend" ||
    info.exe !== (await realpath(argv[0]))
  )
    fail("PORT_IN_USE");
  const root = path.dirname(path.dirname(argv[1])),
    args = options(argv);
  if (
    Number(args["--port"]) !== port ||
    !["127.0.0.1", "0.0.0.0"].includes(args["--host"]) ||
    !path.isAbsolute(args["--data"] ?? "") ||
    !path.isAbsolute(args["--dist"] ?? "")
  )
    fail("PORT_IN_USE");
  if ((await hashFile(argv[1])) !== m.files["workbench/backend/server.ts"])
    fail("SERVICE_NOT_FOCUSDESK");
  // An app-owned process is attested by its private instance record and package.
  if (await exists(loc.instance)) {
    const instance = await privateJSON(loc.instance);
    if (
      instance.pid === pid &&
      instance.serverPath === argv[1] &&
      instance.dataPath === args["--data"] &&
      instance.port === port
    ) {
      const own = await readManifest(instance.resources);
      if ((await hashFile(info.exe)) !== own.node.sha256)
        fail("SERVICE_NOT_FOCUSDESK");
      const files = Object.fromEntries(
        Object.entries(own.files)
          .filter(([k]) => k.startsWith("workbench/frontend/dist/"))
          .map(([k, v]) => [k.slice("workbench/frontend/dist/".length), v]),
      );
      await verifyPage(port, args["--dist"], files);
      return {
        pid,
        port,
        dataPath: args["--data"],
        provenance: { kind: "app", commit: own.sourceCommit },
        localModel: instance.localModel,
      };
    }
  }
  const cache = path.dirname(root),
    project = path.dirname(path.dirname(cache));
  if (
    path.basename(cache) !== "releases" ||
    path.basename(path.dirname(cache)) !== ".cache" ||
    path.basename(root).startsWith("hub-") === false
  )
    fail("PORT_IN_USE");
  const control = path.join(cache, ".published"),
    audit = path.resolve(
      (await readFile(path.join(control, "current"), "utf8")).trim(),
    );
  if (path.dirname(audit) !== path.join(control, "audits"))
    fail("SERVICE_NOT_FOCUSDESK");
  const release = await privateJSON(path.join(audit, "releases.json"));
  if (
    release.new !== root ||
    release.webRoot !== args["--dist"] ||
    !/^\w{40}$/.test(release.commit) ||
    release.capture !== m.helper.buildKey ||
    args["--data"] !== path.join(project, "backend/data/tasks.json")
  )
    fail("SERVICE_NOT_FOCUSDESK");
  const files = await privateJSON(path.join(audit, "asset-sha256.json"));
  await verifyPage(port, args["--dist"], files);
  const boot = await privateJSON(path.join(audit, "boot-env.json"));
  let localModel = null;
  const runner = await modelRunner();
  if (runner)
    try {
      localModel = await runner.discoverLegacyModel({
        projectRoot: project,
        inspectProcess: (pid) => inspectProcess(inspector, pid),
      });
    } catch {}
  if (!localModel) {
    const explicit = safeLocalModel({
      endpoint: boot.FOCUSDESK_MODEL_URL,
      model: boot.FOCUSDESK_MODEL_NAME ?? "focusdesk-mail",
    });
    const defaultPair =
      explicit &&
      new URL(explicit.endpoint).port === "18187" &&
      explicit.model === "focusdesk-mail";
    if (explicit && !defaultPair) localModel = explicit;
  }
  return {
    pid,
    port,
    dataPath: args["--data"],
    provenance: { kind: "published", auditPath: audit, commit: release.commit },
    localModel,
  };
}
export async function initializeData(loc, binding) {
  const { ensureDesktopData, readDesktopFile, validateDesktopSource } =
    await import(
      pathToFileURL(path.join(loc.workbench, "backend/src/desktop-data.ts"))
    );
  if (binding) {
    if (
      binding.schemaVersion !== 1 ||
      binding.mode !== "existing-library" ||
      !path.isAbsolute(binding.dataPath) ||
      !Number.isInteger(binding.port)
    )
      fail("INSTALL_BINDING_INVALID");
    validateDesktopSource(
      (await readDesktopFile(binding.dataPath)).bytes.toString("utf8"),
    );
    return { dataPath: binding.dataPath, port: binding.port };
  }
  const configPath = path.join(loc.userRoot, "config/focusdesk.config.json"),
    had = await exists(configPath);
  const data = await ensureDesktopData(loc.userRoot);
  if (!had) await atomicJSON(configPath, { host: "127.0.0.1", port: 8787 });
  return {
    ...data,
    port: JSON.parse(await readFile(configPath, "utf8")).port ?? 8787,
  };
}
export async function launchWorkbench({
  resources,
  userRoot,
  port,
  inspector,
  probe = false,
  initializeOnly = false,
  emit = () => {},
}) {
  resources = await realpath(resources);
  const preliminary = locations(resources, userRoot);
  const { canonicalDataPath } = await import(
    pathToFileURL(path.join(preliminary.workbench, "backend/src/data-lock.ts"))
  );
  const loc = locations(
      resources,
      await canonicalDataPath(preliminary.userRoot),
    ),
    m = await readManifest(resources);
  let binding = (await exists(loc.binding))
    ? await privateJSON(loc.binding)
    : null;
  const saved = (await exists(
    path.join(loc.userRoot, "config/focusdesk.config.json"),
  ))
    ? await privateJSON(path.join(loc.userRoot, "config/focusdesk.config.json"))
    : null;
  const chosenPort = port ?? binding?.port ?? saved?.port ?? 8787;
  if (!Number.isInteger(chosenPort) || chosenPort < 1 || chosenPort > 65535)
    fail("CONFIG_INVALID");
  if (initializeOnly) {
    const helper = await initializeHelper(loc, m),
      data = await initializeData(loc, binding);
    return {
      initialized: true,
      helper,
      dataPath: data.dataPath,
      model: "disabled-until-explicitly-configured",
    };
  }
  const existing = await verifyExisting(loc, m, {
    port: chosenPort,
    inspector,
  });
  if (existing) {
    if (binding) {
      if (
        binding.schemaVersion !== 1 ||
        binding.mode !== "existing-library" ||
        !path.isAbsolute(binding.dataPath ?? "")
      )
        fail("INSTALL_BINDING_INVALID");
      if (
        (await realpath(existing.dataPath)) !==
        (await realpath(binding.dataPath))
      )
        fail("LIBRARY_CONFLICT");
    }
    if (!probe) {
      await atomicJSON(loc.binding, {
        schemaVersion: 1,
        mode: "existing-library",
        dataPath: existing.dataPath,
        port: existing.port,
        provenance: existing.provenance,
      });
      if (existing.localModel && !(await exists(loc.localModel)))
        await atomicJSON(loc.localModel, existing.localModel);
    }
    return {
      reused: true,
      pid: existing.pid,
      url: `http://127.0.0.1:${chosenPort}/`,
      dataPath: existing.dataPath,
      stop: async () => {},
    };
  }
  if (probe) return { reused: false, running: false };
  const helper = await initializeHelper(loc, m),
    data = await initializeData(loc, binding);
  if (initializeOnly)
    return {
      initialized: true,
      helper,
      dataPath: data.dataPath,
      model: "disabled-until-explicitly-configured",
    };
  const { acquireDataLock } = await import(
    pathToFileURL(path.join(loc.workbench, "backend/src/data-lock.ts"))
  );
  await mkdir(path.join(loc.userRoot, "runtime"), {
    recursive: true,
    mode: 0o700,
  });
  const hostLock = await acquireDataLock(
    path.join(loc.userRoot, "runtime/launcher"),
  );
  let child, stopPromise;
  const instanceId = randomUUID();
  try {
    if (await listener(chosenPort)) fail("PORT_IN_USE");
    const model = await modelConfig(loc, binding, inspector),
      node = path.join(resources, "runtime/bin/node");
    const env = backendEnvironment(resources, model);
    const serverPath = path.join(loc.workbench, "backend/server.ts");
    child = fork(
      serverPath,
      [
        "--host",
        "127.0.0.1",
        "--port",
        String(chosenPort),
        "--data",
        data.dataPath,
        "--dist",
        path.join(loc.workbench, "frontend/dist"),
      ],
      {
        execPath: node,
        cwd: loc.workbench,
        env,
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    child.stderr.resume(); // Never persist backend output, request text or account data.
    const exited = new Promise((resolve) => {
      child.once("exit", resolve);
      child.once("error", resolve);
    });
    const stop = () =>
      (stopPromise ??= (async () => {
        if (child.exitCode === null && child.signalCode === null) {
          child.send?.({ type: "focusdesk-stop" }, () => {});
          const timer = setTimeout(() => child.kill(), 8000);
          timer.unref();
          await exited;
          clearTimeout(timer);
        }
        await removeOwnedInstance(loc.instance, { instanceId, pid: child.pid });
        await hostLock.release();
      })());
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("STARTUP_TIMEOUT")), 25000);
      timer.unref();
      child.once("error", reject);
      child.once("exit", () => reject(Error("BACKEND_START_FAILED")));
      child.on("message", (msg) => {
        if (msg?.type === "focusdesk-ready") {
          clearTimeout(timer);
          resolve(msg);
        }
        if (msg?.type === "focusdesk-error") {
          clearTimeout(timer);
          reject(Error(msg.code));
        }
      });
    });
    const actualPort = Number(new URL(ready.connectionUrl).port);
    if (ready.dataPath !== data.dataPath || actualPort !== Number(chosenPort))
      fail("INVALID_BINDING");
    await atomicJSON(loc.instance, {
      schemaVersion: 1,
      instanceId,
      pid: child.pid,
      serverPath,
      dataPath: data.dataPath,
      port: actualPort,
      resources: loc.resources,
      localModel: model,
    });
    const files = Object.fromEntries(
      Object.entries(m.files)
        .filter(([k]) => k.startsWith("workbench/frontend/dist/"))
        .map(([k, v]) => [k.slice("workbench/frontend/dist/".length), v]),
    );
    await verifyPage(
      actualPort,
      path.join(loc.workbench, "frontend/dist"),
      files,
    );
    return {
      reused: false,
      pid: child.pid,
      url: `http://127.0.0.1:${actualPort}/`,
      dataPath: data.dataPath,
      stop,
      exited,
    };
  } catch (error) {
    if (child && child.exitCode === null) child.kill();
    await hostLock.release();
    throw error;
  }
}

export async function removeOwnedInstance(file, expected) {
  try {
    const current = await privateJSON(file);
    if (
      current.instanceId === expected.instanceId &&
      current.pid === expected.pid
    )
      await rm(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export function backendEnvironment(resources, model, inherited = process.env) {
  const env = { ...inherited };
  for (const key of Object.keys(env))
    if (
      key.startsWith("FOCUSDESK_") ||
      key === "NODE_OPTIONS" ||
      key === "NODE_PATH"
    )
      delete env[key];
  const configured = safeLocalModel(model);
  env.FOCUSDESK_MODEL_URL = configured?.endpoint ?? "disabled";
  env.FOCUSDESK_MODEL_NAME = configured?.model ?? "focusdesk-mail";
  env.PATH =
    path.join(resources, "runtime/bin") + ":/usr/bin:/bin:/usr/sbin:/sbin";
  return env;
}

async function main() {
  const args = process.argv.slice(2),
    value = (name) => {
      const i = args.indexOf(name);
      return i < 0 ? undefined : args[i + 1];
    };
  const resources =
    value("--resources") ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = await launchWorkbench({
    resources,
    userRoot: value("--user-data-dir"),
    port: value("--port") ? Number(value("--port")) : undefined,
    inspector: value("--inspector"),
    probe: args.includes("--probe"),
    initializeOnly: args.includes("--initialize-only"),
  });
  const { stop, exited, ...info } = result;
  process.stdout.write(JSON.stringify({ event: "ready", ...info }) + "\n");
  if (!exited) return;
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await stop();
    process.exitCode = 0;
  };
  process.on("SIGTERM", () => void close());
  process.on("SIGINT", () => void close());
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    if (line === "STOP") void close();
    else if (line === "OPEN")
      process.stdout.write(JSON.stringify({ event: "ready", ...info }) + "\n");
  });
  const parent = process.ppid;
  const timer = setInterval(() => {
    if (process.ppid !== parent) void close();
  }, 1000);
  timer.unref();
  await exited;
  clearInterval(timer);
  input.close();
  if (!closing)
    process.stdout.write(
      JSON.stringify({ event: "error", code: "BACKEND_EXIT" }) + "\n",
    );
  await stop();
}
if (
  process.argv[1] &&
  (await realpath(process.argv[1])) === fileURLToPath(import.meta.url)
)
  main().catch((error) => {
    process.stderr.write(
      JSON.stringify({
        event: "error",
        code: error.code ?? error.message ?? "LAUNCH_FAILED",
      }) + "\n",
    );
    process.exitCode = 1;
  });
