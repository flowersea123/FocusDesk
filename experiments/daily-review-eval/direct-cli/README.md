# Direct CLI diagnostic candidate — not a product endpoint

This directory retains an experimental isolation runner and synthetic probes. The HTTP service does not register `/api/v1/focus-review/codex` or import this runner. The selected-record review product uses a dedicated Codex conversation and explicit result handoff; shared normalization and citation validation live in `backend/src/codex-review.ts`.

The candidate must reject unless every isolation control passes. It derives a restricted tool catalog from the selected CLI metadata, uses temporary sessions, and tests unsupported command, patch, image, and resource calls against synthetic sentinels. A missing tools declaration alone is insufficient proof that the CLI cannot execute tools. No generated report through this candidate is presented as a supported product result.

## Offline synthetic checks

From the repository root:

```sh
node --test backend/tests/codex-review.test.mjs
node --test experiments/daily-review-eval/direct-cli/runner.test.mjs
```

The process-cleanup test uses a temporary descendant and synthetic sentinel. Platform-specific process termination must be validated on the target operating system. Tests do not load personal FocusDesk data or use account credentials.

## Optional diagnostic probes

`probe.mjs` accepts `--codex /absolute/path/to/codex`. Its `--network-only` mode sends a fixed test prompt through the selected, already signed-in CLI and uses that account's quota. The full probe attempts the synthetic isolation audit and must reject with `UNSAFE_CODEX_TOOLS` while any required control remains unverified. These network probes are optional and are not run as part of the public package's offline checks.

Machine-specific login status, network diagnostics, personal configuration, and local probe archives are not included in the public repository. The runner does not proxy credentials or select a private membership endpoint.
