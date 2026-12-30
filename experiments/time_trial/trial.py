"""Compare copied dates without importing experimental packages into the service."""
from __future__ import annotations

import argparse
import base64
from collections import Counter
from contextlib import redirect_stdout
import csv
from io import StringIO
import json
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET

from universal_history.adapters import HisFileAdapter
from universal_history.chrono.time_utils import parse_time_text

HERE = Path(__file__).resolve().parent
HISTORY = HERE.parents[2] / "History"
sys.path.insert(0, str(HISTORY))
from Utility import HistoryTime as old

BASE = [2024, 1, 1]


def samples():
    with (HERE / "cases.csv").open(encoding="utf-8") as stream:
        cases = list(csv.DictReader(stream))
    records = {}
    with redirect_stdout(StringIO()):
        for path in sorted((HISTORY / "depot").rglob("*.his")):
            for n, event in enumerate(HisFileAdapter().load_file(str(path)), 1):
                records[path.stem, str(n)] = event
    expected = {(f, uid) for (f, uid), e in records.items() if e.time_text()}
    actual = [(c["file"], c["record"]) for c in cases if c["field"] == "time"]
    if set(actual) != expected or len(actual) != len(expected):
        raise ValueError("Time field inventory changed")
    for row in cases:
        e = records[row["file"], row["record"]]
        if row["field"] == "time":
            if e.time_text() != row["text"]:
                raise ValueError(row)
        elif not any(row["text"] in s for s in e.all_tags(row["field"])):
            raise ValueError(row)
    print(f"{len(records)} records, {len(expected)} with dates, {len(cases)-len(expected)} excerpts")
    return cases, records


def ymd(ts):
    year, month, day = ts.to_gregorian()[:3]
    return (year if year > 0 else year - 1, month, day)


def endpoints(seq):
    if not seq:
        return []
    return [seq[0]] if seq[0] == seq[-1] else [seq[0], seq[-1]]


def current(text):
    a, b, _ = parse_time_text(text)
    return endpoints([ymd(a), ymd(b)]) if a and b else []


def legacy(text):
    ticks = old.time_text_to_ticks(text)
    return endpoints([old.tick_to_date_time_data(t)[:3] for t in sorted(ticks)])


def date(value):
    match = re.fullmatch(r"(BC)?(\d{4,})(?:-(\d\d)(?:-(\d\d))?)?(?:[ T].*)?", value)
    if not match:
        return None
    y = int(match[2])
    return (-y if match[1] else y, *(int(v) for v in match.groups()[2:] if v))


def jio_dates(result):
    if result.get("type") not in ("time_point", "time_span"):
        return []
    parsed = [date(x) for x in result["time"]]
    return endpoints(parsed) if all(parsed) else []


def external_jio(text, extract):
    import jionlp as jio
    if extract:
        items = jio.ner.extract_time(text, time_base=BASE.copy())
        result = [v for item in items for v in jio_dates(item["detail"])]
        return result, items
    item = jio.parse_time(text, time_base=BASE.copy(), strict=True)
    return jio_dates(item), item


def heidel(texts, home):
    command = ["java", "-cp", str(home / "*"), str(HERE / "HistoricalBatch.java"),
               str(home / "config.props")]
    result = subprocess.run(command, input="\n".join(texts) + "\n", encoding="utf8",
                            errors="replace", capture_output=True, check=False, timeout=180)
    lines = [v[4:] for v in result.stdout.splitlines() if v.startswith("OUT ")]
    if result.returncode or len(lines) != len(texts):
        raise RuntimeError(result.stderr[-1500:])
    for text, line in zip(texts, lines):
        tree = ET.fromstring(base64.b64decode(line))
        tags = [(t.text, t.get("type"), t.get("value")) for t in tree.iter("TIMEX3")]
        yield text, ([d for _, kind, v in tags if kind == "DATE" and (d := date(v))], tags)



