# Local model validation

`local_models.py` is an experiment tool. It does not change FocusDesk's runtime,
default model, recording state, or user database. Use synthetic or explicitly
authorized, sanitized inputs in a private directory. Do not commit personal
screenshots, model files, or raw private results.

## Inputs and outputs

From the repository root, Node 24 can generate the twelve independent synthetic
thread windows and their separate answer key:

```sh
node experiments/work-threads/prepare.mjs /private/experiment/threads \
  --heldout experiments/work-threads/heldout-threads.json --heldout-only
```

Use `requests.jsonl` and the input hash in `frozen.json` for each model's batch.
Once both have finished, run the scorer once per saved output:

```sh
node experiments/work-threads/score.mjs /private/experiment/threads \
  /private/experiment/results.jsonl /private/experiment/scores.json
```

Without `--heldout-only`, the preparer also creates the original synthetic
scenarios and JPEG pages (macOS, with librsvg's `rsvg-convert` and system
`sips`). `--threads-only` skips image rendering on other platforms.
`--members-first` re-creates the alternate ordering that was tested separately.
For a full macOS recorder replay against an isolated local endpoint, use
`node experiments/work-threads/replay.mjs --help`. It can take a pixel-only
manifest with image hashes so a separate reviewer can keep the answer key blind.

Each input JSONL line has the existing experiment shape:

```json
{"id":"case-01","role":"thread","body":{"messages":[{"role":"user","content":"Summarize the supplied evidence."}],"max_tokens":160,"temperature":0,"seed":0,"stream":false}}
```

`body` is a non-streaming OpenAI chat-completions request. Image parts may use
base64 `data:` URLs; the direct Recall backend also reads existing local image
paths. Network image URLs are rejected. Prefer data URLs for a corpus that moves
between machines. An existing HTTP server must support the same request fields.

Both backends keep message content, order, sampling parameters, and optional
`response_format` intact; the HTTP backend selects the supplied local model ID
and requests non-streaming output. The Recall backend supports `json_schema` and
`json_object` with MLX-VLM's llguidance processor. Without `response_format`, it
does not constrain JSON generation. It uses the model's own chat template and
defaults `enable_thinking` to false unless the request specifies it.
Unsupported direct Recall request fields are rejected rather than silently
discarded. Input/output JSONL uses UTF-8 explicitly.

Each output line includes `id`, `model`, `content`, `finish_reason`, `latency_ms`,
`ok`, and an error on failure. It also records the returned model identity,
token usage and optional memory observations. `ok` means the call returned; it
does **not** mean the answer passed scoring. Count `finish_reason: "length"`,
timeouts, malformed JSON and rejected product evidence according to the frozen
rubric. Preserve these outputs rather than retrying failures selectively.

## Existing loopback endpoint

This mode uses Python's standard library; it does not install or start a model.
Use a dedicated test endpoint, not the user's active product service.

```sh
python3 experiments/work-threads/local_models.py batch \
  --backend http --endpoint http://127.0.0.1:PORT \
  --model-id LOCAL_MODEL_ID \
  --input /private/experiment/requests.jsonl \
  --expected-sha256 FROZEN_INPUT_SHA256 \
  --output /private/experiment/results.jsonl \
  --metadata-out /private/experiment/runtime.json
```

Replace the example paths and placeholders with your own. Endpoint roots and
roots ending in `/v1` are accepted. Shell proxies are bypassed. Only HTTP
loopback hosts are accepted; there are no cloud requests or weight downloads.
The chosen server itself must also be configured for offline local inference.
`--timeout` controls HTTP request timeout (180 seconds by default).

An optional `--pid SERVER_PID` samples that process's RSS every 250 ms on macOS
or Linux. This is an observed process RSS peak, **not** full GPU memory or total
physical footprint. A short peak can fall between samples. Unsupported or
unavailable observations are `null`; Windows RSS sampling is not implemented.
Compare like-for-like measurements and record other concurrently running work.

## Read the user's existing Recall container

