from importlib import import_module
import csv
from pathlib import Path
import unittest

from universal_history.adapters.json_adapter import JsonFileAdapter

walk = import_module("SKILL.history-research.scripts.walk")


class ResearchTests(unittest.TestCase):
    def test_scoped_links(self):
        reader = walk.Reader("https://zh.wikipedia.org/wiki/A")
        reader.feed('<a href="./B#x">b</a><a href="/wiki/B">b</a>'
                    '<a href="//other.test/wiki/C">c</a><a href="/wiki/A?a">x</a>'
                    '<a href="/wiki/File%3Ax">ignore</a>')
        self.assertEqual(reader.links, {"B"})

    def test_queue_cycle_diamond_and_alias(self):
        graph = {"A": ["B", "C", "D", "outside"], "B": ["A", "E"],
                 "C": ["E"], "E": ["A", "F"], "F": []}
        calls = []

        def fetch(name):
            calls.append(name)
            return dict(canonical="D" if name in ("B", "C") else name, links=graph[name])

        rows = list(walk.walk("A", set("ABCDEF"), 2, 8, fetch))
        self.assertEqual(calls, list("ABCE"))
        self.assertEqual([r["title"] for r in rows], list("ABE"))
        self.assertEqual(rows[-1]["parent"], "B")
        self.assertEqual(len(list(walk.walk("A", set("ABCDEF"), 2, 1, fetch))), 1)

    def test_ming_sample(self):
        folder = Path(__file__).resolve().parents[1] / "examples" / "ming"
        with (folder / "sources.csv").open(encoding="utf-8") as file:
            sources = list(csv.DictReader(file))
        self.assertEqual(len(sources), len({s["canonical"] for s in sources}))
        urls = {s["url"] for s in sources}
        records = {}
        for file in folder.glob("*.json"):
            for event in JsonFileAdapter().load_file(str(file)):
                self.assertEqual(file.name, event.source)
                self.assertNotIn(event.uuid, records)
                self.assertTrue(urls.intersection(event.labels["references"]))
                records[event.uuid] = event
        self.assertEqual(len(records), 50)
        self.assertEqual(sum(not e.has_time() for e in records.values()), 4)
        for event in records.values():
            for target in event.all_tags("related_events"):
                self.assertIn(target, records)
            for target in event.to_index().part_of:
                parent = records[target]
                self.assertTrue(parent.is_period_event())
                self.assertLessEqual(parent.since.value, event.since.value)
                self.assertLessEqual(event.until.value, parent.until.value)
                self.assertFalse(parent.all_tags("part_of"))
