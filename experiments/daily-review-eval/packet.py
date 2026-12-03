"""Views over one explicitly selected evidence day. No generated summaries or source rewrites."""

import json
import re
from datetime import date, datetime, time, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


MAX_IDS = 12
MAX_NEIGHBORS = 2
MAX_INDEX_PAGE = 100
MAX_INLINE_ROWS = 24
MAX_INLINE_BYTES = 8192
FIELDS = {"id", "at", "kind", "source", "text", "ref"}
COVERAGE_FLAGS = ("partial", "aiUnavailable")


def _nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def _time_key(stamp, local_day, zone, kind):
    """Date-only feedback sorts first. Its exported evidence retains the original civil date."""
    try:
        if kind in ("experiment-plan", "experiment-outcome") and stamp == local_day.isoformat():
            return datetime.min.replace(tzinfo=timezone.utc)
        if re.fullmatch(r"\d\d:\d\d(?::\d\d(?:\.\d{1,6})?)?", stamp):
            instant = datetime.combine(local_day, time.fromisoformat(stamp), zone)
        else:
            instant = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            if instant.tzinfo is None:
                raise ValueError()
        if instant.astimezone(zone).date() != local_day:
            raise ValueError()
        return instant.astimezone(timezone.utc)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("Invalid timestamp for the selected date") from None


def _ordered(day):
    if not isinstance(day, dict) or not all(_nonempty(day.get(k)) for k in ("id", "date", "timezone")):
        raise ValueError("Invalid day header")
    coverage = day.get("coverage", {})
    if (not isinstance(coverage, dict) or coverage.keys() - set(COVERAGE_FLAGS)
            or any(type(flag) is not bool for flag in coverage.values())):
        raise ValueError("Invalid day coverage")
    try:
        local_day = date.fromisoformat(day["date"])
        if local_day.isoformat() != day["date"]:
            raise ValueError()
        zone = ZoneInfo(day["timezone"])
    except (ValueError, ZoneInfoNotFoundError):
        raise ValueError("Invalid date or timezone") from None
    rows = day.get("records")
    if not isinstance(rows, list):
        raise ValueError("Expected a list of records")
    if "scope" in day:
        scope = day["scope"]
        if (not isinstance(scope, dict) or set(scope) != {"available", "selected"}
                or not all(type(value) is int for value in scope.values())
                or scope["selected"] != len(rows) or not scope["selected"] <= scope["available"] <= 2**53 - 1):
            raise ValueError("Invalid selection counts for this day")
    seen = set()
    for row in rows:
        if (not isinstance(row, dict) or set(row) - FIELDS
                or not all(_nonempty(row.get(k)) for k in ("id", "at", "kind", "source"))
                or not isinstance(row.get("text"), str)
                or ("ref" in row and not _nonempty(row["ref"]))):
            raise ValueError("Invalid evidence record")
        if row["id"] in seen:
            raise ValueError("Duplicate evidence ID within the selected day")
        seen.add(row["id"])
    return sorted(rows, key=lambda row: _time_key(row["at"], local_day, zone, row["kind"]))


def load_day(path, day_id_or_date):
    """Only the CLI chooses the file and day. Other days and top-level metadata are never returned."""
    if not _nonempty(day_id_or_date):
        raise ValueError("Select a day ID or date")
    try:
        bundle = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError):
        raise ValueError("Cannot read the evidence bundle") from None
    if not isinstance(bundle, dict) or type(bundle.get("version")) is not int or bundle["version"] != 1 or not isinstance(bundle.get("days"), list):
        raise ValueError("Unsupported bundle")
    matches = [d for d in bundle["days"] if isinstance(d, dict) and day_id_or_date in (d.get("id"), d.get("date"))]
    if len(matches) != 1:
        raise ValueError("Day not found or ambiguous")
    day = matches[0]
    # The Hub exports a single-day packet with selection counts at its top level.
    if "scope" in bundle and len(bundle["days"]) == 1:
        if "scope" in day and day["scope"] != bundle["scope"]:
            raise ValueError("Conflicting selection counts")
        day = dict(day, scope=bundle["scope"])
    rows = _ordered(day)
    return {k: day[k] for k in ("id", "date", "timezone", "coverage", "scope") if k in day} | {"records": rows}


