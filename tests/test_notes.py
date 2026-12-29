import io
import json
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from universal_history.service.agent_api import create_app


class NoteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(create_app())

    def test_markdown_is_inert(self):
        text = "**Bold** <script>alert(1)</script> [bad](javascript:alert) ![x](https://example.org)"
        html = self.client.post("/api/markdown", json={"text": text}).json()["html"]
        self.assertIn("<strong>Bold</strong>", html)
        for tag in ("<script", "<img", "href=\"javascript"):
            self.assertNotIn(tag, html)

    @patch.dict("os.environ", {"UH_AI_URL": "", "UH_AI_MODEL": ""})
    def test_no_implicit_provider(self):
        url = "/api/agent/analyze"
        self.assertEqual(self.client.post(url, json={"text": "note"}).status_code, 503)
        blocked = self.client.post(url, json={"text": "note"}, headers={"Origin": "https://other.test"})
        self.assertEqual(blocked.status_code, 403)

    @patch.dict("os.environ", {"UH_AI_URL": "http://localhost/mock", "UH_AI_MODEL": "mock"})
    @patch("universal_history.service.notes.urlopen")
    def test_evidence(self, send):
        for place, code in [("Rome", 200), ("Paris", 502)]:
            data = {"fragments": [{"quote": "in Rome", "places": [place], "action": "Arrival"}]}
            response = {"choices": [{"message": {"content": json.dumps(data)}}]}
            send.return_value = io.BytesIO(json.dumps(response).encode())
            result = self.client.post("/api/agent/analyze", json={"text": "Arrived in Rome"})
            self.assertEqual(result.status_code, code, result.text)
