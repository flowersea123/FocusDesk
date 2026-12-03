"""Experimental read-only MCP server on stdin/stdout for one preselected local day."""

import argparse
import json
import sys

from packet import MAX_IDS, MAX_INDEX_PAGE, MAX_NEIGHBORS, get_evidence, index, load_day


VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
READ_ONLY = {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False}
TOOLS = [
    {"name": "get_day_index", "annotations": READ_ONLY, "description": (
        "Chronological evidence metadata and exact object references on this page. Default: full for small days, compact for long days. "
        "When present, coverage.partial means the focus-timer history does not cover the whole date, not that all sources are incomplete. "
        "coverage.aiUnavailable means the AI journal could not be read. "
        "Cite these flags as /coverage/partial and /coverage/aiUnavailable. An empty list does not establish inactivity. "
        "scope.selected and scope.available count selected versus available exported records. Missing records are unknown. "
        "Compact groups only empty heartbeats with identical source/ref; first and last are sample instants, not continuous work. "
        "For a review of an approved packet set inline_text to include exact text for at most 24 rows and 8192 serialized text bytes on this page. "
        "Use get_evidence for deferred_ids. "
        "Page view lists every original ID. For either view follow next_offset while has_more is true. Read exact text with get_evidence."),
     "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
         "view": {"type": "string", "enum": ["compact", "page"]}, "offset": {"type": "integer", "minimum": 0},
         "inline_text": {"type": "boolean"},
         "limit": {"type": "integer", "minimum": 1, "maximum": MAX_INDEX_PAGE}}}},
    {"name": "get_evidence", "annotations": READ_ONLY, "description": "Read exact evidence text and metadata for selected IDs. Optional neighbors on either side provide context in time order.",
     "inputSchema": {"type": "object", "required": ["ids"], "additionalProperties": False, "properties": {
         "ids": {"type": "array", "items": {"type": "string", "minLength": 1},
                 "minItems": 1, "maxItems": MAX_IDS, "uniqueItems": True},
         "neighbors": {"type": "integer", "minimum": 0, "maximum": MAX_NEIGHBORS}}}},
]


class ProtocolError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _error(request_id, code, message):
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def serve(day, incoming, outgoing, receipt=None):
    initialized = False

    def handle(msg):
        nonlocal initialized
        if (not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str)
                or ("id" in msg and type(msg["id"]) not in (int, str))):
            return _error(None, -32600, "Invalid request")
        if "id" not in msg:
            return None  # Notifications never receive a JSON-RPC response.
        method = msg["method"]
        params = msg.get("params", {})
        try:
            if not isinstance(params, dict):
                raise ProtocolError(-32602, "Expected named parameters")
            if method == "initialize":
                requested = params.get("protocolVersion")
                if initialized or not isinstance(requested, str):
                    raise ProtocolError(-32602, "Invalid initialize request")
                initialized = True
                result = {"protocolVersion": requested if requested in VERSIONS else VERSIONS[0],
                          "capabilities": {"tools": {}},
                          "serverInfo": {"name": "focusdesk-day-evidence", "version": "0.1.0"}}
            elif method == "ping":
                result = {}
            elif method not in ("tools/list", "tools/call"):
                raise ProtocolError(-32601, "Method not found")
            elif not initialized:
                raise ProtocolError(-32002, "Initialize the server first")
            elif method == "tools/list":
                result = {"tools": TOOLS}
            else:
                name, args = params.get("name"), params.get("arguments", {})
                if not isinstance(args, dict):
                    raise ProtocolError(-32602, "Expected named tool arguments")
                try:
                    if name == "get_day_index" and not args.keys() - {"view", "offset", "limit", "inline_text"}:
                        if ("view" in args and args["view"] not in ("compact", "page")) or any(v is None for v in args.values()):
                            raise ValueError("Invalid index arguments")
                        value = index(day, **args)
                    elif name == "get_evidence" and "ids" in args and not args.keys() - {"ids", "neighbors"}:
                        value = get_evidence(day, **args)
                    else:
                        raise ProtocolError(-32602, "Unknown tool or invalid arguments")
                except ValueError as exc:
                    result = {"isError": True, "content": [{"type": "text", "text": str(exc)}]}
                    return {"jsonrpc": "2.0", "id": msg["id"], "result": result}
                if receipt is not None:
                    receipt(name, args, value)
                result = {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False, separators=(",", ":"))}]}
            return {"jsonrpc": "2.0", "id": msg["id"], "result": result}
        except ProtocolError as exc:
            return _error(msg["id"], exc.code, str(exc))

    for line in incoming:
        try:
            msg = json.loads(line)
        except (ValueError, RecursionError):
            reply = _error(None, -32700, "Parse error")
        else:
            reply = handle(msg)
        if reply is not None:
            print(json.dumps(reply, ensure_ascii=False), file=outgoing, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--day", required=True)
    parser.add_argument("--synthetic-receipts", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        day = load_day(args.bundle, args.day)
    except ValueError as exc:
        parser.exit(2, str(exc) + "\n")
    if args.synthetic_receipts:
        # Test-only telemetry: local caller chooses the destination. No evidence text is logged.
        with open(args.synthetic_receipts, "x", encoding="utf-8") as stream:
            def receipt(tool, arguments, value):
                entry = {"tool": tool, "arguments": arguments}
                if tool == "get_evidence":
                    entry["returned"] = [r["id"] for r in value["records"]]
                else:
                    entry["entries"] = len(value["timeline"])
                    if "coverage" in value:
                        entry["coverage_ids"] = ["/coverage/" + key for key in value["coverage"]]
                    if "scope" in value:
                        entry["scope_ids"] = ["/scope/" + key for key in value["scope"]]
                    if "inline" in value:
                        entry["returned"] = value["inline"]["included_ids"]
                print(json.dumps(entry), file=stream, flush=True)
            serve(day, sys.stdin, sys.stdout, receipt)
    else:
        serve(day, sys.stdin, sys.stdout)
