from importlib import import_module
import csv
from pathlib import Path
import unittest

from universal_history.adapters.yaml_adapter import load_yaml
from universal_history.models.event import Workspace

walk = import_module("SKILL.history-research.scripts.walk")


class ResearchTests(unittest.TestCase):
    def test_qing_sources_and_relationships(self):
        folder = Path(__file__).resolve().parents[1] / "depot/中国史/清朝"
        self.assertTrue(folder.is_dir())
        with (folder / "sources.csv").open(encoding="utf-8") as file:
            sources = {row["url"]: row["records"].split() for row in csv.DictReader(file)}
        workspace = Workspace()
        ids, codes = set(), set()
        for filename, kind in (("11-清朝-事件.yaml", "event"), ("11-清朝-人物.yaml", "person")):
            records = load_yaml(folder.parent / "历代史" / filename)
            self.assertTrue(records)
            for record in records:
                self.assertEqual((Path(record.source).name, record.first_tag("kind")), (filename, kind))
                code = record.first_tag("code")
                self.assertNotIn(code, codes)
                self.assertNotIn(record.uuid, ids)
                ids.add(record.uuid)
                codes.add(code)
                self.assertTrue(record.all_tags("references"))
                for url in record.all_tags("references"):
                    self.assertIn(code, sources[url])
                self.assertTrue(record.first_tag("brief"))
            workspace.load_events(records)

        self.assertEqual(len(workspace.events()), len(ids))
        republic = {e.uuid: e for e in load_yaml(folder.parent / "近现代史/建国前.yaml")}
        for event in workspace.events():
            self.assertEqual(event.temporal.status, "resolved", event.title())
            self.assertLessEqual(event.since.value, event.until.value)
            for target in event.all_tags("related_events"):
                if target in republic:
                    self.assertEqual(event.first_tag("kind"), "person")
                    self.assertIn(event.uuid, republic[target].all_tags("person_ids"))
                    continue
                self.assertIn(target, ids)
                self.assertNotEqual(target, event.uuid)
            if event.first_tag("kind") == "person":
                self.assertTrue(event.all_tags("related_events"))
                continue
            self.assertIn(event.first_tag("importance"), ["主要", "次主要"])
            linked = [workspace.get_by_uuid(uid) for uid in event.all_tags("person_ids")]
            self.assertEqual([person.title() for person in linked], event.all_tags("people"))
            for person in linked:
                self.assertIn(event.uuid, person.all_tags("related_events"))
                # A death recorded to the year includes the whole year.
                self.assertLess(person.since.value, event.temporal.parts[0].stop, event.title())
                self.assertLess(event.since.value, person.temporal.parts[0].stop, event.title())
            pending = [(event, {event.uuid})]
            while pending:
                node, seen = pending.pop()
                for parent_id in node.to_index().part_of:
                    self.assertNotIn(parent_id, seen)
                    parent = workspace.get_by_uuid(parent_id)
                    self.assertTrue(parent.is_period_event(), parent.title())
                    self.assertLessEqual(parent.since.value, node.since.value, node.title())
                    self.assertLessEqual(node.temporal.parts[0].stop,
                                         parent.temporal.parts[0].stop, node.title())
                    pending.append((parent, seen | {parent_id}))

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
        folder = Path(__file__).resolve().parents[1] / "depot/中国史/明朝"
        with (folder / "sources.csv").open(encoding="utf-8") as file:
            sources = list(csv.DictReader(file))
        self.assertEqual(len(sources), len({s["canonical"] for s in sources}))
        urls = {s["url"] for s in sources}
        records = {}
        for file in [*(folder.parent / "历代史").glob("10-明朝-*.yaml"), folder.parent / "实体资料/历史地名.yaml"]:
            if file.name.endswith(".layout.yaml"):
                continue
            for event in load_yaml(file):
                self.assertEqual(file, Path(event.source))
                self.assertNotIn(event.uuid, records)
                self.assertTrue(urls.intersection(event.labels["references"]))
                records[event.uuid] = event
        self.assertEqual(len(records), 50)
        self.assertEqual(sum(not e.has_time() for e in records.values()), 4)
        self.assertEqual(sum(e.to_index().kind == "place" for e in records.values()), 4)
        for event in records.values():
            for target in event.all_tags("related_events"):
                self.assertIn(target, records)
            for target in event.to_index().part_of:
                parent = records[target]
                self.assertTrue(parent.is_period_event())
                self.assertLessEqual(parent.since.value, event.since.value)
                self.assertLessEqual(event.until.value, parent.until.value)
                self.assertFalse(parent.all_tags("part_of"))
