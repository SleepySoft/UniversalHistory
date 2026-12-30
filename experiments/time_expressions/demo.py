"""Offline replay. The input YAML retains original text and references."""
from __future__ import annotations

import argparse
from dataclasses import asdict
import json
from pathlib import Path

import yaml

from universal_history.chrono.expressions import parse, solve

HERE = Path(__file__).resolve().parent


def run(data):
    records = dict(data["records"])
    calendar = dict(data.get("calendar", {}))
    for step in [{"name": "初始状态"}, *data.get("steps", [])]:
        records.update(step.get("records", {}))
        calendar.update(step.get("calendar", {}))
        terms = {key: parse(row["time"], row.get("anchor", "")) for key, row in records.items()}
        results = solve(terms, calendar)
        yield {"phase": step["name"], "results": {
            key: {"expression": asdict(terms[key]), **result.export()}
            for key, result in results.items()
        }}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", nargs="?", type=Path, default=HERE / "example.yaml")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    phases = list(run(yaml.safe_load(args.file.read_text(encoding="utf-8-sig"))))
    if args.json:
        print(json.dumps(phases, ensure_ascii=False, indent=2))
        return
    previous = {}
    for phase in phases:
        print("\n" + phase["phase"])
        for key, result in phase["results"].items():
            if previous.get(key) == result:
                continue
            labels = " / ".join(d["display"] for d in result["values"])
            print(key, result["expression"]["raw"], result["status"], labels, *result["reasons"])
        previous = phase["results"]


if __name__ == "__main__":
    main()
