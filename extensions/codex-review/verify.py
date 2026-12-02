"""Exercise the downloaded ZIP with an isolated Codex profile and synthetic data only.

Usage: python3 extensions/codex-review/verify.py --codex /absolute/path/to/codex
No account, model request, daily profile, or actual FocusDesk records are used.
"""

import argparse
import json
import os
from pathlib import Path
import queue
import stat
import subprocess
import sys
import tempfile
import threading
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[2]
PLUGIN = "focusdesk-review@focusdesk-local"


def run(args, env, cwd, success=True):
    result = subprocess.run([str(arg) for arg in args], env=env, cwd=cwd, input="\n",
                            capture_output=True, text=True, encoding="utf-8", timeout=30)
    if success and result.returncode:
        raise AssertionError(f"Command failed: {args}\n{result.stderr}\n{result.stdout}")
    return result


def discovered_skills(codex, env, cwd):
    # Keep stdin open until the asynchronous skills/list response has arrived.
    process = subprocess.Popen([str(codex), "app-server", "--stdio"], env=env, cwd=cwd,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, text=True, encoding="utf-8", bufsize=1)
    lines = queue.Queue()

    def read_lines():
        for line in process.stdout:
            lines.put(json.loads(line))
        lines.put(None)

    threading.Thread(target=read_lines, daemon=True).start()

    def request(ident, method, params):
        process.stdin.write(json.dumps({"id": ident, "method": method, "params": params}) + "\n")
        process.stdin.flush()
        # Notifications may arrive before a response.
        while True:
            message = lines.get(timeout=25)
            if message is None:
                raise AssertionError("Codex closed before returning skills/list")
            if message.get("id") == ident:
                if "error" in message:
                    raise AssertionError(message["error"])
                return message["result"]

    try:
        request(1, "initialize", {"clientInfo": {"name": "focusdesk_plugin_verify", "version": "1"},
                                 "capabilities": {"experimentalApi": True, "explicitGatewayOauth": True}})
        process.stdin.write('{"method":"initialized"}\n')
        process.stdin.flush()
        entries = request(2, "skills/list", {"cwds": [str(cwd)], "forceReload": True})["data"]
        assert all(not entry["errors"] for entry in entries), entries
        return [skill for entry in entries for skill in entry["skills"] if skill.get("pluginId") == PLUGIN]
    finally:
        process.terminate()
        process.wait(timeout=5)
        process.stdin.close()
        process.stdout.close()


