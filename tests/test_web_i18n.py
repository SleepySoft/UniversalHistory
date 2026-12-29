"""Translation checks that do not need a running browser."""
import json
from pathlib import Path
import re
import unittest


WEB = Path(__file__).resolve().parents[1] / "universal_history/service/web"


class LanguagePackTests(unittest.TestCase):
    def test_chinese_messages(self):
        pack = (WEB / "zh-CN.js").read_text(encoding="utf-8")
        messages = json.loads(pack[pack.index("{"):pack.rindex("}") + 1])
        for key, value in messages.items():
            with self.subTest(key=key):
                self.assertTrue(value.strip())
                self.assertCountEqual(re.findall(r"{\w+}", key), re.findall(r"{\w+}", value))
        for file in [WEB / "index.html", *WEB.glob("*.js")]:
            source = file.read_text(encoding="utf-8")
            for literal in re.findall(r'\btr\(("(?:[^"\\]|\\.)*")', source):
                self.assertIn(json.loads(literal), messages, file.name)
