"""Archive one explicitly exported FocusDesk review and project a local packet. No network access."""

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from packet import COVERAGE_FLAGS, index


COLLECTIONS = ("observations", "aiSessions", "appSessions", "captureGaps", "sessions")
SHAREABLE_FIELDS = {
    "observations": {"summary", "nextStep", "readingDocument", "readingSection", "pageTitle"},
    "aiSessions": {"conversationTitle", "userExcerpt", "assistantExcerpt"},
    "sessions": {"title", "outcome"},
}
CODEX_RUN = re.compile(r"codex-[0-9a-f]{24}")


def has_parent_turn_text(row):
    turn_id, run_id = row.get("conversationTurnId"), row.get("runId")
    return (row.get("appName") == "Codex" and isinstance(turn_id, str) and isinstance(run_id, str)
            and CODEX_RUN.fullmatch(turn_id) and CODEX_RUN.fullmatch(run_id) and run_id != turn_id)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def private_directory(path):
    path.mkdir(mode=0o700, exist_ok=True, parents=True)
    if path.is_symlink() or not path.is_dir():
        raise ValueError("Archive directory must be a real directory")
    return path


def publish(path, data):
    """Create once. Concurrent publishers of identical bytes converge without overwriting."""
    private_directory(path.parent)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".publishing-", delete=False) as temp:
        staging = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
        except BaseException:
            staging.unlink(missing_ok=True)
            raise
    try:
        try:
            os.link(staging, path)
            if os.name == "posix":
                parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(parent)
                finally:
                    os.close(parent)
        except FileExistsError:
            if path.is_symlink() or not path.is_file() or digest(path.read_bytes()) != digest(data):
                raise ValueError("An existing archive object does not match its content address")
    finally:
        staging.unlink(missing_ok=True)


def instant(value):
    if not isinstance(value, str):
        raise ValueError("Expected an ISO timestamp with a timezone")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Source timestamps must include a timezone")
    return parsed.astimezone(timezone.utc)


def interval(row, day, zone):
    start, end = instant(row.get("from")), instant(row.get("to"))
    midnight = datetime.combine(day, time.min, zone).astimezone(timezone.utc)
    tomorrow = datetime.combine(day + timedelta(days=1), time.min, zone).astimezone(timezone.utc)
    if end < start or end < midnight or start >= tomorrow or (end == midnight and start < end):
        raise ValueError("Source interval is inconsistent with the selected day")
    return max(start, midnight).astimezone(zone), min(end, tomorrow).astimezone(zone)


def evidence_type(collection, row):
    if collection == "observations":
        activity = row.get("activityEvidence") or {}
        if row.get("source") in ("manual", None):
            return "confirmed-note", "manual", "A manually confirmed observation."
        if row.get("detailSource") == "window-title" or activity.get("readingSource") == "visible-topic":
            return "weak-text", "screen", "A title or visible text fragment; topic and purpose are uncertain."
        if activity.get("workSource") == "visible-draft":
            return "draft-format", "screen", "Draft formatting was visible; authorship and delivery are unconfirmed."
        if row.get("readingConfirmed") is True:
            return "confirmed-reading", "reader", "A reading checkpoint was explicitly confirmed."
        return "screen-observation", "screen", "An automatic observation was saved; completion is unconfirmed."
    if collection == "aiSessions":
        state = row.get("state")
        if state not in ("finished", "running", "interrupted"):
            raise ValueError("Unknown AI session state")
        return "ai-turn", "AI runtime", f"AI run state: {state}. This does not establish a user outcome."
    if collection == "appSessions":
        return "foreground-only", "foreground timer", "App foreground time only; the user's purpose is unknown."
    if collection == "captureGaps":
        return "gap", "capture coverage", "A capture gap was recorded. Activity inside it is unknown."
    return "focus-timer", "focus timer", "A focus timer was recorded; it does not establish task completion."