def verify(codex):
    archive_path = ROOT / "frontend/public/focusdesk-codex-review.zip"
    with tempfile.TemporaryDirectory(prefix="focusdesk-plugin-verify-") as temp:
        base = Path(temp).resolve()
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("CODEX_", "OPENAI_", "FOCUSDESK_"))}
        env.update(CODEX_HOME=str(base / "isolated-codex"), FOCUSDESK_CODEX_BIN=str(codex))
        Path(env["CODEX_HOME"]).mkdir()
        work = base / "empty-workspace"
        work.mkdir()
        with ZipFile(archive_path) as archive:
            names = archive.namelist()
            assert len(names) == 8 and any(name.endswith("/scripts/packet.py") for name in names), names
            for entry in archive.infolist():
                assert not Path(entry.filename).is_absolute() and ".." not in Path(entry.filename).parts
            archive.extractall(base / "English path and 中文目录")
            # Python's extractor omits permission bits; Finder/unzip preserve them.
            mac = next(entry for entry in archive.infolist() if entry.filename.endswith(".command"))
            assert mac.external_attr >> 16 & stat.S_IXUSR
            (base / "English path and 中文目录" / mac.filename).chmod(0o755)
        market = base / "English path and 中文目录/FocusDesk Codex Review"
        if os.name == "nt":
            # Windows installer deliberately uses the installed CLI on PATH.
            env["PATH"] = str(codex.parent) + os.pathsep + env.get("PATH", "")
            run(["cmd.exe", "/d", "/c", str(market / "Install on Windows.cmd")], env, work)
        else:
            run(["sh", market / "Install on Mac.command"], env, work)
        installed = json.loads(run([codex, "plugin", "list", "--json"], env, work).stdout)["installed"]
        assert len(installed) == 1 and installed[0]["pluginId"] == PLUGIN and installed[0]["enabled"]
        skills = discovered_skills(codex, env, work)
        assert len(skills) == 1 and skills[0]["name"] == "focusdesk-review:day-review" and skills[0]["enabled"], skills
        reader = Path(skills[0]["path"]).parent / "scripts/read_day.py"
        rows = [
            {"id": "/observations/0", "at": "2026-11-30T10:00:00+08:00", "kind": "visible-draft",
             "source": "Synthetic 编辑器", "text": "SYNTHETIC: drafted an outline", "ref": "group-1"},
            {"id": "/observations/2", "at": "2026-11-30T11:00:00+08:00", "kind": "confirmed-note",
             "source": "Synthetic 笔记", "text": "SYNTHETIC: saved the revised outline", "ref": "group-1"},
        ]
        day = {"id": "synthetic-only", "date": "2026-11-30", "timezone": "Asia/Shanghai",
               "coverage": {"partial": True}, "records": rows}
        packet = {"version": 1, "scope": {"available": 3, "selected": 2}, "days": [day]}
        packet_path = base / "English path and 中文目录/获准分享的合成日包.json"
        packet_path.write_text(json.dumps(packet, ensure_ascii=False), encoding="utf-8")
        read = lambda *args: [sys.executable, "-I", "-B", reader, packet_path, *args]
        index = json.loads(run(read("index"), env, work).stdout)
        assert index["scope"] == packet["scope"] and index["record_count"] == 2
        assert index["by_ref"]["group-1"] == [row["id"] for row in rows]
        evidence = json.loads(run(read("evidence", "/observations/2", "--neighbors", "1"), env, work).stdout)
        assert evidence["records"] == rows
        feedback = {"id": "/experiments/2026-11-29/outcome", "at": day["date"],
                    "kind": "experiment-outcome", "source": "本人反馈", "text": "SYNTHETIC: only the last link differed."}
        feedback_packet = {**packet, "scope": {"available": 3, "selected": 1}, "days": [{**day, "records": [feedback]}]}
        packet_path.write_text(json.dumps(feedback_packet), encoding="utf-8")
        assert json.loads(run(read("index"), env, work).stdout)["timeline"][0]["at"] == day["date"]
        assert json.loads(run(read("evidence", feedback["id"]), env, work).stdout)["records"] == [feedback]
        for rejected in [
            {"version": 1, "days": [day], "privateBackup": "PRIVATE_BACKUP_MUST_NOT_APPEAR"},
            {**packet, "days": [day, day]},
            {**packet, "scope": {"available": 3, "selected": 3}},
        ]:
            packet_path.write_text(json.dumps(rejected), encoding="utf-8")
            result = run(read("index"), env, work, success=False)
            assert result.returncode and not result.stdout
            assert "PRIVATE_BACKUP_MUST_NOT_APPEAR" not in result.stderr
        run([codex, "plugin", "remove", PLUGIN], env, work)
        assert not json.loads(run([codex, "plugin", "list", "--json"], env, work).stdout)["installed"]
        assert not discovered_skills(codex, env, work)
        run([codex, "plugin", "marketplace", "remove", "focusdesk-local"], env, work)
        print("PASS: ZIP install; enabled skill discovery; Chinese/English paths; synthetic index/evidence; "
              "backup, multiple-day and inconsistent-count rejection; uninstall and skill disappearance.")
        print("Platform:", sys.platform, "|", run([codex, "--version"], env, work).stdout.strip())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--codex", type=Path, required=True)
    args = parser.parse_args()
    verify(args.codex.resolve(strict=True))