def _compact(rows):
    # Only a declared, empty heartbeat with the same provenance is interchangeable.
    # Its two timestamps mark distinct observations, never an inferred duration.
    entries, groups = [], {}
    for row in rows:
        if row["kind"] != "heartbeat" or row["text"] != "":
            entries.append(row)
            continue
        key = (row["source"], row.get("ref"))
        if key not in groups:
            group = {k: row[k] for k in ("source", "kind", "ref") if k in row}
            group.update(count=0, first_id=row["id"], first_at=row["at"])
            groups[key] = group
            entries.append(group)
        group = groups[key]
        group.update(count=group["count"]+1, last_id=row["id"], last_at=row["at"])
    return entries


def index(day, view=None, offset=None, limit=None, inline_text=False):
    """Chronological navigation. Exact source rows and ordinary chronological pages remain available."""
    rows = _ordered(day)
    if type(inline_text) is not bool:
        raise ValueError("inline_text must be boolean")
    if view is None:
        view = "compact" if len(rows) > MAX_INDEX_PAGE else "full"
    if view not in ("full", "page", "compact"):
        raise ValueError("view must be compact or page")
    if view == "full" and (len(rows) > MAX_INDEX_PAGE or offset is not None or limit is not None):
        raise ValueError("Choose compact or page for paginated navigation")
    offset = 0 if offset is None else offset
    limit = MAX_INDEX_PAGE if limit is None else limit
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= MAX_INDEX_PAGE:
        raise ValueError(f"offset must be nonnegative; limit must be between 1 and {MAX_INDEX_PAGE}")
    entries = _compact(rows) if view == "compact" else rows
    chunk = entries[offset:offset+limit]
    timeline, by_ref, gaps = [], {}, []
    included, deferred, inline_bytes = [], [], 0
    for row in chunk:
        if "first_id" in row:
            timeline.append(row)
            continue
        item = {k: row[k] for k in ("id", "at", "source", "kind", "ref") if k in row}
        if inline_text and row["kind"] == "ai-run":
            deferred.append(row["id"])
        elif inline_text and (row["kind"] != "heartbeat" or row["text"]):
            size = len(json.dumps(row["text"], ensure_ascii=False).encode("utf-8"))
            if len(included) < MAX_INLINE_ROWS and inline_bytes + size <= MAX_INLINE_BYTES:
                item["text"] = row["text"]
                included.append(row["id"])
                inline_bytes += size
            else:
                deferred.append(row["id"])
        timeline.append(item)
        if "ref" in row:
            by_ref.setdefault(row["ref"], []).append(row["id"])
        if row["kind"] in ("gap", "capture-gap", "capture_gap"):
            gaps.append(row["id"])
    result = {"id": day["id"], "date": day["date"], "timezone": day["timezone"],
              "record_count": len(rows), "timeline": timeline, "by_ref": by_ref, "gap_ids": gaps}
    if "coverage" in day:
        result["coverage"] = dict(day["coverage"])
    if "scope" in day:
        result["scope"] = dict(day["scope"])
    if inline_text:
        result["inline"] = {"included_ids": included, "deferred_ids": deferred}
        if view == "compact" and offset == 0 and any(row["kind"] == "ai-run" for row in rows):
            evidence = [row["id"] for row in rows if row["kind"] == "ai-turn"]
            result["ai_evidence"] = {"ids": evidence[:MAX_INDEX_PAGE], "total": len(evidence)}
    if view != "full":
        end = offset + len(chunk)
        result.update(view=view, entry_count=len(entries), offset=offset, has_more=end < len(entries),
                      next_offset=end if end < len(entries) else None)
    return result


def get_evidence(day, ids, neighbors=0):
    """Return the exact selected source records, adding explicit chronological context when requested."""
    if (not isinstance(ids, list) or not 1 <= len(ids) <= MAX_IDS or not all(_nonempty(k) for k in ids)
            or len(set(ids)) != len(ids)):
        raise ValueError(f"Supply 1 to {MAX_IDS} distinct evidence IDs")
    if type(neighbors) is not int or not 0 <= neighbors <= MAX_NEIGHBORS:
        raise ValueError(f"neighbors must be an integer between 0 and {MAX_NEIGHBORS}")
    rows = _ordered(day)
    positions = {row["id"]: i for i, row in enumerate(rows)}
    if any(k not in positions for k in ids):
        raise ValueError("Unknown evidence ID in this day")
    selected = set()
    for k in ids:
        i = positions[k]
        selected.update(range(max(0, i-neighbors), min(len(rows), i+neighbors+1)))
    return {"requested_ids": list(ids), "records": [dict(rows[i]) for i in sorted(selected)]}