# Diagnostic baseline for prose only. Keep explicit calendar years, never
# infer a year from a month, age, reign ordinal or today's date.
YEAR = re.compile(r"(?P<prefix>公元前|公元|前)?(?P<number>[0-9]{1,7})\s*年(?!前|后)")


def explicit_years(text):
    found = []
    for match in YEAR.finditer(text):
        prefix = match["prefix"] or ""
        if not prefix and match.start() and text[match.start() - 1] not in "（( ，。；-—至到～":
            return [], "unresolved context"
        year = int(match["number"])
        if not year or (not prefix and year < 100):
            return [], "ambiguous ordinal"
        found.append((-year if prefix.endswith("前") else year,))
    # Candidates, not a claim that these form an event or a duration.
    return found, "year mentions only"

def compare(seq, case):
    # Historical signed years, without year zero. A range requires both endpoints.
    # Compare the sequence of distinct years exposed by each adapter.
    if case["expected"] == "?":
        return "numeric" if seq else "none"
    if not seq:
        return "miss"
    ref = [tuple(map(int, part.split("."))) for part in case["expected"].split(":")]
    years = [v[0] for v in seq]
    if list(dict.fromkeys(years)) != list(dict.fromkeys(v[0] for v in ref)):
        return "wrong"
    if case["field"] != "time":
        return "match"
    # A time_point such as "2020年" can be returned as a whole year.
    pairs = [(seq[0], ref[0]), (seq[-1], ref[-1])]
    if any(actual[:len(expected)] != expected for actual, expected in pairs):
        return "year_only"
    return "match"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--jio", action="store_true")
    parser.add_argument("--heidel", type=Path)
    args = parser.parse_args()
    cases, records = samples()
    args.out.mkdir(exist_ok=True, parents=True)
    texts = sorted({row["text"] for row in cases})
    # Control for missing word segmentation without dropping BCE markers.
    spaced = {s: re.sub(r"((?:公元前|公元|前)?\d+年(?:\d+月(?:\d+日)?)?)", r" \1 ", s).strip()
              for s in texts}
    inputs = sorted(set(texts).union(spaced.values()))
    ht = dict(heidel(inputs, args.heidel)) if args.heidel else {}
    results = []
    raw = []
    for case in cases:
        text = case["text"]
        runs = {"legacy": lambda: (legacy(text), None), "current": lambda: (current(text), None)}
        if case["field"] == "time":
            item = records[case["file"], case["record"]]
            runs["loaded"] = lambda: (endpoints([ymd(item.since), ymd(item.until)]) if item.has_time() else [], None)
        else:
            runs["explicit"] = lambda: explicit_years(text)
        if args.jio:
            runs["jio"] = lambda: external_jio(text, False)
            runs["jio_ner"] = lambda: external_jio(text, True)
        if ht:
            runs["heidel"] = lambda: ht[text]
            runs["spaced"] = lambda: ht[spaced[text]]
        row = dict(case)
        for engine, run in runs.items():
            with redirect_stdout(StringIO()):
                try:
                    seq, details = run()
                except Exception as exc:
                    if engine not in ("jio", "jio_ner") or not isinstance(exc, (ValueError, OverflowError)):
                        raise
                    seq, details = [], {"exception": type(exc).__name__, "error": str(exc)}
            row[engine] = compare(seq, case)
            row[engine + "_value"] = ":".join(".".join(map(str, v)) for v in seq)
            if details is not None:
                raw.append({"engine": engine, "text": text, "detail": details})
        results.append(row)
    with (args.out / "results.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(dict.fromkeys(k for row in results for k in row)), lineterminator="\n")
        writer.writeheader()
        writer.writerows(results)
    (args.out / "raw.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in raw),
                                        encoding="utf-8")
    for field in ("time", "excerpt"):
        group = [r for r in results if (r["field"] == "time") == (field == "time")]
        for engine in ("legacy", "current", "loaded", "jio", "jio_ner", "heidel", "spaced", "explicit"):
            if engine in group[0]:
                print(field, engine, dict(Counter(r[engine] for r in group)))


if __name__ == "__main__":
    main()
