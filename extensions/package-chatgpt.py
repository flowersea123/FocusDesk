"""Build the offline, unpacked extension download from the reviewed source files."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
source = root / "extensions/chatgpt-activity"
manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
files = dict.fromkeys([
    "manifest.json",
    *(name for content in manifest["content_scripts"] for name in content["js"]),
    manifest["background"]["service_worker"],
    "arxiv-tabs.js",
    manifest["options_ui"]["page"],
    "options.js",
])
with ZipFile(root / "frontend/public/focusdesk-chatgpt.zip", "w") as output:
    for name in files:
        info = ZipInfo(name)
        info.compress_type = ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        info.create_system = 3
        output.writestr(info, (source / name).read_bytes())
