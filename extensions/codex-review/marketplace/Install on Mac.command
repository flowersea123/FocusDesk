#!/bin/sh
set -eu
package_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
bundled_cli="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
if [ -n "${FOCUSDESK_CODEX_BIN:-}" ]; then
  codex_cli=$FOCUSDESK_CODEX_BIN
elif [ -x "$bundled_cli" ]; then
  codex_cli=$bundled_cli
elif command -v codex >/dev/null 2>&1; then
  codex_cli=codex
else
  echo "未找到支持插件的 Codex。请先安装或更新 ChatGPT 桌面版或 Codex CLI。"
  exit 1
fi
"$codex_cli" plugin marketplace add "$package_dir"
"$codex_cli" plugin add focusdesk-review@focusdesk-local
echo "FocusDesk 每日复盘已安装。请在 Codex 新聊天中选择插件，提供导出的复盘包。请保留本文件夹作为本地插件来源。"
