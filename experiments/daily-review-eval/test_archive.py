import concurrent.futures
import hashlib
import json
import os
import stat
import tempfile
import unittest
from pathlib import Path

from archive import archive
from packet import get_evidence, index, load_day


def sample():
    start = "2026-11-30T01:32:03+08:00"
    end = "2026-11-30T01:34:09+08:00"
    duration = {"from": start, "to": end, "seconds": 126}
    return {
        "date": "2026-11-30", "timezone": "Asia/Shanghai", "partial": True,
        "sessions": [{**duration, "taskId": "hidden-task-id", "title": "Private customer"}],
        "appSessions": [{**duration, "from": "2026-11-29T23:59:00+08:00", "appName": "Medical App"}],
        "observations": [
            {"id": "private-row", "at": start, "source": "automatic", "taskId": "hidden-task-id",
             "summary": "OCR confidential", "detailSource": "window-title", "pageTitle": "Sensitive title"},
            {"id": "private-note", "at": end, "summary": "private confirmation"},
        ],
        "captureGaps": [{**duration, "reason": "secure-input"}],
        "aiSessions": [{**duration, "appName": "Codex", "userExcerpt": "never share",
                        "assistantExcerpt": "do not send me", "conversationTitle": "Sensitive topic",
                        "conversationId": "private-thread", "state": "finished"}],
        "storylines": {"goals": [{"title": "Private goal"}], "unknownCount": 3},
        "futureField": {"unknown": "All unknown fields retained only in snapshot"},
    }


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.source, self.dest = root / "export.json", root / "archive"
        self.data = json.dumps(sample(), ensure_ascii=False, indent=4).encode() + b"\r\n"
        self.source.write_bytes(self.data)
        self.sha = hashlib.sha256(self.data).hexdigest()

    def test_exact_raw_and_safe_packet(self):
        raw, packet = archive(self.source, self.dest)
        self.assertEqual(raw.name, self.sha + ".json")
        self.assertEqual(raw.read_bytes(), self.data)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(raw.stat().st_mode), 0o600)
        day = load_day(packet, "sha256:" + self.sha)
        self.assertEqual(index(day)["gap_ids"], ["/captureGaps/0"])
        self.assertEqual(len(day["records"]), 6)
        self.assertEqual(day["records"][0]["at"], "2026-11-30T00:00:00+08:00")
        findings = get_evidence(day, ["/observations/0", "/sessions/0"])["records"]
        self.assertEqual(findings[0]["ref"], findings[1]["ref"])
        self.assertEqual(findings[0]["kind"], "weak-text")
        self.assertEqual(get_evidence(day, ["/observations/1"])["records"][0]["kind"], "confirmed-note")
        text = packet.read_text()
        for withheld in ("hidden-task-id", "Medical App", "never share", "Sensitive topic", "OCR confidential",
                         "Private customer", "Private goal", "private confirmation", "All unknown fields", "private-thread"):
            self.assertNotIn(withheld, text)
        self.assertEqual(archive(self.source, self.dest), (raw, packet))

    def test_reviewed_notes_are_snapshot_bound(self):
        raw, restricted = archive(self.source, self.dest)
        notes = {"snapshot_sha256": self.sha, "notes": {"/observations/0": "Reviewed take-away"}}
        same_raw, annotated = archive(self.source, self.dest, notes)
        self.assertEqual(raw, same_raw)
        self.assertNotEqual(restricted, annotated)
        self.assertNotIn("Reviewed take-away", restricted.read_text())
        self.assertIn("Reviewed take-away", annotated.read_text())
        self.assertNotIn("OCR confidential", annotated.read_text())
        with self.assertRaisesRegex(ValueError, "missing"):
            archive(self.source, self.dest, {"snapshot_sha256": self.sha, "notes": {"/unknown": "x"}})
        self.source.write_bytes(self.data + b" ")
        with self.assertRaisesRegex(ValueError, "exact snapshot"):
            archive(self.source, self.dest, notes)

    def test_selected_text_is_exact_and_scope_is_bound(self):
        original = sample()
        exact = "  原句\n第二行　"
        original["aiSessions"][0]["assistantExcerpt"] = exact
        self.source.write_text(json.dumps(original, ensure_ascii=False), encoding="utf-8")
        sha = hashlib.sha256(self.source.read_bytes()).hexdigest()
        consent = {"snapshot_sha256": sha, "include_fields": {"/aiSessions/0": ["assistantExcerpt"]}}
        raw, shared = archive(self.source, self.dest, consent)
        day = load_day(shared, "sha256:" + sha)
        text = get_evidence(day, ["/aiSessions/0"])["records"][0]["text"]
        self.assertEqual(text.split("\n[assistantExcerpt]\n", 1)[1], exact)
        self.assertNotIn("never share", shared.read_text())
        self.assertIn("never share", raw.read_text())
        for pointer, fields in [("/aiSessions/0", ["conversationId"]), ("/aiSessions/9", ["userExcerpt"]),
                                ("/observations/1", ["readingSection"])]:
            with self.assertRaises(ValueError):
                archive(self.source, self.dest, {"snapshot_sha256":sha, "include_fields":{pointer:fields}})

    def test_concurrent_writes_and_tamper_detection(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            paths = list(pool.map(lambda _: archive(self.source, self.dest), range(10)))
        self.assertEqual(len(set(paths)), 1)
        raw, _ = paths[0]
        self.assertEqual(raw.read_bytes(), self.data)
        self.assertFalse(list(self.dest.rglob(".publishing-*")))
        raw.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "content address"):
            archive(self.source, self.dest)
        self.assertEqual(raw.read_bytes(), b"different")

    def test_broken_projection_preserves_snapshot(self):
        bad = sample()
        bad["observations"][0]["at"] = "2026-12-01T12:00:00+08:00"
        data = json.dumps(bad).encode()
        self.source.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "timestamp"):
            archive(self.source, self.dest)
        self.assertEqual((self.dest / "raw" / (hashlib.sha256(data).hexdigest() + ".json")).read_bytes(), data)
        self.assertFalse((self.dest / "packets").exists())

    def test_empty_partial_day_retains_coverage_from_the_export(self):
        empty = {"date": "2026-11-30", "timezone": "Asia/Shanghai", "observations": [], "sessions": [],
                 "partial": True, "aiUnavailable": True}
        self.source.write_text(json.dumps(empty), encoding="utf-8")
        _, packet = archive(self.source, self.dest)
        summary = index(load_day(packet, empty["date"]))
        self.assertEqual(summary["timeline"], [])
        self.assertEqual(summary["coverage"], {"partial":True, "aiUnavailable":True})
        empty["aiUnavailable"] = "sensitive source error"
        self.source.write_text(json.dumps(empty), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "coverage"):
            archive(self.source, self.dest)

    def test_midnight_clipped_ai_span_cannot_reveal_later_answer_or_completion(self):
        for end in ("2026-12-01T00:00:00+08:00", "2026-12-01T01:12:00+08:00"):
            review = sample()
            review["aiSessions"][0].update(to=end, assistantExcerpt="Next day's result")
            self.source.write_text(json.dumps(review), encoding="utf-8")
            sha = hashlib.sha256(self.source.read_bytes()).hexdigest()
            raw, packet = archive(self.source, self.dest)
            self.assertIn("Next day's result", raw.read_text())
            record = get_evidence(load_day(packet, review["date"]), ["/aiSessions/0"])["records"][0]
            self.assertEqual(record["kind"], "ai-boundary")
            self.assertNotIn("finished", record["text"])
            for field in ("assistantExcerpt", "conversationTitle", "userExcerpt"):
                with self.assertRaisesRegex(ValueError, "available text fields"):
                    archive(self.source, self.dest, {"snapshot_sha256":sha, "include_fields":{"/aiSessions/0":[field]}})

    def test_approved_cross_day_excerpts_follow_the_original_record(self):
        review = sample()
        start = "2026-11-30T23:58:00+08:00"
        midnight = "2026-12-01T00:00:00+08:00"
        finish = "2026-12-01T00:17:00+08:00"
        row = review["aiSessions"][0]
        row.update({"from": start, "to": midnight, "sourceFrom": start, "sourceTo": finish})
        review.update(observations=[], appSessions=[], sessions=[], captureGaps=[])

        def approved(field):
            self.source.write_text(json.dumps(review), encoding="utf-8")
            sha = hashlib.sha256(self.source.read_bytes()).hexdigest()
            _, packet = archive(self.source, self.dest, {
                "snapshot_sha256": sha, "include_fields": {"/aiSessions/0": [field]}})
            return get_evidence(load_day(packet, review["date"]), ["/aiSessions/0"])["records"][0]

        first = approved("userExcerpt")
        self.assertEqual(first["at"], start)
        self.assertIn(row["userExcerpt"], first["text"])
        self.assertNotIn(row["assistantExcerpt"], first["text"])
        with self.assertRaisesRegex(ValueError, "available text fields"):
            approved("assistantExcerpt")
        review["date"] = "2026-12-01"
        for reply_at in (midnight, finish):
            row.update({"from": midnight, "to": reply_at, "sourceTo": reply_at})
            last = approved("assistantExcerpt")
            self.assertEqual(last["at"], reply_at)
            self.assertIn(row["assistantExcerpt"], last["text"])
            self.assertNotIn(row["userExcerpt"], last["text"])
            for field in ("userExcerpt", "conversationTitle"):
                with self.assertRaisesRegex(ValueError, "available text fields"):
                    approved(field)

    def test_codex_worker_retains_raw_parent_text_but_cannot_date_it(self):
        review = sample()
        row = review["aiSessions"][0]
        row.update(runId="codex-" + "a"*24, conversationTurnId="codex-" + "b"*24)
        self.source.write_text(json.dumps(review), encoding="utf-8")
        raw, packet = archive(self.source, self.dest)
        sha = hashlib.sha256(raw.read_bytes()).hexdigest()
        self.assertIn(row["assistantExcerpt"], raw.read_text())
        result = get_evidence(load_day(packet, review["date"]), ["/aiSessions/0"])["records"][0]
        self.assertEqual(result["kind"], "ai-run")
        self.assertEqual(result["at"], row["from"])
        for field in ("userExcerpt", "assistantExcerpt", "conversationTitle"):
            with self.assertRaisesRegex(ValueError, "available text fields"):
                archive(self.source, self.dest, {"snapshot_sha256":sha, "include_fields":{"/aiSessions/0":[field]}})


if __name__ == "__main__":
    unittest.main()
