import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, writeFile, mkdir, rm, cp } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { safeLocalModel, locations, removeOwnedInstance } from "../runtime.mjs";
import { copyRuntimeTree, inventory } from "../package.mjs";
const run = promisify(execFile),
  repo = fileURLToPath(new URL("../../..", import.meta.url));
const integration =
  process.platform === "darwin" &&
  process.env.FOCUSDESK_TEST_HELPER &&
  process.env.FOCUSDESK_TEST_INSPECTOR;

test("local model selection rejects credentials, non-loopback destinations and implicit discovery", () => {
  for (const endpoint of [
    "https://127.0.0.1:18187",
    "http://example.com",
    "http://127.0.0.1:18187/?token=x",
    "http://user:pass@127.0.0.1:18187",
  ])
    assert.equal(safeLocalModel({ endpoint, model: "m" }), null);
  assert.deepEqual(
    safeLocalModel({ endpoint: "http://127.0.0.1:18187", model: "m" }),
    { endpoint: "http://127.0.0.1:18187", model: "m" },
  );
});
test("stale instance cleanup cannot unlink a different launch or terminate another process", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fd-app-instance-")),
    file = path.join(dir, "instance.json");
  try {
    await writeFile(
      file,
      JSON.stringify({ instanceId: "new", pid: process.pid }),
      { mode: 0o600 },
    );
    await removeOwnedInstance(file, { instanceId: "old", pid: process.pid });
    assert.equal(JSON.parse(await readFile(file)).instanceId, "new");
    await removeOwnedInstance(file, { instanceId: "new", pid: process.pid });
    await assert.rejects(readFile(file), { code: "ENOENT" });
    assert.ok(process.pid > 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("runtime export rejects source symlinks and excludes personal data, secrets and model weights", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fd-app-export-"));
  try {
    const from = path.join(dir, "from"),
      to = path.join(dir, "to");
    await mkdir(from);
    for (const name of [
      "ok.ts",
      ".env.local",
      "weights.gguf",
      "private.key",
      "note.eml",
    ])
      await writeFile(path.join(from, name), name);
    await mkdir(path.join(from, "data"));
    await writeFile(path.join(from, "data/tasks.json"), "PRIVATE");
    await copyRuntimeTree(from, to);
    assert.deepEqual(Object.keys(await inventory(to)), ["ok.ts"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
async function resources(t) {
  const root = await mkdtemp(path.join(tmpdir(), "fd-self-contained-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const res = path.join(root, "Moved FocusDesk.app/Contents/Resources"),
    work = path.join(res, "workbench");
  await mkdir(work, { recursive: true });
  for (const name of ["backend/src", "backend/public", "contracts"])
    await copyRuntimeTree(path.join(repo, name), path.join(work, name));
  await cp(
    path.join(repo, "backend/server.ts"),
    path.join(work, "backend/server.ts"),
  );
  await cp(path.join(repo, "package.json"), path.join(work, "package.json"));
  await writeFile(
    path.join(work, "focusdesk.config.json"),
    '{"host":"127.0.0.1","port":8787}',
  );
  await mkdir(path.join(work, "frontend/dist/assets"), { recursive: true });
  await writeFile(
    path.join(work, "frontend/dist/index.html"),
    "<title>FocusDesk isolated fixture</title>",
  );
  await writeFile(
    path.join(work, "frontend/dist/assets/app.js"),
    'console.log("isolated")',
  );
  await mkdir(path.join(res, "runtime/bin"), { recursive: true });
  await run("/bin/cp", [
    "-c",
    process.execPath,
    path.join(res, "runtime/bin/node"),
  ]);
  await mkdir(path.join(res, "launcher"));
  await cp(
    path.join(repo, "launcher/macos/runtime.mjs"),
    path.join(res, "launcher/runtime.mjs"),
  );
  await mkdir(path.join(res, "native"));
  const helper = path.join(res, "native/FocusDesk Screen Recorder.app");
  await run("/usr/bin/ditto", [process.env.FOCUSDESK_TEST_HELPER, helper]);
  const key = await readFile(
      path.join(helper, "Contents/Resources/build-key"),
      "utf8",
    ),
    signature = (await run("/usr/bin/codesign", ["-d", "--verbose=4", helper]))
      .stderr;
  const files = await inventory(res);
  const hash = await import("../runtime.mjs");
  const manifest = {
    schemaVersion: 1,
    product: "FocusDesk",
    sourceCommit: "a".repeat(40),
    files,
    node: {
      version: "24.18.0",
      sha256: await hash.hashFile(path.join(res, "runtime/bin/node")),
    },
    helper: {
      path: "native/FocusDesk Screen Recorder.app",
      buildKey: key,
      bundleIdentifier: "app.focusdesk.ScreenRecorder",
      executableSha256: await hash.hashFile(
        path.join(helper, "Contents/MacOS/FocusDeskCapture"),
      ),
      cdhash: /CDHash=(\w+)/.exec(signature)[1],
    },
  };
  await writeFile(
    path.join(res, "package-manifest.json"),
    JSON.stringify(manifest),
  );
  const home = path.join(root, "home");
  await mkdir(home);
  return { root, res, home, inspector: process.env.FOCUSDESK_TEST_INSPECTOR };
}
function client(f, args) {
  return spawn(
    path.join(f.res, "runtime/bin/node"),
    [
      path.join(f.res, "launcher/runtime.mjs"),
      "--resources",
      f.res,
      "--inspector",
      f.inspector,
      ...args,
    ],
    {
      env: {
        ...process.env,
        HOME: f.home,
        FOCUSDESK_MODEL_URL: "http://127.0.0.1:1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}
async function ready(child) {
  let text = "",
    errors = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("fixture timeout " + errors)),
      30000,
    );
    child.stderr.on("data", (d) => {
      errors += d;
    });
    child.stdout.on("data", (d) => {
      text += d;
      const line = text.split("\n").find((l) => l.startsWith("{"));
      if (line) {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      }
    });
    child.once("exit", (code) => {
      if (!text) {
        clearTimeout(timer);
        reject(Error("fixture exit " + code + " " + errors));
      }
    });
  });
}
async function stop(child) {
  if (child.exitCode !== null) return;
  const ended = once(child, "exit");
  child.stdin.write("STOP\n");
  await ended;
}

test(
  "new HOME installs the bundled precompiled helper once and the adapter verifies it without Xcode or permissions",
  { skip: !integration },
  async (t) => {
    const f = await resources(t),
      user = path.join(f.home, "Library/Application Support/FocusDesk");
    const first = client(f, ["--initialize-only", "--user-data-dir", user]);
    const result = await ready(first);
    await once(first, "exit");
    assert.equal(result.initialized, true);
    assert.equal(result.helper.preserved, false);
    assert.deepEqual(JSON.parse(await readFile(result.dataPath)).tasks, []);
    const index = path.join(
        f.home,
        "Library/Caches/FocusDesk/ForegroundCapture/screen-recorder-selection.json",
      ),
      before = await readFile(index);
    const second = client(f, ["--initialize-only", "--user-data-dir", user]);
    const again = await ready(second);
    await once(second, "exit");
    assert.equal(again.helper.preserved, true);
    assert.deepEqual(await readFile(index), before);
  },
);

test(
  "relocated self-contained cold start, repeat open and another genuine library never replace the binding",
  { skip: !integration },
  async (t) => {
    const f = await resources(t),
      firstPort = await port(),
      secondPort = await port(),
      userA = path.join(f.home, "A"),
      userB = path.join(f.home, "B");
    const a = client(f, [
      "--user-data-dir",
      userA,
      "--port",
      String(firstPort),
    ]);
    t.after(() => stop(a));
    const ar = await ready(a);
    assert.equal(ar.reused, false);
    assert.ok((await fetch(ar.url)).ok);
    const repeated = client(f, [
      "--user-data-dir",
      userA,
      "--port",
      String(firstPort),
    ]);
    const again = await ready(repeated);
    await once(repeated, "exit");
    assert.equal(again.reused, true);
    assert.equal(again.pid, ar.pid);
    assert.ok((await fetch(ar.url)).ok);
    const b = client(f, [
      "--user-data-dir",
      userB,
      "--port",
      String(secondPort),
    ]);
    t.after(() => stop(b));
    const br = await ready(b);
    const binding = path.join(userA, "config/macos-install.json"),
      saved = {
        schemaVersion: 1,
        mode: "existing-library",
        dataPath: ar.dataPath,
        port: secondPort,
        provenance: { kind: "app" },
      };
    await writeFile(binding, JSON.stringify(saved), { mode: 0o600 });
    await cp(
      path.join(userB, "runtime/instance.json"),
      path.join(userA, "runtime/instance.json"),
    );
    const rejected = client(f, [
      "--user-data-dir",
      userA,
      "--port",
      String(secondPort),
    ]);
    let errors = "";
    rejected.stderr.on("data", (d) => (errors += d));
    const [code] = await once(rejected, "exit");
    assert.equal(code, 1);
    assert.match(errors, /LIBRARY_CONFLICT/);
    assert.deepEqual(JSON.parse(await readFile(binding)), saved);
    assert.ok((await fetch(br.url)).ok);
    await stop(a);
    await stop(b);
  },
);

test(
  "a lookalike website is never opened or stopped",
  { skip: !integration },
  async (t) => {
    const f = await resources(t),
      p = await port();
    const foreign = spawn(
      process.execPath,
      [
        "-e",
        `require('node:http').createServer((q,s)=>s.end('<title>FocusDesk</title>')).listen(${p},'127.0.0.1')`,
      ],
      { stdio: "ignore" },
    );
    t.after(() => foreign.kill());
    await new Promise((r) => setTimeout(r, 250));
    const attempted = client(f, ["--probe", "--port", String(p)]);
    let errors = "";
    attempted.stderr.on("data", (d) => (errors += d));
    const [code] = await once(attempted, "exit");
    assert.equal(code, 1);
    assert.match(errors, /PORT_IN_USE/);
    assert.ok((await fetch("http://127.0.0.1:" + p)).ok);
  },
);

test("first-install environments cannot inherit a model listener or contaminate the frontend build", async () => {
  const { backendEnvironment } = await import("../runtime.mjs"),
    { cleanBuildEnvironment } = await import("../package.mjs");
  const incoming = {
    HOME: "/isolated",
    FOCUSDESK_MODEL_URL: "http://127.0.0.1:18187",
    FOCUSDESK_MODEL_NAME: "unexpected",
    FOCUSDESK_TRIAL_PORT: "7777",
    NODE_OPTIONS: "--inspect",
    VITE_API_BASE_URL: "https://example.invalid",
    VITE_MAIL_PAGE_URL: "http://other.invalid",
    VITE_DATA_SOURCE: "live",
  };
  const cold = backendEnvironment("/package/resources", null, incoming);
  assert.equal(cold.FOCUSDESK_MODEL_URL, "disabled");
  assert.equal(cold.FOCUSDESK_TRIAL_PORT, undefined);
  assert.equal(cold.NODE_OPTIONS, undefined);
  const build = cleanBuildEnvironment(incoming, "/runtime/bin/node");
  for (const key of [
    "VITE_API_BASE_URL",
    "VITE_MAIL_PAGE_URL",
    "VITE_DATA_SOURCE",
    "FOCUSDESK_TRIAL_PORT",
    "NODE_OPTIONS",
  ])
    assert.equal(build[key], undefined);
});
