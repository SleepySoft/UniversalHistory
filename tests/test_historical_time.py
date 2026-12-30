from __future__ import annotations

import csv
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient

from universal_history import Event, Workspace, JDNTimestamp
from universal_history.adapters.yaml_adapter import load_yaml, yaml_bytes
from universal_history.chrono.projection import project
from universal_history.service.agent_api import create_app


def entry(uid, time, **tags):
    labels = {"time": [time], "title": [uid], **{k: [v] for k, v in tags.items()}}
    return Event(uid, "test", None, None, "event", labels)


class HistoricalTimeTests(unittest.TestCase):
    def test_literal_and_precision(self):
        for raw, normalized in [("公元前1年", "0000"), ("约公元1950年", "1950~"),
                                ("1911年、1919年", "{1911,1919}"), ("1950?", "1950?"),
                                ("19xx", "19XX"), ("一九四九年十月一日", "1949-10-01"),
                                ("1911年和1919年各一次", "{1911,1919}"), ("1950年存疑", "1950?"),
                                ("1900至1999年间某年", "19XX")]:
            p = project(raw)
            self.assertEqual(p.normalized, normalized)
            self.assertEqual(p, project(normalized))
        for invalid in ("1900-02-29", "1949-13", "1644/1368", "2020-01-01T25:00"):
            self.assertEqual(project(invalid).status, "invalid")
        a = project("2000-02-29T08:00:00.000001+08:00")
        b = project("2000-02-29T00:00:00Z")
        self.assertEqual(a.bounds()[0].value - b.bounds()[0].value, 1)

    def test_search(self):
        w = Workspace()
        w.load_events([entry("both", "{1911,1919}"), entry("either", "[1911,1919]"),
                       entry("gap", "1911至1912年及1918至1919年"), entry("window", "19XX"),
                       entry("range", "1900/1999"), entry("edge", "191X/1925")])
        with TestClient(create_app(w)) as client:
            def search(start, end):
                data = client.get("/api/agent/search", params={"start": start, "end": end}).json()
                return {row["uuid"]: row["time_match"] for row in data["items"]}

            hits = search("1911", "1911")
            self.assertEqual(hits["both"], "certain")
            self.assertEqual(hits["either"], "possible")
            self.assertEqual(search("1915", "1915"),
                             {"window": "possible", "range": "certain", "edge": "possible"})
            self.assertEqual(search("1923", "1923")["edge"], "certain")
            self.assertEqual(search("1900", "1999")["window"], "certain")
            self.assertEqual(search("2000", "2000"), {})
            self.assertEqual(search("1911", "1919")["either"], "certain")

    def test_agent_preview_persistence_and_filter(self):
        with TemporaryDirectory() as tmp, TestClient(create_app(library_dir=Path(tmp))) as client:
            data = client.post("/api/files/import", params={"name": "test.yaml"},
                               content=b"events: [{id: base, time: '1910'}]").json()
            source = data["sources"][0]
            body = {"source": source, "events": [
                {"title": "follow", "time": "次年", "labels": {"time_anchor": ["base"]}},
                {"title": "either", "time": "[1911,1919]"},
                {"title": "unknown", "time": "待考"}]}
            for dry in (True, False):
                body["dry_run"] = dry
                response = client.post("/api/agent/events", json=body)
                self.assertEqual(response.status_code, 200, response.text)
                result = response.json()["events"]
                self.assertEqual(result[0]["temporal"]["normalized"], "1911")
                self.assertEqual(result[2]["temporal"]["status"], "pending")
                self.assertEqual(len(load_yaml(Path(tmp) / "test.yaml")), 1 if dry else 4)
            hits = client.get("/api/agent/search", params={"start": "1911", "end": "1911",
                                                           "certain_only": True}).json()
            self.assertEqual([i["abstract"] for i in hits["items"]], ["follow"])
            url = "/api/events?persist=true"
            edited = client.post(url, json={"source": source, "uuid": "base", "labels": {"time": ["1920"]}})
            self.assertEqual(edited.status_code, 201, edited.text)
            reopened = load_yaml(Path(tmp) / "test.yaml")
            self.assertEqual(next(e for e in reopened if e.title() == "follow").since.year, 1921)

    def test_anchor_changes(self):
        w = Workspace()
        child = entry("b", "次年春", time_anchor="a", time_seasons="gregorian")
        w.add(child)
        self.assertIsNone(child.since)
        changes = []
        w.event_updated.connect(lambda e: changes.append(e.uuid))
        w.add(entry("a", "0000"))
        self.assertEqual(child.since.year, 1)
        w.upsert(entry("a", "1901"))
        self.assertEqual(child.since.year, 1902)
        w.upsert(entry("a", "同年", time_anchor="b"))
        self.assertEqual(child.temporal.status, "cycle")
        self.assertIsNone(child.since)
        w.remove("a")
        self.assertEqual(child.temporal.status, "pending")
        self.assertEqual(changes.count("b"), 4)
        w.add(entry("a", "洪武三年", time_calendar="洪武三年=1370", time_source="test"))
        self.assertEqual(child.since.year, 1371)

    def test_missing_and_conflicting_evidence(self):
        w = Workspace()
        fact = {"time_source": "fixture", "time_calendar": "建安七年五月廿一日庚戌=jdn:1795017"}
        raw = "次年6月28日（建安七年五月廿一日庚戌）"
        e = entry("double", raw, time_anchor="base", **fact)
        w.add(e)
        self.assertEqual(e.temporal.status, "pending")
        w.add(entry("base", "0201"))
        self.assertEqual(e.temporal.normalized, "0202-06-28")
        w.upsert(entry("base", "0200"))
        self.assertEqual(e.temporal.status, "conflict")
        self.assertIsNone(e.since)
        self.assertEqual(e.time_text(), raw)

    def test_yaml_roundtrip(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "events.yaml"
            original = """events:
- id: a
  time: 1911年、1919年
- id: b
  time: 次年春
  labels:
    time_anchor: [c]
    time_seasons: [gregorian]
- id: c
  time: 1949年10月1日
- id: d
  time: 年代待考
""".encode()
            path.write_bytes(original)
            rows = load_yaml(path)
            self.assertEqual(rows[1].since.year, 1950)
            self.assertEqual(rows[-1].temporal.status, "pending")
            path.write_bytes(yaml_bytes(original, path, rows))
            self.assertIn("{1911,1919}", path.read_text(encoding="utf8"))
            self.assertEqual(load_yaml(path), rows)

    def test_legacy_fields(self):
        path = Path(__file__).resolve().parents[1] / "experiments/time_trial/cases.csv"
        checked = 0
        with path.open(encoding="utf8") as stream:
            for row in csv.DictReader(stream):
                if row["field"] != "time":
                    continue
                result = project(row["text"])
                self.assertNotEqual(result.status, "invalid", row["text"])
                if result.status != "resolved" or row["expected"] == "?":
                    continue
                literal = []
                for part in result.parts:
                    for b in (part.start, part.end):
                        if b:
                            y, m, d = JDNTimestamp(b.lo).to_gregorian()[:3]
                            size = {"year": 1, "month": 2, "day": 3}[b.precision]
                            literal.append(".".join(map(str, [y if y > 0 else y - 1, m, d][:size])))
                self.assertEqual(":".join(literal), row["expected"], row["text"])
                checked += 1
        self.assertGreaterEqual(checked, 426)
