import io
import json
import tempfile
import unittest
from pathlib import Path

from packet import MAX_INDEX_PAGE, MAX_INLINE_BYTES, MAX_INLINE_ROWS, get_evidence, index, load_day
from scale import long_day, measure
from server import serve


def row(key, stamp, kind="note", ref=None):
    record = {"id": key, "at": stamp, "source": "Desk", "kind": kind, "text": "  α\n草稿 " + key}
    if ref is not None:
        record["ref"] = ref
    return record


class PacketTest(unittest.TestCase):
    def setUp(self):
        self.day = {"date": "2026-11-30", "timezone": "Asia/Shanghai", "id": "d1", "records": [
            row("C", "2026-11-30T02:00:00Z", ref="doc"), row("A", "08:00", ref="doc"),
            row("B", "09:00", kind="gap"),
        ]}

    def test_experiment_evidence_keeps_date_precision_and_cannot_cross_days(self):
        feedback = row("feedback", self.day["date"], kind="experiment-outcome")
        for zone in ("America/Los_Angeles", "Asia/Shanghai"):
            day = dict(self.day, timezone=zone, records=[row("work", "09:00"), feedback])
            self.assertEqual(index(day)["timeline"][0]["at"], self.day["date"])
            self.assertEqual(get_evidence(day, ["feedback"])["records"], [feedback])
            for invalid in (dict(feedback, at="2026-11-29"), dict(feedback, kind="observation")):
                with self.assertRaises(ValueError):
                    index(dict(day, records=[invalid]))

    def test_exact_lookup_and_index(self):
        info = index(self.day)
        self.assertEqual(info["by_ref"], {"doc": ["A", "C"]})
        self.assertEqual(info["gap_ids"], ["B"])
        self.assertEqual(info["record_count"], 3)
        self.assertNotIn("草稿", json.dumps(info, ensure_ascii=False))
        result = get_evidence(self.day, ["C", "B"], 1)
        self.assertEqual(result["requested_ids"], ["C", "B"])
        self.assertEqual(result["records"], [self.day["records"][i] for i in (1, 2, 0)])

    def test_bad_arguments_and_bad_bundle(self):
        for ids, n in [([], 0), ("A", 0), (["Z"], 0), (["A", "A"], 0), (["B"], True), (["B"], 3)]:
            with self.subTest(ids=ids, n=n), self.assertRaises(ValueError):
                get_evidence(self.day, ids, n)
        for d in [dict(self.day, date="2026-11-31"), dict(self.day, timezone="no/such/zone"),
                  dict(self.day, records=[row("A", "2026-11-30T17:30:00Z")]),
                  dict(self.day, records=[row("A", "10:00"), row("A", "10:20")])]:
            with self.subTest(day=d), self.assertRaises(ValueError):
                index(d)
        self.assertEqual(index(dict(self.day, records=[]))["timeline"], [])

    def test_repeated_workers_do_not_displace_excerpt_navigation(self):
        runs = [row(f"run-{i}", "08:01", "ai-run") for i in range(120)]
        late = row("correction", "10:05", "ai-turn")
        day = dict(self.day, records=[*runs, late])
        page = index(day, view="compact", inline_text=True)
        self.assertEqual(page["ai_evidence"], {"ids": ["correction"], "total": 1})
        self.assertEqual(page["inline"]["included_ids"], [])
        self.assertEqual(len(page["inline"]["deferred_ids"]), MAX_INDEX_PAGE)
        self.assertEqual(get_evidence(day, ["correction"])["records"], [late])

    def test_compact_keeps_changes_gaps_and_nonempty_heartbeats(self):
        empty = lambda key, at, ref: dict(row(key, at, "heartbeat", ref), text="")
        day = dict(self.day, records=[
            empty("A", "08:00", "editor"), row("B", "08:01", "correction"),
            empty("C", "08:02", "editor"), empty("D", "08:03", "reader"),
            row("E", "08:04", "gap"), row("F", "08:05", "heartbeat", "editor")])
        compact = index(day, "compact")
        self.assertEqual(compact["record_count"], 6)
        self.assertEqual(compact["entry_count"], 5)
        self.assertEqual(compact["gap_ids"], ["E"])
        editor = compact["timeline"][0]
        self.assertEqual((editor["first_id"], editor["last_id"], editor["count"]), ("A", "C", 2))
        self.assertEqual([e.get("id") for e in compact["timeline"]], [None, "B", None, "E", "F"])
        self.assertEqual(index(day, "page", 1, 2)["next_offset"], 3)
        for offset, limit in [(True, 5), (-1, 2), (0, 0), (1, MAX_INDEX_PAGE+1)]:
            with self.subTest(offset=offset, limit=limit), self.assertRaises(ValueError):
                index(day, "page", offset, limit)

    def test_compact_can_page_when_substantive_events_exceed_budget(self):
        day = dict(self.day, records=[row(str(i), "09:00", "correction") for i in range(MAX_INDEX_PAGE + 1)])
        first = index(day)
        self.assertEqual((first["view"], first["has_more"], first["next_offset"]), ("compact", True, MAX_INDEX_PAGE))
        last = index(day, first["view"], first["next_offset"])
        self.assertFalse(last["has_more"])
        self.assertIsNone(last["next_offset"])
        self.assertEqual(last["timeline"][0]["id"], str(MAX_INDEX_PAGE))

    def test_full_synthetic_day_survives_navigation_and_exact_lookup(self):
        day = long_day()
        stats = measure(day)
        self.assertEqual((stats["records"], stats["recovered_exact"], stats["substantive_indexed"]), (737, 737, 17))
        self.assertEqual(index(day), index(day, "compact"))
        self.assertLess(stats["compact_index_utf8_bytes"], stats["all_metadata_rows_utf8_bytes"])

    def test_inline_preview_preserves_text_exposes_limits_and_round_trips_skipped_rows(self):
        large = dict(row("long", "07:00"), text="甲" * MAX_INLINE_BYTES)
        notes = [row(f"n{i}", "09:00") for i in range(MAX_INLINE_ROWS + 1)]
        day = dict(self.day, records=[large, dict(row("quiet", "08:00", "heartbeat"), text=""), *notes])
        info = index(day, "compact", inline_text=True)
        preview = info["inline"]
        self.assertEqual(preview["included_ids"], [r["id"] for r in notes[:-1]])
        self.assertEqual(preview["deferred_ids"], ["long", notes[-1]["id"]])
        self.assertEqual([r["text"] for r in info["timeline"] if "text" in r], [r["text"] for r in notes[:-1]])
        self.assertEqual(get_evidence(day, preview["deferred_ids"])["records"], [large, notes[-1]])
        with self.assertRaises(ValueError):
            index(day, inline_text=1)

    def test_server_can_only_read_the_selected_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, "fixture.json")
            second = dict(self.day, id="d2", date="2026-12-01", records=[row("secret", "10:00")])
            path.write_text(json.dumps({"version": 1, "days": [self.day, second], "answer_key": "hidden-oracle"}))
            chosen = load_day(path, self.day["date"])
            with self.assertRaises(ValueError):
                load_day(path, "unavailable")
        def rpc(n, method, params):
            return json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params})

        requests = ["bad json", rpc(1, "tools/list", {}), rpc(2, "initialize", {"protocolVersion": "2025-06-18"}),
                    '{"jsonrpc":"2.0","method":"notifications/initialized"}', rpc(3, "tools/list", {}),
                    rpc(4, "tools/call", {"name": "get_evidence", "arguments": {"ids": ["secret"]}}),
                    rpc(5, "tools/call", {"name": "get_day_index", "arguments": {"day": "d2"}}),
                    rpc(6, "tools/call", {"name": "get_evidence", "arguments": {"ids": ["A"]}}),
                    rpc(7, "resources/read", {})]
        out = io.StringIO()
        serve(chosen, io.StringIO("\n".join(requests)), out)
        responses = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual([r["id"] for r in responses], [None, 1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(responses[0]["error"]["code"], -32700)
        self.assertIn("error", responses[1])
        self.assertEqual(len(responses[3]["result"]["tools"]), 2)
        self.assertTrue(all(tool["annotations"]["readOnlyHint"] and not tool["annotations"]["openWorldHint"]
                            for tool in responses[3]["result"]["tools"]))
        self.assertTrue(responses[4]["result"]["isError"])
        self.assertIn("error", responses[5])
        self.assertEqual(json.loads(responses[6]["result"]["content"][0]["text"])["records"], [self.day["records"][1]])
        self.assertIn("error", responses[7])
        self.assertNotIn("secret", out.getvalue())
        self.assertNotIn("hidden-oracle", out.getvalue())

    def test_hub_scope_survives_mcp_but_counts_from_multiple_days_are_not_shared(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "approved.json"
            scope = {"available":9, "selected":len(self.day["records"])}
            pack = {"version":1, "days":[self.day], "scope":scope}
            path.write_text(json.dumps(pack))
            self.assertEqual(index(load_day(path, "d1"))["scope"], scope)
            path.write_text(json.dumps({**pack, "scope":{"available":9, "selected":1}}))
            with self.assertRaisesRegex(ValueError, "counts"):
                load_day(path, "d1")
            path.write_text(json.dumps({**pack, "days":[self.day, dict(self.day, id="d2")]}))
            self.assertNotIn("scope", index(load_day(path, "d1")))


if __name__ == "__main__":
    unittest.main()
