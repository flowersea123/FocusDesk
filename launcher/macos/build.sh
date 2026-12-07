#!/bin/bash
# Release-time tools only. The generated app uses its bundled Node and Mach-O launcher.
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
exec node "$source_dir/package.mjs" "$@"
