from pathlib import Path
import tempfile
import unittest

from fastapi.testclient import TestClient

from universal_history.service.agent_api import create_app
from universal_history.service.file_library import AllowedFileLibrary


class FileOwnershipTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.client = TestClient(create_app(file_library=AllowedFileLibrary([self.root]),
                                            library_dir=self.root))

    def upload(self, name, data=b""):
        return self.client.post("/api/files/import", params={"name": name}, content=data)

    def test_empty_file_can_receive_first_event_and_keep_last_target(self):
        source = self.upload("first.his").json()["sources"][0]
        self.upload("other.json")
        result = self.client.post("/api/events?persist=true", json={
            "source": source, "labels": {"title": ["Title"], "event": ["Body"]}})
        self.assertEqual(result.status_code, 201, result.text)
        uid = result.json()["uuid"]
        self.assertIn("Title", (self.root / "first.his").read_text())
        self.assertNotIn("Title", (self.root / "other.json").read_text())
        url = "/api/events/" + uid
        self.assertNotIn("event", self.client.get(url + "?summary=true").json()["labels"])
        self.assertEqual(self.client.get(url).json()["labels"]["event"], ["Body"])
        self.assertEqual(self.client.delete(url + "?persist=true").status_code, 204)
        self.assertIn(source, [item["source"] for item in self.client.get("/api/sources").json()])
        self.assertEqual((self.root / "first.his").read_text(), "")

    def test_reject_collision_or_invalid_import_without_replacing_files(self):
        data = b'[{"uuid":"one","source":"panel","labels":{"title":["A"]}}]'
        self.assertEqual(self.upload("a.json", data).status_code, 200)
        self.assertEqual(self.upload("a.json").status_code, 409)
        self.assertEqual(self.upload("b.json", data).status_code, 409)
        self.assertEqual(self.upload("../escape.his").status_code, 400)
        self.assertEqual(self.upload("broken.json", b"oops").status_code, 400)
        self.assertEqual(list(self.root.iterdir()), [self.root / "a.json"])
        self.assertEqual((self.root / "a.json").read_bytes(), data)

    def test_reopen_keeps_metadata_separate_from_content(self):
        self.upload("data.json", b'[{"uuid":"one","labels":{"title":["T"],"brief":["B"],'
                    b'"event":["Body"],"author":["Writer"]}}]')
        other = TestClient(create_app(library_dir=self.root))
        file_id = other.get("/api/files").json()["files"][0]["id"]
        response = other.post("/api/files/load", json={"file_id": file_id})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("labels", other.get("/api/events").json()[0])
        summary = other.get("/api/events/one?summary=true").json()
        self.assertEqual(summary["labels"], {"title": ["T"]})
        self.assertEqual(other.get("/api/events/one").json()["labels"]["author"], ["Writer"])
        self.assertEqual(other.get("/api/sources").json()[0]["path"], str(self.root / "data.json"))

    def test_save_conflict_and_cross_file_edit_leave_model_unchanged(self):
        self.upload("a.json", b'[{"uuid":"one","source":"panel","labels":{"title":["A"]}}]')
        other = self.upload("b.his").json()["sources"][0]
        event = self.client.get("/api/events/one").json()
        moved = dict(event, source=other)
        self.assertEqual(self.client.post("/api/events", json=moved).status_code, 409)
        (self.root / "a.json").write_text("external")
        edited = dict(event, labels={"title": ["B"]})
        self.assertEqual(self.client.post("/api/events?persist=true", json=edited).status_code, 409)
        self.assertEqual(self.client.get("/api/events/one").json(), event)
        self.assertEqual((self.root / "a.json").read_text(), "external")
