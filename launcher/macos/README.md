# macOS application release

The application contains a Swift/WKWebView window, Node 24.18.0, the committed backend/contracts, a freshly built frontend, the matching precompiled screen recorder, and the optional Outlook runtime. The installed application never needs Python, Git, npm, Xcode, the source checkout, model weights or a developer cache. Build tools are needed only on the release host.

Closing the red window button leaves the application and its recording service running. Finder/Dock reopen restores the window. Quit stops only a backend started by this application; an existing verified published Hub is left running. External links and login flows open in the default browser. Local file selectors and download/save panels are implemented by WKWebView delegates.

## Build from one committed source

Run on macOS with a clean release checkout. Supply an architecture-matched Node 24.18.0 binary and its LICENSE, the locked frontend/mail dependency trees, and either a matching signed precompiled recorder app or `--build-helper`. No build command downloads dependencies or model weights. `--outlook-packager`, when supplied, must match the script in the target commit; the script actually executed is always the archived one. It and its templates/contracts are from the same archive as the Hub. Frontend `VITE_*`, trial-port and Node injection environment variables are removed before building.

```sh
node launcher/macos/package.mjs \
  --repo "$RELEASE_CHECKOUT" --commit "$RELEASE_COMMIT" \
  --output "$NEW_OUTPUT_DIRECTORY" \
  --node "$NODE_24_18_0" --node-license "$NODE_LICENSE" \
  --node-sha256 "$NODE_SHA256" \
  --dependencies "$FRONTEND_NODE_MODULES" \
  --mail-dependencies "$MAIL_NODE_MODULES" \
  --helper-app "$APPROVED_MATCHING_RECORDER_APP" \
  --arch arm64
```

The output contains `FocusDesk.app`, `FocusDesk-arm64.dmg`, and a build receipt. The DMG includes an Applications shortcut. The app resources contain the source commit, helper identity, dependency lock digests and every resource hash. Existing output paths are rejected. `.env`, user data, credentials, model weights, development tests and private build caches are excluded. Contracts fixtures and the project's task file are not shipped.

`--build-helper` compiles only the archived Swift/plist pair and produces a new native binary for new installations; it does not replace any selected helper. `--sign-identity` and `--notary-profile` support a release signing pipeline. With no Developer ID, the actual output is an ad-hoc, unnotarized build: Gatekeeper may require user confirmation. No quarantine attributes or system security settings are removed. Developer ID/notarization was not tested without an available identity. `--no-dmg` is useful for isolated app tests. `--without-outlook` is a development-only reduced package, not the full release.

## New installation and old library binding

New installations use `~/Library/Application Support/FocusDesk`, with empty `data/tasks.json`, local config, logs and backups. Model inference starts disabled (`FOCUSDESK_MODEL_URL=disabled`) even if another process listens on 18187. A user may explicitly create `config/local-model.json` with a loopback `{ "endpoint": "http://127.0.0.1:PORT", "model": "MODEL" }` configuration. No model or account synchronization starts merely by opening the app.

An existing service is reused only after checking the same-user listener's exact executable/arguments, published release metadata or an app-owned instance receipt, backend entry hash, native generation and served frontend hashes. A matching page title is insufficient. Unrelated listeners are left untouched and no browser/WebView is opened for them.

For the first local upgrade, keep the existing published Hub running. A successful verification saves a private, machine-local `config/macos-install.json`:

```json
{"schemaVersion":1,"mode":"existing-library","dataPath":"/physical/path/to/existing/tasks.json","port":8787,"provenance":{"kind":"published","auditPath":"/local/audit","commit":"COMMIT"}}
```

This file is not part of the app/DMG. On a later cold start the application uses its own backend/frontend/Outlook component with that exact library; a missing or invalid existing library is an error, never a request to replace it with an empty one. A different real FocusDesk library on the same port is also rejected without changing the binding. Existing model configuration is discovered only from a verified deployment and actual matching runner; the implicit 18187/default alias alone is not evidence. Its dedicated private `local-model.json` may retain verified installed executable/weight paths, never copied weights.

The precompiled helper is copied into a stable Application Support generation and indexed at the existing standard `Library/Caches/FocusDesk/ForegroundCapture` location. An existing valid selection/receipt/alias is preserved byte-for-byte. Initialization validates signatures and source/build hashes without launching the recorder or requesting recording permission. An incomplete transaction may repair its own missing alias only with its exact journal/index proof. An incompatible existing choice is preserved and reported for review.

## Headless operation and tests

The same Mach-O entry has these non-window modes:

```sh
"$APP/Contents/MacOS/FocusDesk" --probe
"$APP/Contents/MacOS/FocusDesk" --initialize-only --user-data-dir "$ISOLATED_PROFILE"
"$APP/Contents/MacOS/FocusDesk" --headless --no-open --user-data-dir "$ISOLATED_PROFILE" --port "$ISOLATED_LOOPBACK_PORT"
```

`--probe` performs no startup or permission change. `--initialize-only` creates/verifies the blank profile and helper, with no Hub, model or capture. Headless mode prints a structured READY record; SIGTERM or `STOP` on stdin shuts down only its own backend. `OPEN` requests reuse of the existing instance. No mode edits the published release pointer or login agent. A fresh HOME and isolated port must be used for tests.

```sh
FOCUSDESK_TEST_HELPER="$APPROVED_MATCHING_RECORDER_APP" \
FOCUSDESK_TEST_INSPECTOR="$COMPILED_WORKBENCH_ENTRY" \
  "$NODE_24_18_0" --test launcher/macos/tests/runtime.test.mjs
```

The integration tests use actual Node/backend/adapter verification, temporary homes and loopback ports. They do not start recording, open windows, access real accounts, send model requests or stop a real installed service. macOS arm64 was exercised; x64 packaging parameters exist but were not run on x64 hardware.
