"""Run the distributable CLI against a real, isolated loopback workspace."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

import uvicorn

from universal_history.service.agent_api import create_app


CLI = Path(__file__).resolve().parents[1] / "SKILL/universal-history-entry/scripts/uh.py"


class AgentCommandTests(unittest.TestCase):
    def test_agent_workflow(self):
        with tempfile.TemporaryDirectory() as folder, socket.socket() as sock:
            root = Path(folder).resolve()
            (root / "existing.his").write_bytes(b"")
            server = uvicorn.Server(uvicorn.Config(create_app(library_dir=root), log_level="error"))
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            url = f"http://127.0.0.1:{sock.getsockname()[1]}"
            worker = threading.Thread(target=asyncio.run, args=(server.serve(sockets=[sock]),),
                                      daemon=True)
            worker.start()

            def cli(*args, data=None, fail=False):
                result = subprocess.run([sys.executable, "-B", str(CLI), "--url", url, *args],
                                        cwd=root, capture_output=True, timeout=15,
                                        input=data, encoding="utf-8")
                self.assertEqual(result.returncode, int(fail), result.stderr)
                return json.loads(result.stderr if fail else result.stdout)

            try:
                catalog = cli("files")
                key = catalog["files"][0]["id"]
                self.assertEqual(cli("open", key)["event_count"], 0)
                self.assertIn("error", cli("open", key, fail=True))
                name = "测试 录入.json"
                source = cli("create", name)["sources"][0]
                self.assertEqual(len(cli("sources")), 2)
                args = ["add", "--source", name, "--title", "记录一", "--time", "300 BC",
                        "--label", "people=甲", "--label", "people=乙", "--label", "event=测试正文"]
                self.assertTrue(cli(*args)["dry_run"])
                self.assertEqual(cli("search")["total"], 0)
                result = cli(*args, "--commit")
                self.assertEqual(result["added"], 1)
                self.assertEqual(result["source"], source)
                event = cli("get", result["events"][0]["uuid"])
                self.assertEqual(event["labels"]["people"], ["甲", "乙"])
                self.assertEqual(cli(*args, "--commit")["added"], 0)
                records = json.dumps([{"title": "记录二", "time": "2001-01-01"}])
                batch = ["batch", "--source", name, "-"]
                self.assertTrue(cli(*batch, data=records)["dry_run"])
                self.assertEqual(cli(*batch, "--commit", data=records)["added"], 1)
                self.assertEqual(cli("search", "记录", "--source", name)["total"], 2)
                self.assertEqual(cli("search", "--start", "2001", "--end", "2001", "--certain-only")["total"], 1)
                self.assertEqual(cli("time", "[1911,1919]")["temporal"]["status"], "choice")
                note = ["add", "--source", name, "--markdown", "-", "--commit"]
                self.assertEqual(cli(*note, data="# Heading\n\n**Text**")["added"], 1)
                self.assertEqual(cli("search", "Heading", "--undated")["total"], 1)
                self.assertIn("error", cli("batch", "--source", name, "-", data="{}", fail=True))
                self.assertIn("error", cli("search", "--source", "missing", fail=True))
                self.assertEqual((root / "existing.his").read_bytes(), b"")
            finally:
                server.should_exit = True
                worker.join(timeout=5)
