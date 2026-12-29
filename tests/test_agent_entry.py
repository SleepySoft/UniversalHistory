from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fastapi.testclient import TestClient

from universal_history.service.agent_api import create_app
from universal_history.service.file_library import read_events


class AgentEntryTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.client = TestClient(create_app(library_dir=self.root))
        self.entry = {"title": "First", "time": "2001-01-01", "labels": {"event": ["A, B"]}}

    def open_file(self, name):
        result = self.client.post("/api/files/import", params={"name": name}, content=b"")
        self.source = result.json()["sources"][0]
        return self.root / name

    def submit(self, *events, preview=False):
        return self.client.post("/api/agent/events", json={
            "source": self.source, "events": list(events), "dry_run": preview})

    def test_preview_commit_replay_and_conflict(self):
        for name in ("example.his", "other.json"):
            path = self.open_file(name)
            before = path.read_bytes()
            entries = [self.entry, {"title": "Ancient", "time": "300 BC"}]
            preview = self.client.post("/api/agent/events", json={"source": self.source, "events": entries})
            self.assertEqual(preview.status_code, 200, preview.text)
            self.assertTrue(preview.json()["dry_run"])
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(self.client.get("/api/events", params={"source": self.source}).json(), [])
            result = self.submit(*entries)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["added"], 2)
            self.assertEqual(len(read_events(path)), 2)
            after = path.read_bytes()
            self.assertEqual(self.submit(*entries).json()["added"], 0)
            self.assertEqual(path.read_bytes(), after)
            self.assertEqual(self.submit(dict(self.entry, labels={})).status_code, 409)
            self.assertEqual(path.read_bytes(), after)

    def test_undated_markdown(self):
        text = "# Heading\n\n- First\n- **Second**"
        for name in ("notes.his", "notes.json"):
            path = self.open_file(name)
            entry = {"title": "Heading", "labels": {"event": [text]}}
            response = self.submit(entry)
            self.assertEqual(response.status_code, 200, response.text)
            saved, = read_events(path)
            self.assertIsNone(saved.since)
            self.assertEqual(saved.labels["event"], [text])
            self.assertEqual(self.submit(entry).json()["added"], 0)

    def test_no_partial_commit_or_disk_overwrite(self):
        path = self.open_file("events.json")
        before = path.read_bytes()
        self.assertEqual(self.submit(self.entry, {"title": "Invalid", "time": ""}).status_code, 422)
        self.assertEqual(path.read_bytes(), before)
        path.write_text("external edit")
        self.assertEqual(self.submit(self.entry).status_code, 409)
        self.assertEqual(path.read_text(), "external edit")
        self.assertEqual(self.client.get("/api/events").json(), [])

    def test_reopen_keeps_uuid_and_skips_repeat(self):
        for name in ("again.his", "again.json"):
            path = self.open_file(name)
            item = self.submit(self.entry).json()["events"][0]
            self.client = TestClient(create_app(library_dir=self.root))
            files = self.client.get("/api/files").json()["files"]
            file_id = next(f["id"] for f in files if f["name"] == name)
            loaded = self.client.post("/api/files/load", json={"file_id": file_id}).json()
            self.source = loaded["sources"][0]
            result = self.submit(self.entry).json()
            self.assertEqual(result["added"], 0)
            self.assertEqual(result["events"][0]["uuid"], item["uuid"])
            self.assertEqual(len(read_events(path)), 1)

    def test_skill_and_compact_feed(self):
        self.open_file("live.json")
        skill = self.client.get("/api/agent/skill")
        self.assertEqual(skill.status_code, 200)
        self.assertIn("universal-history-entry", skill.text)
        with self.client.websocket_connect("/ws?index=true") as ws:
            self.assertEqual(ws.receive_json()["type"], "hello")
            self.submit(self.entry, preview=True)
            result = self.submit(self.entry)
            message = ws.receive_json()
            self.assertEqual(message["event"]["uuid"], result.json()["events"][0]["uuid"])
            self.assertNotIn("labels", message["event"])

    def test_append_preserves_existing_his_bytes(self):
        path = self.open_file("keep.his")
        self.submit(self.entry)
        before = path.read_bytes()
        result = self.submit({"title": "Second", "time": "公元前221年"})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(path.read_bytes().startswith(before))
        self.assertEqual(len(read_events(path)), 2)

    def test_agent_search_pages_and_date_bounds(self):
        self.open_file("search.json")
        result = self.submit(self.entry, {"title": "Earlier", "time": "300 BC",
                                          "labels": {"people": ["A"]}})
        self.assertEqual(result.status_code, 200, result.text)
        url = "/api/agent/search"
        data = self.client.get(url, params={"q": "a", "limit": 1}).json()
        self.assertEqual((data["total"], data["next_offset"]), (2, 1))
        self.assertEqual(data["items"][0]["start"], "300-01-01 BC")
        self.assertNotIn("labels", data["items"][0])
        data = self.client.get(url, params={"start": "2000-01-01", "source": self.source}).json()
        self.assertEqual([item["abstract"] for item in data["items"]], ["First"])
        self.assertEqual(self.client.get(url, params={"start": "2100-01-01",
                                                       "end": "2000-01-01"}).status_code, 422)
        self.assertEqual(self.client.get(url, params={"source": "unknown"}).status_code, 404)
        self.assertEqual(self.client.get(url, params={"limit": 101}).status_code, 422)

    def test_command_is_discoverable(self):
        schema = self.client.get("/api/schema").json()["agent"]
        command = self.client.get(schema["cli"])
        self.assertEqual(command.status_code, 200)
        self.assertEqual(command.text, (Path(__file__).resolve().parents[1] / "SKILL" /
                         "universal-history-entry/scripts/uh.py").read_text(encoding="utf-8"))

    def test_agent_cannot_create_unbound_source(self):
        self.source = "unknown"
        self.assertEqual(self.submit(self.entry).status_code, 404)