This mode requires Apple silicon and an existing, legitimately obtained model
directory containing `model.mlxst`, config and tokenizer resources. Read the
license accompanying that installed version. This repository contains neither
Recall weights nor an application executable and offers no model download or
application enrollment procedure. It never connects to Recall's private IPC or
opens its history database.

The tested runtime is Python 3.11, MLX 0.32.3, MLX-VLM 0.7.8,
Transformers 5.25.1, llguidance 1.9.1 and NumPy 2.4.6 on macOS 26.2 arm64.
Create an isolated environment using your existing Python installation:

```sh
python3.11 -m venv /private/experiment/venv
/private/experiment/venv/bin/python -m pip install \
  mlx==0.32.3 mlx-vlm==0.7.8 transformers==5.25.1 \
  llguidance==1.9.1 numpy==2.4.6

/private/experiment/venv/bin/python experiments/work-threads/local_models.py batch \
  --backend recall --model-dir /path/to/existing/recall-core-v1.1 \
  --model-id recall-core-v1.1 \
  --input /private/experiment/requests.jsonl \
  --expected-sha256 FROZEN_INPUT_SHA256 \
  --output /private/experiment/recall.jsonl \
  --metadata-out /private/experiment/recall-runtime.json
```

Dependency installation needs network access unless wheels are already cached;
the subsequent model execution sets Hugging Face/Transformers offline mode.
No weight download is performed. `--expected-sha256` rejects a changed corpus
before loading a model or sending a request. Outputs are created exclusively;
use a new filename for another run, or explicitly pass `--overwrite`.

The reader validates the public `MLXST\0\1\0` container layout, tensor bounds,
page alignment, and the installed F16/U32 dtype layout. It loads each tensor
directly into MLX and checks SHA256 equality between its source bytes and the
loaded array's bytes. The optional metadata file records every tensor hash,
the original container/resource hashes, model config, runtime versions and load time. A temporary
directory contains only metadata/weight symlinks; no weight is repacked,
decrypted, rewritten or copied. Other container versions/dtypes fail explicitly.
The input format follows the public [MLXST layout implementation](https://github.com/lovelacemadeline/gemma4-turboquant-mlx/blob/main/mlx_lm/mmap/convert_mlxst.py);
inference and schema sampling use [MLX-VLM](https://github.com/Neywa-Labs/mlx-vlm).

For an isolated product replay, keep a temporary serial endpoint in the
foreground. Port 0 chooses an available random loopback port:

```sh
/private/experiment/venv/bin/python experiments/work-threads/local_models.py serve \
  --backend recall --model-dir /path/to/existing/recall-core-v1.1 \
  --model-id recall-core-v1.1 --port 0 \
  --state-file /private/experiment/recall-server.json
```

The state file/stdout reports the actual endpoint and the process PID. It serves
`/health`, `/v1/models` and non-streaming `/v1/chat/completions`, one request at a
time. Point only the isolated replay at it. Stop the foreground process with
Ctrl-C, or send SIGTERM to that recorded PID. Its state becomes inactive and
temporary symlinks are removed. Preserve the user's original models and any
pre-existing services. The tool does not stop other processes.

## Reproducibility boundary

Freeze IDs, input SHA256, gold labels and scoring rules before looking at output.
Run the same request bodies in the same order, sequentially per model; avoid
overlapping model generation. Record model/container hashes, quantization,
context limit and server flags as well as runtime versions. A model ID is only
an alias unless corroborated by those records. Compare direct model responses
separately from content actually accepted by the product's OCR/evidence guards.

Report medians and a specified P95 rule, failures/truncations and sample counts.
If calculating completion tokens divided by request wall time, label it as
including prefill/schema/decode; it is not pure decoding throughput. Report cold
load separately. The MLX allocator peak is separate from process RSS and must not
be added to it or compared as the same measure. Platform execution to date is
macOS only; the standard-library HTTP path is intended to be portable but has
not been executed on Linux or Windows.
