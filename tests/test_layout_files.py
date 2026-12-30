from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fastapi.testclient import TestClient

from universal_history.service.agent_api import create_app


class LayoutFileTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.client = TestClient(create_app(library_dir=self.root))
        self.addCleanup(self.client.close)
        self.raw = b"events: [{id: a, time: '1368/1644'}, {id: b, time: '1500/1550'}]"
        result = self.client.post("/api/files/import?name=dynasty.yaml", content=self.raw)
        self.query = {"source":result.json()["sources"][0]}
        self.data = {"version":1, "tracks":[{"name":"main", "events":["a"]}, {"events":["b"]}]}
        self.path = self.root / "dynasty.yaml.layout.yaml"

    def test_sidecar_and_conflict(self):
        def write(**options):
            return self.client.put("/api/layout", params={**self.query, **options}, json=self.data)
        first = write()
        self.assertEqual(first.status_code, 200, first.text)
        self.assertTrue(self.path.exists())
        self.assertEqual(write(name="分期").status_code, 200)
        snapshot = self.client.get("/api/layout", params=self.query).json()
        self.assertEqual(snapshot["layout"]["tracks"][0]["name"], "main")
        self.assertEqual(snapshot["names"], ["分期"])
        self.assertEqual(len(self.client.get("/api/files").json()["files"]), 1)
        modified = self.path.read_bytes().replace(b"main", b"external")
        self.path.write_bytes(modified)
        self.assertEqual(write(revision=first.json()["revision"]).status_code, 409)
        self.assertEqual(self.path.read_bytes(), modified)
        self.assertEqual((self.root / "dynasty.yaml").read_bytes(), self.raw)
        self.assertEqual(self.client.get("/api/layout", params={**self.query, "name":"分期"}).json()
                         ["layout"]["tracks"][0]["name"], "main")

    def test_validation(self):
        for name in ("../other", "D:/x", "a.b", "a\\b", " ", "x"*65):
            result = self.client.put("/api/layout", params={**self.query, "name":name}, json=self.data)
            self.assertEqual(result.status_code, 422)
        self.assertEqual(self.client.get("/api/layout?source=unknown").status_code, 404)
        self.assertEqual(self.client.post("/api/files/import?name=a.layout.yaml", content=b"").status_code, 400)
        self.data["tracks"][1]["events"] = [{"id":"a"}]
        self.assertEqual(self.client.put("/api/layout", params=self.query, json=self.data).status_code, 422)
        self.assertFalse(self.path.exists())
        self.path.write_bytes(b"version: 1\ntracks: []\ntracks: []")
        self.assertEqual(self.client.get("/api/layout", params=self.query).status_code, 422)
