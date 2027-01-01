import csv
from pathlib import Path
from unittest import TestCase

from universal_history.adapters.yaml_adapter import load_yaml, yaml_bytes
from universal_history.adapters.layout_adapter import read_layout
from universal_history.chrono.projection import project
from universal_history.service.file_library import AllowedFileLibrary

ROOT = Path(__file__).resolve().parents[1] / "depot"
WORLD = "世界史/近现代史/"
TOPICS = "世界史/跨国专题/"


class TestDepot(TestCase):
    @classmethod
    def setUpClass(cls):
        library = AllowedFileLibrary([ROOT])
        cls.files = {f.relative_path: load_yaml(library.resolve(f.id)) for f in library.list_files()}
        cls.records = {e.uuid: e for events in cls.files.values() for e in events}

    def test_inventory(self):
        with (ROOT / "迁移索引.csv").open(encoding="utf8") as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual(len({r["原UUID"] for r in rows}), 731)
        self.assertEqual(len(self.records), sum(map(len, self.files.values())))
        migrated = {r["UUID"] for r in rows}
        self.assertEqual(len(migrated), 727)
        for r in rows:
            event = self.records[r["UUID"]]
            self.assertEqual(Path(event.source), ROOT / r["新文件"])
            if event.uuid != r["原UUID"]:
                self.assertIn(r["原UUID"], event.all_tags("legacy_ids"))
        covid = self.files["专题史/公共卫生史/COVID-19疫情.yaml"]
        self.assertEqual({e.uuid for e in covid if e.first_tag("legacy_time")},
                         {e.uuid for e in covid} & migrated)
        self.assertEqual(len({e.uuid for e in covid} & migrated), 10)
        self.assertTrue(all(e.title() for e in self.records.values()))

    def test_covid_chronology(self):
        folder = "专题史/公共卫生史/"
        events = self.files[folder + "COVID-19疫情.yaml"]
        by_code = {e.first_tag("code"): e for e in events}
        self.assertEqual(len(by_code), len(events))
        with (ROOT / folder / "COVID-19来源登记.csv").open(encoding="utf-8-sig") as stream:
            sources = {r["资料链接"]: set(r["关联编号"].split()) for r in csv.DictReader(stream)}
        citations = {}
        for code, event in by_code.items():
            self.assertTrue(code and event.has_time() and event.brief(), code)
            self.assertTrue(event.first_tag("time_basis") and event.all_tags("references"), code)
            for url in event.all_tags("references"):
                citations.setdefault(url, set()).add(code)
            for uid in event.all_tags("part_of"):
                parent = self.records[uid]
                self.assertLessEqual(parent.since, event.since, code)
                self.assertLessEqual(event.until, parent.until, code)
        self.assertEqual(sources, citations)
        self.assertEqual(by_code["WH01"].time_text(), "2019年12月")
        self.assertLess(by_code["WH41"].since, by_code["WH12"].since)
        self.assertLess(by_code["DP04"].since, by_code["DP06"].since)
        self.assertEqual(by_code["DP01"].until, by_code["DP15"].until)
        for code, linked in (("CN21", "N65"), ("EX19", "US52")):
            self.assertIn(linked, [self.records[u].first_tag("code")
                                   for u in by_code[code].all_tags("related_events")])

    def test_roundtrip_and_links(self):
        for name, events in self.files.items():
            path = ROOT / name
            yaml_bytes(path.read_bytes(), path, events)
            for event in events:
                for label in ("related_events", "person_ids", "part_of"):
                    for uid in event.all_tags(label):
                        self.assertIn(uid, self.records)
            layout = path.with_name(path.name + ".layout.yaml")
            if layout.exists():
                ids = {e.uuid for e in events}
                for track in read_layout(layout)[0].tracks:
                    for item in track.events:
                        self.assertIn(item if isinstance(item, str) else item.id, ids)

    def test_dynasty_files(self):
        self.assertIn("中国史/历代脉络/中国朝代表.yaml", self.files)
        self.assertNotIn("中国史/历代脉络/历代转折.yaml", self.files)
        for path, records in self.files.items():
            if path.startswith("中国史/历代史/"):
                self.assertRegex(Path(path).name, r"^[0-9]{2}-.+-(事件|人物)\.yaml$")
                kind = "person" if path.endswith("-人物.yaml") else "event"
                self.assertEqual({e.first_tag("kind") for e in records}, {kind})

    def test_china_reading_paths(self):
        by_code = {}
        for name, events in self.files.items():
            if name != "中国史/历代脉络/并行政权.yaml" and not name.startswith("中国史/近现代史/"):
                continue
            for event in events:
                code = event.first_tag("code")
                self.assertTrue(code and event.has_time() and event.first_tag("brief"), name)
                self.assertNotIn(code, by_code)
                by_code[code] = event
                self.assertLessEqual(event.since, event.until)
                self.assertTrue(event.all_tags("references"), code)
                for parent_id in event.all_tags("part_of"):
                    parent = self.records[parent_id]
                    self.assertLessEqual(parent.since, event.since, code)
                    self.assertLessEqual(event.until, parent.until, code)

        def visit(uid, path):
            self.assertNotIn(uid, path)
            for parent_id in self.records[uid].all_tags("part_of"):
                visit(parent_id, path | {uid})

        for event in by_code.values():
            visit(event.uuid, set())
        for code in ("D24", "R30", "N23", "W05", "W26"):
            self.assertIn(code, by_code)
        self.assertIn(by_code["N23"].uuid, by_code["W22"].all_tags("related_events"))
        self.assertEqual([self.records[u].title() for u in by_code["W05"].all_tags("part_of")],
                         ["朝鲜战争"])

    def test_modern_world_events(self):
        by_code = {}
        for path, events in self.files.items():
            if not path.startswith((WORLD, TOPICS)) or not path.endswith("事件.yaml"):
                continue
            if path.startswith(WORLD):
                self.assertIn(path.replace("事件.yaml", "人物.yaml"), self.files)
            self.assertTrue(events, path)
            prefix = events[0].first_tag("code")[:2]
            for event in events:
                code = event.first_tag("code")
                self.assertRegex(code, "^" + prefix + r"[0-9]+$")
                self.assertNotIn(code, by_code)
                by_code[code] = event
                self.assertEqual(event.first_tag("kind"), "event")
                self.assertTrue(event.has_time(), code)
                self.assertTrue(event.brief() and event.all_tags("references"), code)
                self.assertLessEqual(event.since, event.until, code)
                for uid in event.all_tags("part_of"):
                    parent = self.records[uid]
                    self.assertLessEqual(parent.since, event.since, code)
                    self.assertLessEqual(event.until, parent.until, code)
                    self.assertNotEqual((parent.since, parent.until), (event.since, event.until), code)

        for code, target in [("RU14", "SU01"), ("SU36", "RF02"), ("JP25", "US27"),
                             ("JP14", "RU10"), ("US60", "N29"), ("JP51", "Q109")]:
            related = by_code[code].all_tags("related_events")
            self.assertIn(target, [self.records[u].first_tag("code") for u in related])
        self.assertIn(by_code["DE06"].uuid, by_code["FR12"].all_tags("related_events"))
        self.assertEqual(by_code["KR20"].until.year, 2025)
        self.assertEqual(by_code["KR21"].since.year, 2025)
        self.assertEqual(by_code["SU01"].since.month, 11)
        self.assertEqual(by_code["RU14"].since.month, 3)

    def test_modern_people_and_event_ownership(self):
        folder = "中国史/近现代史/"
        people = list(self.files[folder + "近现代人物.yaml"])
        for country, names in {"美国": {"尼克松", "魏特琳", "佩洛西"}, "苏联": {"柯西金", "戈尔巴乔夫"},
                               "日本": {"田中角荣"}, "德国": {"拉贝"}}.items():
            filename = "俄罗斯/苏联人物.yaml" if country == "苏联" else f"{country}/{country}近现代人物.yaml"
            records = self.files[WORLD + filename]
            self.assertTrue(names.issubset({p.title() for p in records}))
            self.assertFalse(names.intersection(p.title() for p in people))
        for path, records in self.files.items():
            if path.startswith(WORLD) and path.endswith("人物.yaml"):
                self.assertTrue(records)
                for person in records:
                    self.assertEqual(person.first_tag("kind"), "person")
                    self.assertTrue(person.has_time() and person.brief() and person.all_tags("references"))
                people.extend(records)
        self.assertTrue(people)
        modern = {p.uuid for p in people}
        qing = {p.title() for p in self.files["中国史/历代史/11-清朝-人物.yaml"]}
        self.assertFalse(qing.intersection(p.title() for p in people))
        links = set()
        paths = [folder + name + ".yaml" for name in ("建国前", "建国后", "建国后战争与冲突")]
        paths.extend(p for p in self.files if p.startswith((WORLD, TOPICS)) and p.endswith("事件.yaml"))
        for path in paths:
            for event in self.files[path]:
                ids = event.all_tags("person_ids")
                self.assertEqual(len(ids), len(set(ids)))
                if ids or path.startswith(folder):
                    self.assertEqual(event.all_tags("people"), [self.records[u].title() for u in ids])
                for uid in ids:
                    person = self.records[uid]
                    self.assertEqual(person.first_tag("kind"), "person")
                    self.assertIn(event.uuid, person.all_tags("related_events"))
                    self.assertLessEqual(person.since.year, event.until.year)
                    if person.first_tag("time_basis") == "生卒年":
                        self.assertLessEqual(event.since.year, person.until.year)
                    if uid in modern:
                        links.add((uid, event.uuid))
        for person in people:
            self.assertTrue(person.all_tags("related_events"))
            self.assertIn(person.first_tag("time_basis"), ("出生年", "生卒年"))
        self.assertEqual(links, {(p.uuid, u) for p in people for u in p.all_tags("related_events")})

    def test_world_record_ownership(self):
        expected = {
            "威廉一世": WORLD + "德国/德国近现代人物.yaml",
            "巴黎公社": WORLD + "法国/法国近现代事件.yaml",
            "启蒙运动": TOPICS + "欧洲思想文化事件.yaml",
            "戈尔巴乔夫": WORLD + "俄罗斯/苏联人物.yaml",
            "叶利钦": WORLD + "俄罗斯/俄罗斯联邦人物.yaml",
            "彼得一世": WORLD + "俄罗斯/帝俄近代人物.yaml",
            "第一次世界大战": TOPICS + "世界大战与国际秩序事件.yaml",
            "朝鲜战争": WORLD + "朝鲜半岛/朝鲜半岛近现代事件.yaml",
        }
        for title, path in expected.items():
            self.assertEqual([p for p, items in self.files.items() for e in items if e.title() == title], [path])

    def test_centuries(self):
        self.assertGreater(sum(e.since is not None and e.since.year <= 0
                               for e in self.records.values()), 50)
        for raw, years in [("约前11世纪", (-1099, -1000)), ("11世纪", (1001, 1100)),
                           ("公元前1700000年-公元前21世纪", (-1699999, -2000))]:
            self.assertEqual(tuple(d.year for d in project(raw).bounds()), years)
        for event in self.files["中国史/历代史/01-商周-事件.yaml"]:
            self.assertLess(event.until.year, 0)
