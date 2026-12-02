"""Optional live comparison through an authenticated Codex CLI, using a generated synthetic day only."""

import argparse
import json
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

from scale import long_day
from trial import PROMPT, ROOT


def run(codex, arm, out, case="long"):
    out = out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    day = long_day() if case == "long" else {
        "id":"D-empty", "date":"2026-11-30", "timezone":"Asia/Shanghai", "records":[],
        "coverage":{"partial":True, "aiUnavailable":True},
    }
    claim = {"type":"object","properties":{"text":{"type":"string"},"ids":{"type":"array","items":{"type":"string"}}},
             "required":["text","ids"],"additionalProperties":False}
    schema = {"type":"object","properties":{"facts":{"type":"array","items":claim},"advice":claim,"limits":claim},
              "required":["facts","advice","limits"],"additionalProperties":False}
    with tempfile.TemporaryDirectory(prefix="focusdesk-member-") as tmp:
        files = Path(tmp)
        cwd = files / "empty"
        cwd.mkdir()
        bundle, shape, final = files/"synthetic.json", files/"schema.json", files/"final.json"
        bundle.write_text(json.dumps({"version":1,"days":[day]}, ensure_ascii=False))
        shape.write_text(json.dumps(schema))
        receipts = files / "receipts.jsonl"
        args = [codex, "exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "-C", str(cwd),
                "--json", "--output-schema", str(shape), "-o", str(final)]
        prompt = PROMPT.replace("四天是四个独立的合成工作日", "本批只有一个合成工作日")
        prompt += "\n此次只返回这一天的 facts、advice、limits，不要用日期键包裹。"
        if arm in ("index", "preview"):
            name = "focusdesk_synthetic_day"
            params = ["-B", str(ROOT/"server.py"), "--bundle", str(bundle), "--day", day["id"],
                      "--synthetic-receipts", str(receipts)]
            args += ["-c",f"mcp_servers.{name}.command="+json.dumps(sys.executable),
                     "-c",f"mcp_servers.{name}.args="+json.dumps(params)]
            prompt += f"\n只使用 {name} 的 get_day_index 和 get_evidence 读取材料；自行选择编号。除发现和调用这两项工具外禁止其他工具或数据来源。"
            if arm == "preview":
                prompt += "\n第一步调用 get_day_index(inline_text=true)，索引同时提供一批完整原文。对于尚未读取的材料可继续查询。"
            else:
                prompt += "\n索引使用纯目录模式（inline_text=false），原文通过 get_evidence 读取。"
        else:
            prompt += "\n全部材料如下。禁止调用任何工具。\n" + json.dumps(day, ensure_ascii=False,separators=(",",":"))
        child = subprocess.Popen(args+["-"], stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                                 cwd=cwd, start_new_session=True, text=True)
        try:
            stdout, _ = child.communicate(prompt, timeout=240)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.communicate(timeout=6)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.communicate()
            raise RuntimeError("Member trial timed out")
        calls, unexpected, usage, item_types, service_errors = [], [], {}, set(), []
        for line in stdout.splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            item = e.get("item") or {}
            if e.get("type") == "turn.completed":
                usage = e.get("usage",{})
            if e.get("type") != "item.completed":
                continue
            item_types.add(item.get("type", "unknown"))
            if item.get("type") == "mcp_tool_call":
                calls.append({k:item.get(k) for k in ("server","tool","arguments","status")})
                if item.get("server") == "focusdesk_synthetic_day" and item.get("error"):
                    service_errors.append(str(item["error"])[:500])
            elif item.get("type") not in ("agent_message","reasoning","plan","todo_list"):
                unexpected.append(item["type"])
        if child.returncode or not final.exists():
            raise RuntimeError(f"Codex failed or returned no structured response (exit {child.returncode}; event types {sorted(item_types)})")
        native = [json.loads(line) for line in receipts.read_text().splitlines()] if receipts.exists() else []
        external = [c for c in calls if c["server"] != "focusdesk_synthetic_day"]
        if unexpected or external or (arm=="full" and (calls or native)):
            raise RuntimeError(f"Unexpected tool used; do not score this run (types {unexpected}, outside servers {len(external)})")
        used = {c["tool"] for c in native}
        needed = {"get_day_index", "get_evidence"} if day["records"] else {"get_day_index"}
        preview_read = any(c["tool"]=="get_day_index" and (c.get("returned") or c.get("coverage_ids")) for c in native)
        if (arm=="index" and not needed <= used) or (arm=="preview" and not preview_read):
            detail = {"events":sorted(item_types), "calls":[(c["tool"],c["status"]) for c in calls],
                      "errors":service_errors, "receipts":len(native)}
            raise RuntimeError("No verified server-side lookup; do not score this run. " + str(detail))
        report = json.loads(final.read_text())
        if arm == "full":
            seen = {r["id"] for r in day["records"]} | {"/coverage/" + key for key in day.get("coverage", {})}
        else:
            seen = {key for call in native for key in
                    call.get("returned",[]) + call.get("coverage_ids",[]) + call.get("scope_ids",[])}
        if arm == "full" or "get_day_index" in used:
            seen.add(day["id"])  # The header can legitimately support statements about an empty day.
        cited = {key for claim in report["facts"]+[report["advice"],report["limits"]] for key in claim["ids"]}
        result={"arm":arm,"case":case,"usage":usage,"calls":native,"cli_item_types":sorted(item_types),
                "unread_citations":sorted(cited-seen),"report":report}
        path = out / ((arm if case == "long" else case + "-" + arm) + ".json")
        path.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n")
        print(json.dumps({"arm":arm,"calls":len(native),"usage":usage,"result":str(path)}))


if __name__=="__main__":
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--codex",required=True)
    cli.add_argument("--arm",choices=["index","full","preview"],required=True)
    cli.add_argument("--out",type=Path,required=True)
    cli.add_argument("--case",choices=["long","missing-coverage"],default="long")
    cmd=cli.parse_args()
    run(cmd.codex,cmd.arm,cmd.out,cmd.case)
