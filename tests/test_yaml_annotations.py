"""Integration checks for independent documents and event collections."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import yaml
from fastapi.testclient import TestClient

from universal_history import JDNTimestamp
from universal_history.service.agent_api import create_app
from universal_history.service.file_library import AllowedFileLibrary, read_events

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "sidecar"


class AnnotationTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.client = TestClient(create_app(library_dir=self.root))
        self.addCleanup(self.client.close)

    def upload(self, name, raw=b""):
        return self.client.post("/api/files/import", params={"name": name}, content=raw)

    def test_example_and_edits(self):
        for file in EXAMPLE.iterdir():
            (self.root / file.name).write_bytes(file.read_bytes())
        body = self.root / "靖难之役.md"
        raw = body.read_bytes()
        side = self.root / "靖难之役.md.yaml"
        files = self.client.get("/api/files").json()["files"]
        self.assertEqual(len(files), 1)
        response = self.client.post("/api/files/load", json={"file_id": files[0]["id"]})
        self.assertEqual(response.json()["event_count"], 3)
        source = response.json()["sources"][0]
        rows = self.client.get("/api/events").json()
        self.assertEqual(rows[0]["since"], JDNTimestamp.from_year(1399).value)
        self.assertEqual(rows[0]["until"], JDNTimestamp.from_year(1402).value)
        self.assertEqual(rows[1]["part_of"], [rows[0]["uuid"]])
        url = "/api/events/" + rows[1]["uuid"]
        event = self.client.get(url).json()
        self.assertEqual(event["labels"]["location"], ["北平"])
        params = {"source": source, "event_id": event["uuid"]}
        doc = self.client.get("/api/document", params=params).json()
        self.assertEqual(doc["anchors"][0]["start"], doc["text"].index("1399年，燕王"))
        self.assertNotIn("evidence", self.client.get(url + "?summary=true").json()["labels"])
        event["labels"]["title"] = ["北平起兵"]
        self.assertEqual(self.client.post("/api/events?persist=true", json=event).status_code, 201)
        self.assertEqual(body.read_bytes(), raw)
        self.assertEqual(read_events(side)[1].title(), "北平起兵")
        before = side.read_bytes()
        payload = {"text": doc["text"] * 2, "revision": doc["revision"]}
        self.assertTrue(self.client.put("/api/document", params=params, json=payload).is_success)
        self.assertEqual(side.read_bytes(), before)
        self.assertIsNone(self.client.get("/api/document", params=params).json()["anchors"][0]["start"])
        self.assertEqual(self.client.put("/api/document", params=params, json=payload).status_code, 409)
        self.assertEqual(self.client.delete(url + "?persist=true").status_code, 204)
        self.assertEqual(len(read_events(side)), 2)
        self.assertEqual(body.read_text(encoding="utf8"), payload["text"])

    def test_import_pair(self):
        url = "/api/files/import-pair?name=article.md"
        pair = {"text": "# Optional heading", "yaml": "events: [invalid]"}
        self.assertEqual(self.client.post(url, json=pair).status_code, 400)
        self.assertEqual(list(self.root.iterdir()), [])
        pair["yaml"] = "events: [{id: abc, time: '1399/1402', title: Example}]"
        self.assertEqual(self.client.post(url, json=pair).json()["event_count"], 1)
        self.assertEqual(self.client.get("/api/events").json()[0]["time_text"], "1399/1402")
        self.assertEqual(self.client.post(url, json=pair).status_code, 409)
        self.assertEqual((self.root / "article.md").read_text(encoding="utf8"), pair["text"])

    def test_standalone_agent_roundtrip(self):
        source = self.upload("test.yml").json()["sources"][0]
        path = Path(source)
        before = path.read_bytes()
        self.assertEqual(self.client.get("/api/document", params={"source": source}).status_code, 404)
        payload = {"source": source, "events": [
            {"title": "A", "time": "0000/0208", "labels": {"people": ["甲"], "tags": ["on"]}},
            {"title": "B", "time": "1402-02", "labels": {"event": ["**note**"]}}]}
        self.assertTrue(self.client.post("/api/agent/events", json=payload).is_success)
        self.assertEqual(before, path.read_bytes())
        payload["dry_run"] = False
        self.assertEqual(self.client.post("/api/agent/events", json=payload).json()["added"], 2)
        self.assertEqual(self.client.post("/api/agent/events", json=payload).json()["added"], 0)
        a, b = read_events(path)
        self.assertEqual(a.since, JDNTimestamp.from_year(0))
        self.assertEqual(b.since, JDNTimestamp.from_ymd(1402, 2, 1))
        self.assertEqual(a.labels["tags"], ["on"])
        self.assertEqual(b.event_text(), "**note**")
        path.write_bytes(before)
        self.assertEqual(self.client.delete("/api/events/" + a.uuid + "?persist=true").status_code, 409)
        self.assertEqual(path.read_bytes(), before)

    def test_raw_text_and_conflicting_sidecar(self):
        result = self.upload("note.txt", b"no headings").json()
        self.assertEqual(result["event_count"], 0)
        self.assertEqual(Path(result["sources"][0]).name, "note.txt.yaml")
        self.assertEqual(self.upload("note.txt", b"replace").status_code, 409)
        self.assertEqual((self.root / "note.txt").read_bytes(), b"no headings")
        self.upload("existing.md.yaml")
        self.assertEqual(self.upload("existing.md", b"unrelated").status_code, 409)
        self.assertFalse((self.root / "existing.md").exists())

    def test_document_access_requires_directory(self):
        path = self.root / "a.md.yaml"
        path.write_bytes(b"events: []")
        (self.root / "a.md").write_text("private", encoding="utf8")
        with TestClient(create_app(file_library=AllowedFileLibrary([path]))) as client:
            file = client.get("/api/files").json()["files"][0]
            response = client.post("/api/files/load", json={"file_id": file["id"]})
            source = response.json()["sources"][0]
            self.assertEqual(client.get("/api/document", params={"source": source}).status_code, 404)

    def test_invalid_yaml_rollback(self):
        for raw in ["events: [{id: a, part_of: [b]}, {id: b, part_of: [a]}]", "events: {}\n", "events: []\nevents: []", "events: &a [*a]",
                    "events: [{id: x, time: '1402/1399'}]", "events: [{id: a}, {id: a}]",
                    "events: [{id: a, evidence: [{}]}]", "events: [{id: a, time: 1402-02-31}]"]:
            with self.subTest(raw=raw):
                self.assertEqual(self.upload("invalid.yaml", raw.encode()).status_code, 400)
                self.assertFalse((self.root / "invalid.yaml").exists())

    def test_shared_event_and_evidence_conflict(self):
        (self.root / "a.txt").write_text("First", encoding="utf8")
        (self.root / "b.txt").write_text("Second", encoding="utf8")
        source = self.upload("a.txt.yaml", b"events: [{id: x, title: First}]").json()["sources"][0]
        self.upload("b.txt.yaml", b"events: []\nmentions: [{event_id: x, evidence: [{quote: Second}]}]")
        self.assertEqual(len(self.client.get("/api/events").json()), 1)
        docs = self.client.get("/api/events/x/documents").json()
        self.assertEqual([d["name"] for d in docs], ["a.txt", "b.txt"])
        self.assertEqual(self.client.get("/api/document", params={
            "source": docs[1]["source"], "event_id": "x"}).json()["anchors"][0]["start"], 0)
        event = self.client.get("/api/events/x").json()
        event["document_revision"] = self.client.get("/api/document", params={"source": source}).json()["revision"]
        event["labels"]["evidence"] = ["First"]
        (self.root / "a.txt").write_text("External", encoding="utf8")
        self.assertEqual(self.client.post("/api/events?persist=true", json=event).status_code, 409)
        self.assertNotIn("evidence", read_events(Path(source))[0].labels)

    def test_preserve_metadata(self):
        raw = b"""version: 1
document_id: example
mentions: [{event_id: other}]
events:
  - id: first
    title: Test
    time: 0208
    evidence: [{quote: word, prefix: left, suffix: right}]
    extra: {note: note}
"""
        source = self.upload("a.yaml", raw).json()["sources"][0]
        event = self.client.get("/api/events/first").json()
        event["labels"]["title"] = ["Updated"]
        self.assertEqual(self.client.post("/api/events?persist=true", json=event).status_code, 201)
        saved = yaml.safe_load(Path(source).read_bytes())
        self.assertEqual(saved["mentions"], [{"event_id": "other"}])
        self.assertEqual(saved["events"][0]["extra"], {"note": "note"})
        self.assertEqual(saved["events"][0]["evidence"][0]["prefix"], "left")
