"""Read-only extraction trial. Run from UniversalHistory with python -m experiments.history_extraction.trial."""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import redirect_stdout
import json
from pathlib import Path
import re
import sys

from universal_history.adapters import HisFileAdapter

HERE = Path(__file__).resolve().parent
DEPOT = HERE.parents[2] / "History" / "depot"
# Surface markers for finding review passages, not an ontology or asserted facts.
TRIGGER = re.compile("出使|结盟|组成|联合|南下|出征|奇袭|火攻|击败|大败|溃败|北撤|北归|退守|三分|"
                     "攻占|攻打|进攻|发动|建立|自称|即位|称帝|灭亡|战死|病逝|去世|平定|"
                     "爆发|登陆|谈判|签署|迁都|改元")
COMPARISON = re.compile("堪称|被誉为|被称为.{0,10}的|犹如|好比|可比作")


def passages(event):
    for field in ("title", "brief", "event"):
        for index, text in enumerate(event.labels.get(field, [])):
            if text.strip() and not (field == "event" and text.strip() == "end"):
                yield field, index, text


def people(event):
    return {name.strip() for tag in event.labels.get("people", [])
            for name in tag.split("，") if name.strip()}


def mentions(quote, lexicon):
    return sorted(name for name in lexicon if name in quote)


def candidates(event, lexicon):
    for field, index, text in passages(event):
        for match in re.finditer(r"[^。！？；\n]+", text):
            quote = match.group()
            triggers = TRIGGER.findall(quote)
            if triggers:
                yield {"field": field, "index": index, "start": match.start(), "end": match.end(),
                       "quote": quote, "markers": triggers,
                       "possible_people": mentions(quote, lexicon),
                       "comparison": bool(COMPARISON.search(quote))}


def evaluate(records, cases, lexicon):
    """Compare name lookup baselines on the same distinct (record, surface form) pairs."""
    counts = Counter()
    evidence = []
    for case in cases:
        source, event = records[case["uuid"]]
        if event.title() != case["title"]:
            raise ValueError(case["uuid"])
        field = case["field"]
        text = event.labels[field][0]
        raw = set(event.labels.get("people", []))
        normalized = people(event)
        names = set()
        found = set()
        for claim in case["claims"]:
            quote = claim["quote"]
            if not quote or text.count(quote) != 1 or claim["time"] not in quote:
                raise ValueError(f"Missing or ambiguous quote/date in {event.title()}: {quote}")
            for role in claim["roles"]:
                if not role["name"] or role["name"] not in quote:
                    raise ValueError(role)
                if role["type"] == "人":
                    names.add(role["name"])
            start = text.index(quote)
            found.update(mentions(quote, lexicon))
            if claim["kind"] == "行动" and TRIGGER.search(quote):
                counts["action_hit"] += 1
            counts[claim["kind"]] += 1
            counts["claims"] += 1
            counts["explicit_time"] += bool(claim["time"])
            counts["trigger_hit"] += bool(TRIGGER.search(quote))
            evidence.append({"source": source, "uuid": event.uuid, "field": field, "index": 0,
                             "start": start, "end": start + len(quote),
                             "record_time": event.labels.get("time", []), **claim})
        counts["lexicon_hits"] += len(names & found)
        counts["extra_matches"] += len(found - names)
        counts["person_pairs"] += len(names)
        counts["raw_hits"] += len(names & raw)
        counts["split_hits"] += len(names & normalized)
    return dict(counts), evidence


def trial(root, cases):
    stats = Counter()
    records = {}
    review = []
    chibi = []
    adapter = HisFileAdapter()
    for path in sorted(root.glob("*_CN/*.his")):
        stats["files"] += 1
        source = path.relative_to(root).as_posix()
        # Check ID provenance only. All event decoding belongs to the adapter.
        original = path.read_text(encoding="utf-8-sig")
        with redirect_stdout(sys.stderr):
            events = adapter.load_file(str(path))
        for event in events:
            stats["parsed"] += 1
            if not event.title():
                stats["no_title"] += 1
                continue
            stats["titled"] += 1
            fields = {f for f, _, _ in passages(event)}
            stats["+".join(sorted(fields - {"title"})) or "title_only"] += 1
            stats["joined_people"] += any("，" in s for s in event.labels.get("people", []))
            if event.uuid not in original:
                stats["unanchored"] += 1
                continue
            if event.uuid in records:
                raise ValueError(f"Duplicate UUID: {event.uuid}")
            records[event.uuid] = source, event
    lexicon = {name for _, event in records.values() for name in people(event) if 2 <= len(name) <= 6}
    stats["name_candidates"] = len(lexicon)
    for source, event in records.values():
        hits = list(candidates(event, lexicon))
        stats["passages"] += len(hits)
        stats["with_marker"] += bool(hits)
        review.extend({"source": source, "uuid": event.uuid, "title": event.title(), **hit}
                      for hit in hits)
        for field, _, text in passages(event):
            for sentence in re.split(r"[。！？；\n]", text):
                if "赤壁" in sentence:
                    chibi.append({"source": source, "title": event.title(), "field": field,
                                  "quote": sentence, "comparison": bool(COMPARISON.search(sentence))})
    metrics, evidence = evaluate(records, cases, lexicon)
    return {"corpus": dict(stats), "sample": metrics, "chibi": chibi}, evidence, review


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--depot", type=Path, default=DEPOT)
    parser.add_argument("--out", type=Path, help="New directory for evidence and unverified candidates")
    args = parser.parse_args()
    cases = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
    report, evidence, review = trial(args.depot.resolve(), cases)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if args.out:
        args.out.mkdir(parents=True, exist_ok=False)
        for name, rows in (("evidence", evidence), ("candidates", review)):
            with (args.out / f"{name}.jsonl").open("x", encoding="utf-8") as out:
                for row in rows:
                    out.write(json.dumps(row, ensure_ascii=False) + "\n")
