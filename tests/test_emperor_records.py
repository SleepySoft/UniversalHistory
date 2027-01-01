from pathlib import Path
from unittest import TestCase

from universal_history.adapters.yaml_adapter import load_yaml

FOLDER = Path(__file__).resolve().parents[1] / "depot/中国史/皇帝"


class TestEmperorRecords(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files = {
            p.name: load_yaml(p)
            for p in sorted(FOLDER.glob("*.yaml"))
            if not p.name.endswith(".layout.yaml")
        }
        cls.events = [e for events in cls.files.values() for e in events]
        cls.by_code = {e.first_tag("code"): e for e in cls.events}

    def test_counts_and_codes(self):
        self.assertEqual(len(self.files), 7)
        main = [e for e in self.events if e.first_tag("code").startswith("CE")]
        appendix = [e for e in self.events if e.first_tag("code").startswith("CX")]
        self.assertEqual(len(main), 350)
        self.assertEqual(len(appendix), 85)
        self.assertEqual(len(self.by_code), len(self.events))
        self.assertEqual({e.first_tag("code") for e in main}, {f"CE{i:03d}" for i in range(1, 351)})
        self.assertEqual({e.first_tag("code") for e in appendix}, {f"CX{i:03d}" for i in range(1, 86)})

    def test_required_fields(self):
        all_ids = {e.uuid for e in self.events}
        for event in self.events:
            code = event.first_tag("code")
            self.assertTrue(event.has_time(), code)
            self.assertTrue(event.brief(), code)
            self.assertTrue(event.all_tags("location"), code)
            self.assertTrue(event.all_tags("references"), code)
            self.assertEqual(event.first_tag("kind"), "person")
            self.assertEqual(event.first_tag("time_basis") in {"在位时间", "生卒年"}, True, code)
            self.assertTrue(event.first_tag("regime") and event.first_tag("group"), code)
            for uid in event.all_tags("related_events"):
                self.assertIn(uid, all_ids, code)

    def test_split_regimes_parallel(self):
        expected = {
            "曹魏": 5, "蜀汉": 2, "孙吴": 4, "北魏": 15, "东魏": 1, "西魏": 3,
            "北齐": 8, "北周": 5, "后梁": 3, "后唐": 4, "后晋": 2, "后汉": 2,
            "北汉": 4, "后周": 3, "辽": 9, "西辽": 6, "北宋": 9, "南宋": 9,
            "西夏": 10, "金": 10, "大理": 14, "后大理": 8,
        }
        for event in self.events:
            if not event.first_tag("code").startswith("CE"):
                continue
            regime = event.first_tag("regime")
            if regime in expected:
                expected[regime] -= 1
        self.assertEqual([k for k, v in expected.items() if v], [])

    def test_multiple_reigns_recorded(self):
        for name in ("李显", "李旦", "李晔", "朱祁镇"):
            event = next(e for e in self.events if e.title() == name)
            self.assertEqual(len(event.all_tags("reign_periods")), 2, name)
