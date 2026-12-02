#!/bin/bash
# Build a local desktop shortcut for an already published FocusDesk workbench.
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
hub_entry="$(cd "$source_dir/../.." && pwd)/.cache/releases/.published/start-hub.py"
destination="${1:?Pass the destination path for FocusDesk.app}"
if [[ ! -f "$hub_entry" || -e "$destination" || -L "$destination" ]]; then
  echo "The published workbench is required and the destination must be new." >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$work/FocusDesk.app"
/usr/bin/osacompile -o "$app" <<'APPLESCRIPT'
on run
    try
        set helper to POSIX path of (path to resource "open_hub.py")
        set workbenchURL to do shell script "/usr/bin/python3 " & quoted form of helper
        open location workbenchURL
    on error reason
        display alert "无法打开 FocusDesk" message reason as warning
    end try
end run
APPLESCRIPT
resources="$app/Contents/Resources"
cp "$source_dir/open_hub.py" "$resources/"
printf '%s\n' "$hub_entry" > "$resources/hub-entry.txt"
# Finder does not inherit the interactive shell's Node path. Record an existing
# runtime only; an absent runtime leaves optional model recovery disabled.
printf '%s\n' "$(command -v node || true)" > "$resources/model-node.txt"
iconset="$work/FocusDesk.iconset"
mkdir "$iconset"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    pixels=$((size * scale))
    suffix=""
    if [[ "$scale" == 2 ]]; then suffix="@2x"; fi
    /usr/bin/sips -z "$pixels" "$pixels" "$source_dir/FocusDesk.png" \
      --out "$iconset/icon_${size}x${size}${suffix}.png" >/dev/null
  done
done
/usr/bin/iconutil -c icns "$iconset" -o "$resources/FocusDesk.icns"
plist="$app/Contents/Info.plist"
# Recent macOS applet templates include an asset catalog that overrides .icns in Finder.
rm -f "$resources/Assets.car" "$resources/applet.icns"
/usr/bin/plutil -remove CFBundleIconName "$plist" 2>/dev/null || true
/usr/bin/plutil -replace CFBundleIconFile -string FocusDesk.icns "$plist"
/usr/bin/plutil -replace CFBundleIdentifier -string app.focusdesk.WorkbenchShortcut "$plist"
/usr/bin/plutil -replace CFBundleName -string FocusDesk "$plist"
/usr/bin/plutil -replace CFBundleDisplayName -string FocusDesk "$plist"
/usr/bin/plutil -replace LSUIElement -bool true "$plist"
/usr/bin/codesign --force --sign - "$app"
/usr/bin/codesign --verify --strict "$app"
mv -n "$app" "$destination"
