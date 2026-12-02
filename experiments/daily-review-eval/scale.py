"""Measure a synthetic long day. Only --write-bundle writes an artifact."""

import argparse
import json
from datetime import datetime, timedelta
from pathlib import Path

from packet import MAX_IDS, MAX_INDEX_PAGE, get_evidence, index, load_day


def long_day():
    source = load_day(Path(__file__).parent / "fixtures" / "days.json", "D1")
    start = datetime.fromisoformat(source["date"] + "T07:00:30+08:00")
    samples = [
        {"id": f"H{i+1:03}", "at": (start + timedelta(minutes=i)).isoformat(),
         "source": "Recorder", "kind": "heartbeat", "text": ""}
        for i in range(720)
    ]
    return dict(source, id="D1-long", records=sorted(source["records"] + samples, key=lambda r: r["at"]))


def size(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def measure(day):
    compact = index(day, "compact")
    all_metadata, readback = [], {}
    for offset in range(0, len(day["records"]), MAX_INDEX_PAGE):
        page = index(day, "page", offset, MAX_INDEX_PAGE)["timeline"]
        all_metadata.extend(page)
        for start in range(0, len(page), MAX_IDS):
            ids = [r["id"] for r in page[start:start+MAX_IDS]]
            for r in get_evidence(day, ids)["records"]:
                readback[r["id"]] = r
    expected = {r["id"]: r for r in day["records"]}
    substantive = {r["id"] for r in day["records"] if r["kind"] != "heartbeat"}
    visible = {r["id"] for r in compact["timeline"] if "id" in r}
    if readback != expected or visible != substantive or compact["has_more"]:
        raise ValueError("Synthetic long day did not round-trip")
    return {"records": len(expected), "recovered_exact": len(readback), "substantive_indexed": len(visible),
            "compact_entries": compact["entry_count"], "source_records_utf8_bytes": size(day["records"]),
            "all_metadata_rows_utf8_bytes": size(all_metadata), "compact_index_utf8_bytes": size(compact)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write-bundle", type=Path, help="Write the synthetic bundle to a new file")
    args = parser.parse_args()
    day = long_day()
    print(json.dumps(measure(day)))
    if args.write_bundle:
        with args.write_bundle.open("x", encoding="utf-8") as f:
            json.dump({"version": 1, "days": [day]}, f, ensure_ascii=False, separators=(",", ":"))
