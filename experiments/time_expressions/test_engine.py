"""Run: python -B -m unittest experiments.time_expressions.test_engine"""
from __future__ import annotations

import csv
import json
import unittest
from collections import Counter

import yaml

from .demo import HERE, run
from universal_history.chrono.expressions import Date, parse, solve


class ExpressionTest(unittest.TestCase):
    def test_replay(self):
        data = yaml.safe_load((HERE / "example.yaml").read_text(encoding="utf-8"))
        snapshots = [s["results"] for s in run(data)]
        self.assertEqual([r["dual"]["status"] for r in snapshots],
                         ["pending", "pending", "resolved", "conflict", "resolved"])
        self.assertEqual(snapshots[1]["death"]["values"][0]["display"], "202年6月28日")
        self.assertEqual(snapshots[2]["dual"]["values"][0]["jdn"], 1795017)
        self.assertEqual(snapshots[2]["lübu"]["values"][0]["display"], "199年2月6日")
        self.assertEqual(json.loads(json.dumps(snapshots[0]))["loose"]["expression"]["raw"], "其后数年，天下稍定")
        self.assertEqual(snapshots[2]["season"]["values"][0]["display"], "203年春")
        self.assertEqual(snapshots[3]["season"]["status"], "conflict")
        self.assertFalse(snapshots[3]["season"]["values"])
        self.assertEqual(snapshots[2], snapshots[-1])

    def test_binding_after_parse(self):
        graph = {"result": parse("赤壁之战后三年", "battle")}
        self.assertEqual(solve(graph, {})["result"].status, "pending")
        graph["battle"] = parse("208年")
        self.assertEqual(solve(graph, {})["result"].values, (Date(211),))
        graph["battle"] = parse("208年或209年")
        result = solve(graph, {})
        self.assertEqual(result["battle"].status, "ambiguous")
        self.assertEqual(result["result"].status, "pending")

    def test_cross_era(self):
        result = solve({"a": parse("公元前1年"), "b": parse("次年春", "a")}, {})
        self.assertEqual(result["b"].values, (Date(1, season="春"),))
        self.assertIsNone(result["b"].values[0].jdn)

    def test_cycle_and_conflict(self):
        records = {"a": parse("次年", "b"), "b": parse("同年", "a"),
                   "c": parse("次年", "a"), "d": parse("建安十三年（208年）")}
        calendar = {"建安十三年": [{"year": 209, "source": "synthetic"}]}
        result = solve(records, calendar)
        self.assertTrue(all(result[k].status == "cycle" for k in "abc"))
        self.assertEqual(result["d"].status, "conflict")
        calendar["建安十三年"][0]["year"] = 208
        self.assertEqual(solve(records, calendar)["d"].status, "resolved")

    def test_unsafe_guesses(self):
        for text in ("终年37岁", "二十六万兵讨伐", "次年春", "建安十三年冬", "公元前379年，公元前375年"):
            self.assertEqual(solve({"x": parse(text)}, {})["x"].status, "pending")
        for text in ("2023年2月29日", "2020年冬-2019年春", "2020-13-01"):
            self.assertEqual(solve({"x": parse(text)}, {})["x"].status, "invalid")
        result = solve({"x": parse("207年冬-208年春")}, {})["x"]
        self.assertEqual(result.status, "range")
        self.assertEqual([v.season for v in result.values], ["冬", "春"])

    def test_frozen_corpus(self):
        with (HERE.parent / "time_trial/cases.csv").open(encoding="utf-8") as f:
            rows = list(csv.DictReader(f))
        graph = {str(i): parse(r["text"]) for i, r in enumerate(rows)}
        counts = Counter()
        for key, res in solve(graph, {}).items():
            row = rows[int(key)]
            group = "field" if row["field"] == "time" else "excerpt"
            counts[group, res.status] += 1
            self.assertEqual(graph[key].raw, row["text"])
            if res.status not in ("resolved", "range"):
                continue
            literal = []
            for d in res.values:
                y = d.year if d.year > 0 else d.year - 1
                literal.append(".".join(str(v) for v in (y, d.month, d.day) if v is not None))
            self.assertEqual(":".join(literal), row["expected"], row["text"])
        self.assertEqual(counts, {("field", "pending"): 186, ("field", "resolved"): 171,
                                  ("field", "range"): 123, ("excerpt", "pending"): 56,
                                  ("excerpt", "range"): 4})
