"""Package only the redistributable FocusDesk plugin. Use --check to detect stale assets."""

import argparse
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

folder = Path(__file__).resolve().parent
root = folder.parents[1]
source = folder / "marketplace"
output = root / "frontend/public/focusdesk-codex-review.zip"
skill = "plugins/focusdesk-review/skills/day-review"
files = [
    ".agents/plugins/marketplace.json", "Install on Mac.command", "Install on Windows.cmd", "README.md",
    "plugins/focusdesk-review/.codex-plugin/plugin.json", skill + "/SKILL.md", skill + "/scripts/read_day.py",
]


def build():
    sources = {name: source / name for name in files}
    sources[skill + "/scripts/packet.py"] = root / "experiments/daily-review-eval/packet.py"
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, path in sorted(sources.items()):
            info = ZipInfo("FocusDesk Codex Review/" + name, date_time=(2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            mode = 0o100755 if name.endswith(".command") else 0o100644
            info.external_attr = mode << 16
            archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    return buffer.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    blob = build()
    if args.check:
        if not output.is_file() or output.read_bytes() != blob:
            parser.exit(1, "Regenerate the plugin with python3 extensions/codex-review/build.py\n")
    else:
        output.write_bytes(blob)
