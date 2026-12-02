"""Print bounded evidence from the single review packet the user provided."""

import argparse
import json
import stat
import sys
from pathlib import Path

# Isolated Python (-I) removes the script directory, so load only the packaged reader.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from packet import get_evidence, index


def selected_day(path):
    if not path.is_absolute() or path.is_symlink() or not stat.S_ISREG(path.stat().st_mode):
        raise ValueError("Provide the full path to one exported review packet.")
    with path.open("rb") as src:
        data = json.load(src)
    if (not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1
            or not isinstance(data.get("days"), list) or len(data["days"]) != 1):
        raise ValueError("Expected one exported FocusDesk-Codex packet.")
    scope, day = data.get("scope"), data["days"][0]
    if (not isinstance(scope, dict) or not isinstance(day, dict) or not isinstance(day.get("records"), list)
            or type(scope.get("selected")) is not int or type(scope.get("available")) is not int
            or not 0 <= scope["selected"] == len(day["records"]) <= scope["available"]):
        raise ValueError("Missing or inconsistent export selection. Export a new packet in FocusDesk.")
    return day, {k: scope[k] for k in ("available", "selected")}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("packet", type=Path)
    sub = cli.add_subparsers(dest="action", required=True)
    discover = sub.add_parser("index")
    discover.add_argument("--offset", type=int, default=0)
    evidence = sub.add_parser("evidence")
    evidence.add_argument("ids", nargs="+")
    evidence.add_argument("--neighbors", type=int, default=0)
    args = cli.parse_args()
    try:
        day, selected = selected_day(args.packet)
        if args.action == "index":
            result = index(day, view="compact", offset=args.offset, inline_text=True)
            result["scope"] = selected
        else:
            result = get_evidence(day, args.ids, args.neighbors)
        sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False) + "\n").encode("utf-8"))
    except (OSError, ValueError, TypeError, KeyError, UnicodeError) as error:
        # Raw paths, file content and untrusted values should never appear in an error reply.
        if isinstance(error, ValueError) and type(error) is ValueError:
            print(str(error), file=sys.stderr)
        else:
            print("Could not read that FocusDesk-Codex packet.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