def build_packet(review, snapshot_hash, notes=None):
    if not isinstance(review, dict) or not isinstance(review.get("date"), str) or not isinstance(review.get("timezone"), str):
        raise ValueError("Expected a dated FocusDesk review with timezone")
    if not isinstance(review.get("observations"), list) or not isinstance(review.get("sessions"), list):
        raise ValueError("Expected FocusDesk observations and sessions arrays")
    day, zone = date.fromisoformat(review["date"]), ZoneInfo(review["timezone"])
    fields = {}
    if notes is not None:
        if (not isinstance(notes, dict) or notes.get("snapshot_sha256") != snapshot_hash
                or set(notes) - {"snapshot_sha256", "notes", "include_fields"}
                or not isinstance(notes.get("notes", {}), dict)
                or not isinstance(notes.get("include_fields", {}), dict)):
            raise ValueError("Approved descriptions must name this exact snapshot SHA256 and its evidence IDs")
        fields = notes.get("include_fields", {})
        notes = notes.get("notes", {})
    else:
        notes = {}
    if any(not isinstance(text, str) or not text.strip() for text in notes.values()):
        raise ValueError("Each approved description must be nonempty text")
    records, aliases = [], {}
    for key in COLLECTIONS:
        values = review.get(key, [])
        if not isinstance(values, list):
            raise ValueError(f"Expected {key} to be an array")
        for pos, row in enumerate(values):
            if not isinstance(row, dict):
                raise ValueError(f"Invalid {key} record")
            pointer = f"/{key}/{pos}"
            kind, source, text = evidence_type(key, row)
            permitted_fields = SHAREABLE_FIELDS.get(key, ())
            if key == "observations":
                start = instant(row.get("at")).astimezone(zone)
            else:
                start, end = interval(row, day, zone)
                if key == "aiSessions":
                    ends_today = end.date() == day and ("sourceTo" not in row or instant(row["sourceTo"]) == end)
                    starts_today = instant(row["sourceFrom"]) == start if "sourceFrom" in row else ends_today
                    if has_parent_turn_text(row):
                        # The local raw snapshot retains the parent text. Only its original row dates it.
                        kind, permitted_fields = "ai-run", ()
                        text = (f"Background AI run state: {row['state']}." if ends_today else
                                "Background AI activity reached the boundary; the final state is unknown.")
                    elif not ends_today:
                        kind = "ai-boundary"
                        text = "AI activity reached the boundary of this window; its final state is unknown."
                        permitted_fields = {"userExcerpt"} if starts_today else ()
                    elif not starts_today:
                        permitted_fields = {"assistantExcerpt"} if row["state"] == "finished" else ()
                        if "assistantExcerpt" in permitted_fields and row.get("assistantExcerpt"):
                            start = end
                text += f" End: {end.isoformat()}."
            if pointer in notes:
                text += " User-approved description: " + notes[pointer].strip()
            if pointer in fields:
                selected = fields[pointer]
                if (not isinstance(selected, list) or not selected or
                        not all(isinstance(f, str) and f in permitted_fields
                                and isinstance(row.get(f), str) for f in selected)
                        or len(set(selected)) != len(selected)):
                    raise ValueError("Select available text fields explicitly for this evidence type")
                for field in selected:
                    text += f"\n[{field}]\n" + row[field]
            item = {"id": pointer, "at": start.isoformat(), "source": source, "kind": kind, "text": text}
            # Preserve explicit relationships without exporting the actual task/thread identifiers.
            for field, family in (("taskId", "task"), ("conversationId", "chat")):
                value = row.get(field)
                if isinstance(value, str) and value:
                    identity = (family, value)
                    if identity not in aliases:
                        aliases[identity] = f"{family}-{len(aliases) + 1}"
                    item["ref"] = aliases[identity]
                    break
            records.append(item)
    if (set(notes) | set(fields)).difference(item["id"] for item in records):
        raise ValueError("An approved description refers to a row missing from this snapshot")
    packet_day = {"id": "sha256:" + snapshot_hash, "date": review["date"], "timezone": review["timezone"], "records": records}
    coverage = {key: review[key] for key in COVERAGE_FLAGS if key in review}
    if coverage:
        packet_day["coverage"] = coverage
    index(packet_day)  # Validate the exact view consumed by the read-only evidence tools.
    return {"version": 1, "days": [packet_day]}


def archive(source, directory, notes=None):
    """The source bytes are retained locally even when a derived packet cannot be built."""
    data = Path(source).read_bytes()
    raw_hash = digest(data)
    base = private_directory(Path(directory))
    raw_path = private_directory(base / "raw") / (raw_hash + ".json")
    publish(raw_path, data)
    packet = build_packet(json.loads(data), raw_hash, notes)
    encoded = (json.dumps(packet, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()
    folder = private_directory(base / "packets")
    packet_path = private_directory(folder / packet["days"][0]["date"]) / (raw_hash + "." + digest(encoded) + ".json")
    publish(packet_path, encoded)
    return raw_path, packet_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Explicit local FocusDesk focus-review JSON export")
    parser.add_argument("directory", type=Path, help="Local archive directory; keep raw/ private")
    parser.add_argument("--notes-stdin", action="store_true", help="Read snapshot-bound notes and/or approved include_fields from stdin")
    args = parser.parse_args()
    raw, packet = archive(args.source, args.directory, json.load(sys.stdin) if args.notes_stdin else None)
    print(json.dumps({"local_raw": str(raw), "local_review_packet": str(packet)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
