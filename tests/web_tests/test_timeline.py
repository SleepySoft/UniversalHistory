"""Browser regression checks. See README for the optional Playwright dependency."""
from __future__ import annotations

import asyncio
import os
import socket
import threading
import tempfile
from pathlib import Path
import unittest

import uvicorn
from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright

from experiments.web_stress.instrument import instrument_timeline
from universal_history import Event, JDNTimestamp, Workspace
from universal_history.service.__main__ import _WEB_DIR
from universal_history.service.agent_api import create_app
from universal_history.service.file_library import AllowedFileLibrary


class TimelineTest(unittest.TestCase):
    def test_merged_file_ownership(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for key in ("a", "b", "c"):
                (root / f"{key}.yaml").write_text(
                    f"events: [{{id: {key}, title: {key}, time: '1900/1910'}}]", encoding="utf8")
            app = create_app(library_dir=root, file_library=AllowedFileLibrary([root]))
            self.run_browser(app, lambda page: self.check_merged_files(page, root), locale="zh-CN")

    def check_merged_files(self, page, root):
        page.click("#toolbar [data-action=files]")
        page.wait_for_selector("#file-list .file-item")
        self.assertFalse(page.is_visible("#file-batch"))
        for key in "abc":
            page.fill("#file-query", key + ".yaml")
            page.locator(".file-item:visible input").check()
        page.click("#load-merged")
        page.wait_for_function("threads.length === 1 && threads[0].group?.members.length === 3")
        layout = page.evaluate("timeline.exportLayout(threads[0].source)")
        page.reload()
        page.wait_for_function("threads.length === 1 && threads[0].events.length === 3")
        self.assertEqual(page.evaluate("timeline.exportLayout(threads[0].source)"), layout)
        self.assertEqual(page.evaluate("timeline.getThreads().length"), 1)
        page.evaluate("openEditorForNew(threadGroups.destination(threads[0]), '', threads[0].group)")
        self.assertEqual(page.input_value("#ed-source"), "")
        self.assertEqual(page.locator("#ed-source option").count(), 4)
        page.click("#ed-close")
        original = (root / "a.yaml").read_bytes()
        b = str(root / "b.yaml")
        page.evaluate("showEvent('b', true)")
        self.assertEqual(page.input_value("#ed-source"), b)
        self.assertTrue(page.is_disabled("#ed-source"))
        page.fill("#ed-title", "Revised")
        page.click("#ed-apply")
        page.wait_for_selector("#page-details h3")
        self.assertIn("Revised", (root / "b.yaml").read_text())
        page.click("#ed-close")
        page.evaluate("openQuickEntry(threads[0], '1920')")
        self.assertEqual(page.input_value("#quick-source"), "")
        page.fill("#quick-title", "Added")
        page.click("#quick-apply")
        self.assertTrue(page.inner_text("#quick-error"))
        page.select_option("#quick-source", b)
        page.click("#quick-apply")
        page.wait_for_function("threads[0].events.length === 4")
        self.assertIn("Added", (root / "b.yaml").read_text())
        page.wait_for_selector("#page-details h3")
        page.click("#ed-close")
        page.click("#toolbar [data-action=threads]")
        page.select_option("#merge-default", b)
        page.locator("#thread-dialog .dialog-footer button").click()
        page.reload()
        page.wait_for_function("threads[0]?.group?.destination")
        page.evaluate("openQuickEntry(threads[0], '1930')")
        self.assertEqual(page.input_value("#quick-source"), b)
        page.locator("#quick-dialog .dialog-footer [data-close]").click()
        self.assertTrue(page.request.delete(page.url+"api/events/b?persist=true").ok)
        page.wait_for_function("threads[0].events.length === 3 && !threads[0].events.some(e => e.uuid === 'b')")
        self.assertEqual((root / "a.yaml").read_bytes(), original)
        page.click("#toolbar [data-action=threads]")
        page.click("#thread-split")
        self.assertEqual(page.evaluate("threads.length"), 3)
        self.assertEqual(page.evaluate("timeline.getThreads().length"), 3)
        page.locator(".thread-item input").first.check()
        page.locator(".thread-item input").last.check()
        page.click("#thread-merge")
        self.assertEqual(page.evaluate("threads.length"), 2)
        self.assertEqual(page.evaluate("new Set(threads.flatMap(t=>t.events.map(e=>e.uuid))).size"), 3)

    def test_place_records_without_thread(self):
        from universal_history.service.__main__ import build_workspace
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            events, places = root / "events.yaml", root / "places.yaml"
            events.write_text("events: [{id: e, title: Capital, time: '1421', places: [北京]}]", encoding="utf8")
            places.write_text("events: [{id: p, title: 北京, brief: City, places: [北京], "
                              "related_events: [e], labels: {kind: [place]}}]", encoding="utf8")
            ws, _ = build_workspace([str(events)])
            self.run_browser(create_app(ws, file_library=AllowedFileLibrary([root])),
                             self.check_place_records, instrument=False)
            self.assertFalse((root / "places.yaml.layout.yaml").exists())

    def check_place_records(self, page):
        page.wait_for_function("allEvents.length === 1")
        before = page.evaluate("timeline.getViewState()")
        page.click("#toolbar [data-action=files]")
        page.locator(".file-item", has_text="places.yaml").locator("button").click()
        page.wait_for_selector("#matches button")
        self.assertEqual(page.locator("#matches button").count(), 1)
        self.assertTrue(page.input_value("#browse-source").endswith("places.yaml"))
        self.assertEqual(page.evaluate("timeline.getViewState()"), before)
        self.assertEqual(page.evaluate("timeline.getThreads().length"), 1)
        page.locator("#matches button").click()
        page.wait_for_selector("#page-details h3")
        self.assertIn("City", page.inner_text("#page-details"))
        page.locator("#page-details .locate-place").click()
        page.wait_for_selector("#geo-drawer .geo-list", timeout=5000)
        self.assertIn("Place records", page.inner_text("#geo-drawer"))
        page.locator("#page-details").get_by_text("Capital", exact=True).click()
        page.wait_for_function("selected.uuid === 'e'")
        page.reload()
        page.wait_for_function("allEvents.length === 2")
        self.assertEqual(page.evaluate("timeline.getThreads().length"), 1)

    def test_library_folders(self):
        with tempfile.TemporaryDirectory() as tmp:
            roots = [Path(tmp) / name for name in ("first", "second")]
            for i, root in enumerate(roots):
                folder = root / "China" / "Modern"
                folder.mkdir(parents=True)
                (folder / "events.yaml").write_text(
                    f"events: [{{id: event{i}, title: Record{i}, time: '1949'}}]", encoding="utf8")
            self.run_browser(create_app(file_library=AllowedFileLibrary(roots)),
                             self.check_library_folders, locale="zh-CN")

    def check_library_folders(self, page):
        page.click("#toolbar [data-action=files]")
        page.wait_for_selector("#file-list .file-root")
        rows = page.locator("#file-list .file-item:visible")
        self.assertEqual(rows.count(), 0)
        page.locator("summary", has_text="China").first.click()
        page.locator("summary:visible", has_text="Modern").click()
        self.assertEqual(rows.count(), 1)
        page.fill("#file-query", "events")
        self.assertEqual(rows.count(), 2)
        page.fill("#file-query", "missing")
        self.assertTrue(page.locator("#file-list .dialog-empty").is_visible())
        page.fill("#file-query", "")
        self.assertEqual(rows.count(), 1)
        page.click("#file-collapse")
        self.assertEqual(rows.count(), 0)
        page.click("#file-expand")
        self.assertEqual(rows.count(), 2)
        rows.last.locator("button").click()
        page.wait_for_function("allEvents.length === 1 && allEvents[0].abstract === 'Record1'")
        page.click("#toolbar [data-action=files]")
        page.wait_for_selector("#file-list .loaded-badge")
        self.assertEqual(rows.count(), 2)

    def test_context_file_placement(self):
        import json
        from universal_history.adapters import event_to_dict

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in "abcd":
                date = JDNTimestamp.from_year(1700)
                record = Event(uuid=name, source=name, since=date, until=date,
                               focus_label="event", labels={"title": [name]})
                (root / f"{name}.json").write_text(json.dumps([event_to_dict(record)]))
            self.run_browser(create_app(library_dir=root, file_library=AllowedFileLibrary([root])),
                             self.check_context_files, instrument=False)

    def check_context_files(self, page):
        def menu(orientation, offset, fraction):
            page.evaluate("view => timeline.setViewState(view)",
                          {"orientation": orientation, "axisOffset": offset})
            page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
            box = page.locator(".ht-canvas").bounding_box()
            x, y = (0.3, fraction) if orientation == "horizontal" else (fraction, 0.3)
            page.mouse.click(box["x"] + box["width"] * x, box["y"] + box["height"] * y,
                             button="right")
            page.locator("#context-menu button", has_text="Load file").click()

        def load(name, side):
            page.locator("#file-list .file-item", has_text=name + ".json").locator("button").click()
            page.wait_for_selector("#file-dialog", state="hidden", timeout=4000)
            self.assertEqual(page.evaluate("id => threads.find(t => t.source === id).side", name), side)

        # Click across the canvas midpoint, but still on the intended side of the moved axis.
        menu("horizontal", 90, 0.6)
        load("a", "left")
        menu("horizontal", 10, 0.4)
        load("b", "right")
        menu("vertical", 90, 0.6)
        load("c", "left")
        menu("vertical", 10, 0.4)
        load("d", "right")
        menu("vertical", 90, 0.6)
        load("b", "left")
        self.assertEqual(page.evaluate("threads.filter(t => t.side === 'left').map(t => t.source)"),
                         ["a", "b", "c"])
        page.reload()
        page.wait_for_function("threads.length === 4")
        self.assertEqual(page.evaluate("threads.find(t => t.source === 'b').side"), "left")
        menu("vertical", 10, 0.4)
        page.click("[data-close=file-dialog]")
        page.click("#toolbar [data-action=files]")
        load("b", "left")
        menu("horizontal", 90, 0.6)
        page.fill("#new-name", "draft.json")
        page.click("#create-file")
        page.wait_for_selector("#ed-title")
        self.assertEqual(page.evaluate("threads.find(t => t.source.endsWith('draft.json')).side"), "left")

    def test_map_workspace_and_live_threads(self):
        from universal_history.service.__main__ import build_workspace
        folder = Path(__file__).resolve().parents[2] / "depot/中国史/历代史"
        self.assertTrue(folder.is_dir())
        ws, _ = build_workspace([str(path) for path in folder.glob("11-清朝-*.yaml") if not path.name.endswith(".layout.yaml")])
        self.run_browser(create_app(ws), self.check_map, locale="zh-CN", instrument=False)

    def check_map(self, page):
        page.wait_for_function("allEvents.length === 207 && !needsSnapshot && !refreshTimer")
        before = page.evaluate("timeline.getViewState()")
        self.assertEqual(page.locator(".geo-control span").inner_text(), "地图")
        page.get_by_role("button", name="视图", exact=True).click()
        page.get_by_role("button", name="地图与地域线索…").click()
        page.wait_for_selector("#geo-drawer select")
        self.assertEqual(page.input_value("#geo-mode"), "split")
        page.select_option("#geo-mode", "off")
        for mode in ["mini", "split", "map", "off", "split"]:
            page.select_option("#geo-mode", mode)
            self.assertEqual(before, page.evaluate("timeline.getViewState()"))
            if mode == "mini":
                panel = page.locator("#geo-panel")
                start = panel.bounding_box()
                handle = page.locator("#geo-move").bounding_box()
                x, y = handle["x"] + 12, handle["y"] + 12
                page.mouse.move(x, y)
                page.mouse.down()
                page.mouse.move(x - 90, y - 64, steps=5)
                self.assertEqual(page.evaluate("getComputedStyle(document.body).userSelect"), "none")
                page.mouse.up()
                moved = panel.bounding_box()
                self.assertAlmostEqual(moved["x"], start["x"] - 90, delta=1)
                self.assertAlmostEqual(moved["y"], start["y"] - 64, delta=1)
                self.assertFalse(page.evaluate("getSelection().toString() || document.body.classList.contains('geo-dragging')"))
                page.click("#geo-expand")
                page.click("#geo-expand")
                self.assertEqual(panel.bounding_box(), moved)
                for corner in ("nw", "ne", "sw", "se"):
                    grip = panel.locator(f'[data-corner="{corner}"]').bounding_box()
                    x, y = grip["x"] + 8, grip["y"] + 8
                    page.mouse.move(x, y)
                    page.mouse.down()
                    self.assertEqual(page.evaluate("getComputedStyle(document.body).userSelect"), "none")
                    for delta in (20, -15, 0):
                        dx = -delta if "w" in corner else delta
                        dy = -delta if "n" in corner else delta
                        page.mouse.move(x + dx, y + dy, steps=3)
                        resized = panel.bounding_box()
                        self.assertAlmostEqual(resized["width"], moved["width"] + delta, delta=1)
                        self.assertAlmostEqual(resized["height"], moved["height"] + delta, delta=1)
                        self.assertAlmostEqual(resized["x"], moved["x"] + (dx if "w" in corner else 0), delta=1)
                        self.assertAlmostEqual(resized["y"], moved["y"] + (dy if "n" in corner else 0), delta=1)
                    page.mouse.up()
                    self.assertFalse(page.evaluate("getSelection().toString() || document.body.classList.contains('geo-resizing')"))
            elif mode != "off":
                self.assertEqual(page.locator("#geo-panel > [data-corner]:visible").count(), int(mode == "split"))
        page.select_option("#geo-scope", "year")
        page.evaluate("timeline.goTo(timeline.fromYear(1853))")
        page.wait_for_selector('.hm-dot[title*="天京"]')
        self.assertTrue(page.evaluate("""() => {
          const event = allEvents.find(e=>e.abstract==="太平军定都天京");
          return event.locations.includes("南京") && !event.labels;
        }"""))
        page.evaluate("""() => {
          const Base = window.HistoryTimeline;
          window.HistoryTimeline = class extends Base {
            constructor(...args) { super(...args); window.child = this; }
          };
        }""")
        page.click("#geo-lock")
        page.click("#geo-browse")
        page.fill("#geo-drawer input", "天京")
        page.locator("#geo-drawer .geo-list").first.click()
        page.wait_for_selector("#geo-drawer .geo-list:has-text('太平军定都天京')")
        page.wait_for_selector("#geo-history canvas")
        self.assertGreater(page.evaluate("parseInt(document.querySelector('#geo-count').textContent)"), 1)
        page.click("#geo-drawer header button:last-child")
        page.click("#geo-dismiss")
        page.locator('.hm-dot[title*="天京"]').first.click(timeout=4000)
        if page.locator("#geo-drawer").is_visible():
            page.locator("#geo-drawer .geo-list", has_text="天京").first.click()
        page.wait_for_selector('#geo-place:has-text("南京")')
        main = page.evaluate("timeline.getViewState()")
        point = page.locator("#geo-chart canvas").evaluate("""canvas=>{
          for(let y=5;y<canvas.clientHeight;y+=5)for(let x=5;x<canvas.clientWidth;x+=5) {
            const hit=child.hitTest(x,y);
            if(hit.eventId && !hit.group && [[-2,-2],[2,2]].every(([dx,dy])=>
                child.hitTest(x+dx,y+dy).eventId===hit.eventId))return {x,y};
          }
        }""")
        self.assertIsNotNone(point)
        page.locator("#geo-chart canvas").click(position=point)
        page.wait_for_selector("#editor.open", timeout=4000)
        page.click("#ed-close")
        page.evaluate("child.zoom(1.5); child.panBy(12)")
        span = page.evaluate("child.visibleRange()")
        page.click("#geo-rotate")
        self.assertEqual(page.evaluate("child.getViewState().orientation"), "vertical")
        for old, new in zip(span, page.evaluate("child.visibleRange()")):
            self.assertAlmostEqual(old, new, delta=1000)
        self.assertEqual(page.evaluate("timeline.getViewState()"), main)
        page.focus("#geo-divider")
        width = page.locator("#geo-chart").bounding_box()["width"]
        page.keyboard.press("ArrowLeft")
        self.assertGreater(page.locator("#geo-chart").bounding_box()["width"], width)
        page.click("#geo-all")
        page.click("#geo-details")
        page.once("dialog", lambda d: d.accept("江宁追踪"))
        page.click("#geo-drawer .geo-primary")
        count = page.evaluate("threads.find(t=>t.geo).events.length")
        self.assertGreater(count, 0)
        view = page.evaluate("timeline.getViewState()")
        sample = {"source": page.evaluate("allEvents.find(e=>e.source.endsWith('11-清朝-事件.yaml')).source"), "uuid": "geo-live", "focus_label": "event",
                  "labels": {"location": ["天京"], "time": ["1853年"], "title": ["新增地名"]}}
        child_view = page.evaluate("child.getViewState()")
        initial_count = page.evaluate("parseInt(document.querySelector('#geo-count').textContent)")
        for place, size in [("天京", count+1), ("北京", count)]:
            sample["labels"]["location"] = [place]
            response = page.request.post(page.url+"api/events", data=sample)
            self.assertTrue(response.ok, response.text())
            page.wait_for_function("n=>threads.find(t=>t.geo).events.length===n", arg=size)
            self.assertEqual(page.evaluate("timeline.getViewState()"), view)
            page.wait_for_function("n=>parseInt(document.querySelector('#geo-count').textContent)===n",
                                   arg=initial_count+size-count, timeout=3000)
            self.assertEqual(page.evaluate("child.getViewState()"), child_view)
        page.click("#geo-dismiss")
        self.assertEqual(page.locator("#geo-history canvas").count(), 0)
        page.click("#geo-box-select")
        box = page.locator("#geo-map").bounding_box()
        page.once("dialog", lambda d: d.accept("框选区域"))
        page.mouse.move(box["x"]+55, box["y"]+55)
        page.mouse.down()
        page.mouse.move(box["x"]+box["width"]-30, box["y"]+box["height"]-30, steps=5)
        page.mouse.up()
        page.wait_for_function("threads.filter(t=>t.geo).length===2")
        page.select_option("#geo-mode", "off")
        page.reload()
        page.wait_for_function("threads.filter(t=>t.geo).length===2")
        self.assertTrue(page.evaluate("threads.filter(t=>t.geo).every(t=>t.events.length>0)"))

    def test_geography_local_data(self):
        self.run_browser(create_app(Workspace()), self.check_map_import, instrument=False)

    def check_map_import(self, page):
        import json
        page.select_option("#geo-mode", "split")
        page.wait_for_function("document.querySelector('#geo-summary').textContent.length>0")
        page.click("#geo-layers")
        geo = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "id": "test", "properties": {"name": "Harbour", "aliases": ["Port"]},
             "geometry": {"type": "Point", "coordinates": [116, 36]}},
            {"type": "Feature", "id": "ring", "properties": {"name": "District", "containsPlaces": True,
                                                               "start": 1840, "end": 1860},
             "geometry": {"type": "Polygon", "coordinates": [[[115,35],[117,35],[117,37],[115,37],[115,35]]]}}
        ]}
        self.assertTrue(page.evaluate("""geo=>{
            const store=new HistoryPlaces(HistoryPlaces.parse(geo),timeline.yearAt);
            const resolve=y=>store.resolve({locations:["Port"],since:timeline.fromYear(y)}).features.length;
            return resolve(1841)===2 && resolve(1870)===1;
        }""", geo))
        with page.expect_file_chooser() as file:
            page.get_by_text("Import GeoJSON", exact=True).click()
        file.value.set_files({"name": "test.geojson", "mimeType": "application/geo+json",
                              "buffer": json.dumps(geo).encode()})
        page.wait_for_selector("#geo-drawer:has-text('Local places · 2')")
        page.evaluate("timeline.goTo(timeline.fromYear(1850))")
        page.click("#geo-browse")
        page.fill("#geo-drawer input", "Port")
        page.wait_for_selector("#geo-drawer .geo-list:has-text('Harbour')")
        page.click("#geo-layers")
        with page.expect_file_chooser() as file:
            page.get_by_text("Historical map", exact=True).click()
        file.value.set_files(str(_WEB_DIR / "history-map/images/layers.png"))
        page.get_by_text("Apply image", exact=True).click()
        page.wait_for_selector(".leaflet-overlay-pane img")
        page.reload()
        page.wait_for_selector(".leaflet-overlay-pane img")
        page.click("#geo-layers")
        page.wait_for_selector("#geo-drawer:has-text('Local places · 2')")
        with page.expect_download() as download:
            page.get_by_text("Export GeoJSON", exact=True).click()
        exported = json.loads(download.value.path().read_text(encoding="utf8"))
        self.assertEqual(exported["features"][-2:], geo["features"])
        page.get_by_text("Draw area", exact=True).click()
        for x, y in [(70, 110), (360, 110), (340, 300), (70, 300)]:
            page.locator("#geo-map").click(position={"x": x, "y": y})
        page.get_by_text("Undo", exact=True).click()
        page.get_by_text("Finish", exact=True).click()
        page.locator("#geo-drawer input").first.fill("Drawn")
        page.get_by_text("Save layer", exact=True).click()
        page.wait_for_selector("#geo-drawer strong:has-text('Drawn')")
        page.wait_for_selector("#geo-empty")
        page.click("#geo-dismiss")
        page.click("#geo-layers")
        page.get_by_text("Add place", exact=True).click()
        page.locator("#geo-map").click(position={"x": 97, "y": 133})
        page.locator("#geo-drawer input").first.fill("Marker")
        page.get_by_text("Save place", exact=True).click()
        page.wait_for_selector("#geo-drawer strong:has-text('Marker')")
        page.click("#geo-layers")
        with page.expect_download() as saved:
            page.get_by_text("Export GeoJSON", exact=True).click()
        features = json.loads(saved.value.path().read_text(encoding="utf8"))["features"]
        self.assertEqual(len(features[-2]["geometry"]["coordinates"][0]), 4)
        self.assertEqual(features[-1]["properties"]["name"], "Marker")

    def test_offline_widget_instances(self):
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel=os.getenv("UH_BROWSER"))
            page = browser.new_page(offline=True)
            errors, requests = [], []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.on("request", lambda req: requests.append(req.url))
            page.goto((_WEB_DIR / "history-timeline/demo.html").resolve().as_uri())
            self.assertEqual(page.locator("canvas").count(), 2)
            detail = page.evaluate("detail.getViewState()")
            page.click("#rotate")
            page.click("#change")
            self.assertEqual(detail, page.evaluate("detail.getViewState()"))
            self.assertTrue(page.evaluate("""() => {
                const selections = [];
                const off = overview.on("selectionChanged", e => selections.push(e?.eventId));
                overview.selectEvent("voyage", "periods");
                document.querySelector("#change").click();
                off();
                overview.selectEvent("ming");
                overview.pin("periods", "ming", 1);
                const data = overview.exportLayout("periods");
                overview.clearPins("periods");
                if (overview.hasPins("periods")) return false;
                overview.importLayout("periods", data);
                return overview.hasPins("periods") && selections.join(",") === "voyage,";
            }"""))
            page.evaluate("overview.destroy()")
            self.assertEqual(page.locator("canvas").count(), 1)
            page.locator("#detail canvas").hover()
            page.mouse.wheel(0, 80)
            page.wait_for_function("v => detail.getViewState().centerJd !== v", arg=detail["centerJd"])
            self.assertFalse(errors)
            self.assertTrue(all(url.startswith("file:") for url in requests))
            browser.close()

    def test_public_module_in_workspace(self):
        def check(page):
            page.click("#toolbar [data-action=files]")
            self.assertTrue(page.evaluate("""async () => {
                const mod = await import("/history-timeline/index.js");
                const host = document.createElement("div");
                host.style.cssText = "width:600px;height:350px";
                document.body.append(host);
                const t = new mod.HistoryTimeline(host);
                const start = t.fromYear(-2069);
                t.addThread({id:"a", events:[{id:"one", title:"Test", time:{start}}]});
                t.goTo(start);
                let rejected = 0;
                try { t.pin("a","one",Infinity); } catch (e) { if (e instanceof RangeError) rejected++; }
                try { t.importLayout("a",{version:2,tracks:[]}); } catch (e) { if (e instanceof TypeError) rejected++; }
                const result = rejected === 2 && mod.default === mod.HistoryTimeline &&
                    Math.abs(t.positionAt(start) - 300) < 1 && !window.viewState;
                t.destroy();
                return result;
            }"""))

        self.run_browser(create_app(Workspace()), check, instrument=False)

    def test_agent_updates_preserve_draft_filter_and_view(self):
        with tempfile.TemporaryDirectory() as tmp:
            app = create_app(library_dir=Path(tmp))
            self.run_browser(app, self.check_live)

    def check_live(self, page):
        page.click("#toolbar [data-action=files]")
        page.fill("#new-name", "draft.json")
        page.click("#create-file")
        page.wait_for_selector("#ed-title")
        source = page.input_value("#ed-source")
        self.assertEqual(page.locator("#page-form input").first.get_attribute("id"), "ed-uuid")
        self.assertFalse(page.locator("#ed-uuid").is_editable())
        self.assertEqual(page.locator("#page-form input[type=checkbox]").count(), 0)
        page.fill("#ed-title", "My unsaved draft")
        page.fill("#ed-time", "2004-03-01")
        page.click("#toolbar [data-action=filter]")
        page.fill("#filter-include", "tags: keep")
        page.click("#filter-apply")
        page.wait_for_selector("#filter-dialog", state="hidden")
        page.wait_for_function("!needsSnapshot && !applyingChanges && !refreshTimer")
        requests = []
        page.on("request", lambda req: requests.append(req.url))
        before = page.evaluate("[viewState.centerJd, viewState.pxPerDay, viewState.orientation]")
        def submit(start, count):
            entries = [{"title": f"Added {i}", "time": "300 BC",
                        "labels": {"tags": ["keep" if i % 2 == 0 else "skip"]}}
                       for i in range(start, start + count)]
            result = page.request.post(page.url + "api/agent/events",
                                       data={"source": source, "events": entries, "dry_run": False})
            self.assertEqual(result.status, 200, result.text())
            self.assertEqual(result.json()["added"], count)

        page.locator("#ed-title").focus()
        submit(0, 20)
        page.wait_for_function("allEvents.length === 20 && filterEvents.length === 10")
        self.assertTrue(page.evaluate("document.activeElement.id === 'ed-title'"))
        self.assertEqual(page.input_value("#ed-title"), "My unsaved draft")
        self.assertEqual(page.input_value("#ed-source"), source)
        self.assertEqual(before, page.evaluate("[viewState.centerJd, viewState.pxPerDay, viewState.orientation]"))
        page.evaluate("""() => {
            window.initialBands = bands;
            window.stableItem = layoutItems.find(i => i.event.abstract === "Added 2");
        }""")
        changed, removed = page.evaluate("allEvents.slice(0, 2).map(e => e.uuid)")
        event = page.request.get(page.url + "api/events/" + changed).json()
        event["labels"] = {"title": ["Updated"], "tags": ["skip"]}
        self.assertTrue(page.request.post(page.url + "api/events?persist=true", data=event).ok)
        self.assertTrue(page.request.delete(page.url + "api/events/" + removed + "?persist=true").ok)
        page.wait_for_function("""allEvents.length === 19 && filterEvents.length === 9 &&
            layoutItems.some(i => i.event.abstract === 'Updated')""")
        self.assertTrue(page.evaluate("bands === initialBands && layoutItems.includes(stableItem)"))
        self.assertFalse(page.evaluate("layoutItems.some(i => i.event.abstract === 'Added 1')"))
        self.assertEqual(page.input_value("#ed-title"), "My unsaved draft")
        self.assertEqual(before, page.evaluate("[viewState.centerJd, viewState.pxPerDay, viewState.orientation]"))
        page.click("#live-toggle")
        submit(20, 2)
        page.wait_for_function("document.querySelector('#live-toggle').textContent.includes('pending')")
        self.assertEqual(page.evaluate("allEvents.length"), 19)
        page.click("#live-toggle")
        page.wait_for_function("allEvents.length === 21 && filterEvents.length === 10")
        self.assertEqual(page.input_value("#ed-title"), "My unsaved draft")
        page.click("#ed-apply")
        page.wait_for_function("allEvents.length === 22")
        page.wait_for_selector("#page-details h3")
        self.assertFalse([url for url in requests if url.endswith("/api/sources") or
                          ("/api/events?" in url and "uuid=" not in url and "persist=" not in url)], requests)
        self.assertNotIn(page.url + "api/events", requests)
        page.click("#ed-edit")
        page.fill("#ed-title", "Edited locally")
        uid = page.input_value("#ed-uuid")
        self.assertTrue(uid)
        self.assertFalse(page.locator("#ed-uuid").is_editable())
        event = page.request.get(page.url + "api/events/" + uid).json()
        event["labels"]["title"] = ["Updated elsewhere"]
        self.assertTrue(page.request.post(page.url + "api/events?persist=true", data=event).ok)
        page.click("#ed-apply")
        page.wait_for_function("document.querySelector('#editor-error').textContent.includes('changed')")
        self.assertEqual(page.input_value("#ed-title"), "Edited locally")

    def test_layout_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app = create_app(library_dir=root)
            self.run_browser(app, lambda page: self.check_layout_files(page, root))

    def check_layout_files(self, page, root):
        raw = b"events: [{id: a, title: A, time: '1900/1990'}, {id: b, title: B, time: '1910/1920'}]"
        response = page.request.post(page.url + "api/files/import?name=periods.yaml", data=raw)
        source = response.json()["sources"][0]
        path = root / "periods.yaml.layout.yaml"
        ready = "threads.length === 1 && !!layoutFiles.get(threads[0].source)?.revision && !layoutFiles.get(threads[0].source).busy"
        page.wait_for_function(ready)
        page.click("#toolbar [data-action=fit]")
        first = path.read_bytes()
        def track():
            return page.evaluate("layoutItems.find(i => i.event.uuid === 'a').track")

        def move(count):
            x, y = page.evaluate("""() => {
                const i = layoutItems.find(i => i.event.uuid === "a");
                const r = canvas.getBoundingClientRect();
                return [r.left + i.x+i.w/2, r.top+i.y+i.h/2];
            }""")
            page.mouse.move(x, y)
            page.keyboard.down("Alt")
            page.mouse.down()
            page.mouse.move(x, y+26*count, steps=3)
            page.mouse.up()
            page.keyboard.up("Alt")

        self.assertEqual(track(), 0)
        move(2)
        page.wait_for_function(ready)
        self.assertEqual(track(), 2)
        default = path.read_bytes()
        self.assertNotEqual(first, default)
        page.reload()
        page.wait_for_function(ready)
        self.assertEqual(track(), 2)
        page.click("#toolbar [data-action=orientation]")
        page.click("#toolbar [data-action=orientation]")
        self.assertEqual(path.read_bytes(), default)
        page.click("#toolbar [data-action=threads]")
        page.once("dialog", lambda d: d.accept("alternate"))
        page.click("#layout-copy")
        page.wait_for_function("document.querySelector('#layout-choice').value === 'alternate'")
        alternate = root / "periods.yaml@alternate.layout.yaml"
        self.assertEqual(alternate.read_bytes(), default)
        page.click("#thread-dialog .dialog-footer button")
        move(1)
        self.assertEqual(track(), 3)
        self.assertEqual(alternate.read_bytes(), default)
        page.click("#toolbar [data-action=threads]")
        page.click("#layout-save")
        page.wait_for_function(ready)
        self.assertNotEqual(alternate.read_bytes(), default)
        self.assertEqual(path.read_bytes(), default)
        for name, expected in [("",2), ("alternate",3), ("",2)]:
            page.select_option("#layout-choice", name)
            page.click("#layout-load")
            page.wait_for_function("n => layoutItems.find(i=>i.event.uuid==='a').track===n", arg=expected)
        page.click("#thread-dialog .dialog-footer button")
        self.assertEqual((root / "periods.yaml").read_bytes(), raw)
        url = page.url + "api/events"
        added = page.request.post(url + "?persist=true", data={"uuid":"c", "source":source,
            "labels":{"title":["C"], "time":["1880/1995"]}})
        self.assertTrue(added.ok)
        page.wait_for_function("layoutItems.some(i => i.event.uuid === 'c')")
        page.wait_for_function(ready)
        self.assertEqual(track(), 2)
        self.assertIn(b"- c", path.read_bytes())
        self.assertTrue(page.request.delete(url + "/c?persist=true").ok)
        page.wait_for_function("!layoutItems.some(i => i.event.uuid === 'c')")
        page.wait_for_function(ready)
        self.assertNotIn(b"- c", path.read_bytes())
        self.assertEqual(track(), 2)
        # A hand-edited file must survive a stale write, and reloading it must
        # change only the layout, even if the YAML was formatted by hand.
        manual = b"version: 1\ntracks: [{name: primary, events: [a]}, {events: [b]}]\n"
        path.write_bytes(manual)
        move(1)
        page.wait_for_function("!!layoutFiles.get(threads[0].source).error")
        self.assertEqual(path.read_bytes(), manual)
        page.click("#toolbar [data-action=threads]")
        page.once("dialog", lambda d: d.accept())
        page.click("#layout-load")
        page.wait_for_function("layoutItems.find(i=>i.event.uuid==='a').track===0")
        self.assertEqual(path.read_bytes(), manual)
        self.assertEqual(page.evaluate("layoutFiles.get(threads[0].source).tracks[0].name"), "primary")

    def test_band_display_options(self):
        workspace = Workspace()
        for name in ("First", "Second"):
            workspace.add(Event(name, name, JDNTimestamp.from_year(2000),
                                JDNTimestamp.from_year(2000), "event", {"title": [name]}))
        self.run_browser(create_app(workspace), self.check_band_display)

    def check_band_display(self, page):
        ready = "bands.length === 2 && !needsSnapshot && !refreshTimer"
        page.wait_for_function(ready)
        for vertical in (False, True):
            if vertical:
                page.click("#toolbar [data-action=orientation]")
            page.evaluate("""() => {
                window.beforeToggle = layoutItems;
                window.swatches = () => bands.map(b => {
                    const near = b.thread.side === 'right' ? b.start : b.start + b.bandSize;
                    const edge = Math.floor(near + direction(b.thread.side) * (BASE + ITEM_H + TRACK_GAP/2));
                    const pixel = pos => Array.from(ctx.getImageData(...(
                        viewState.orientation === 'horizontal' ? [12,pos] : [pos,12]), 1,1).data);
                    return [pixel(edge), pixel(edge + 2)];
                });
            }""")
            original = page.evaluate("swatches()")
            self.assertNotEqual(original[0][1], original[1][1])
            self.assertTrue(all(line != bg for line, bg in original))
            page.get_by_text("View", exact=True).first.click()
            backgrounds = page.locator("[data-display=threadBackgrounds]")
            separators = page.locator("[data-display=trackDividers]")
            backgrounds.click()
            plain = page.evaluate("swatches()")
            self.assertEqual(plain[0], plain[1])
            self.assertNotEqual(*plain[0])
            separators.click()
            self.assertTrue(all(a == b for a, b in page.evaluate("swatches()")))
            backgrounds.click()
            self.assertEqual(page.evaluate("swatches()"), [[bg, bg] for _, bg in original])
            self.assertTrue(page.evaluate("beforeToggle === layoutItems"))
            if not vertical:
                separators.click()
                page.get_by_text("View", exact=True).first.click()
        page.reload()
        page.wait_for_function(ready)
        self.assertEqual(backgrounds.get_attribute("aria-pressed"), "true")
        self.assertEqual(separators.get_attribute("aria-pressed"), "false")

    def test_time_set_in_editor(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.run_browser(create_app(library_dir=root), self.check_time_set)
            from universal_history.adapters.yaml_adapter import load_yaml
            rows = load_yaml(root / "times.yaml")
            self.assertEqual(rows[0].labels["time"], ["{1911,1919}"])
            self.assertEqual(len(rows[0].temporal.parts), 2)

    def check_time_set(self, page):
        page.click("#toolbar [data-action=files]")
        page.fill("#new-name", "times.yaml")
        page.click("#create-file")
        page.fill("#ed-title", "Two visits")
        page.fill("#ed-time", "{1911,1919}")
        page.click("#ed-apply")
        page.wait_for_selector("#page-details h3")
        self.assertIn("{1911,1919}", page.inner_text("#page-details"))
        page.wait_for_function("layoutItems.length === 2")

    def test_time_fragments_live(self):
        workspace = Workspace()
        for uid, raw in [("window", "19XX"), ("point", "1950?"), ("range", "1900/1999"),
                         ("both", "{1911,1919}"), ("edge", "196X/1985")]:
            workspace.add(Event(uid, "Mixed", None, None, "event", {"title": [uid], "time": [raw]}))
        self.run_browser(create_app(workspace), self.check_fragments)

    def check_fragments(self, page):
        page.wait_for_function("bands.length === 1 && !refreshTimer")
        page.evaluate("""() => {
            viewState.centerJd = gregorianToJd(1950, 1, 1);
            viewState.pxPerDay = .022;
            layout(); draw();
            window.pieces = id => layoutItems.filter(i => i.event.uuid === id);
            window.rows = () => layoutItems.filter(i => i.event.uuid !== 'both')
              .map(i => [i.event.uuid, i.track]).sort();
        }""")
        self.assertTrue(page.evaluate("pieces('window')[0].event.bracket"))
        self.assertEqual(page.evaluate("pieces('both').length"), 2)
        rows = page.evaluate("rows()")
        page.evaluate("viewState.centerJd += 1000; layout(); draw()")
        self.assertEqual(page.evaluate("rows()"), rows)
        center = page.evaluate("viewState.centerJd")
        result = page.request.post(page.url + "api/events", data={
            "source": "Mixed", "uuid": "both",
            "labels": {"title": ["both"], "time": ["{1911/1913,1930/1932,1980/1982}"]}})
        self.assertEqual(result.status, 201)
        page.wait_for_function("pieces('both').length === 3 && pieces('both').every(i => !i.point)")
        self.assertEqual(page.evaluate("rows()"), rows)
        self.assertEqual(page.evaluate("viewState.centerJd"), center)
        page.request.delete(page.url + "api/events/both")
        page.wait_for_function("pieces('both').length === 0")
        self.assertEqual(page.evaluate("rows()"), rows)
        for scale in (.0001, .06, .8, .022):
            page.evaluate("s => {viewState.pxPerDay=s; layout(); draw()}", scale)
            self.assertEqual(page.evaluate("bands.length"), 1)
        self.assertEqual(page.evaluate("rows()"), rows)

    def test_vertical_chinese_labels(self):
        workspace = Workspace()
        for uid, title, year, last in [("era", "东汉末年", 180, 220), ("point", "赤壁之战", 208, 208)]:
            workspace.add(Event(uid, "魏蜀吴", JDNTimestamp.from_year(year),
                                JDNTimestamp.from_year(last), "event", {"title": [title]}))
        self.run_browser(create_app(workspace), self.check_vertical_labels, "zh-CN")

    def check_vertical_labels(self, page):
        page.wait_for_function("bands.length === 1 && !refreshTimer")
        page.evaluate("""() => {
            viewState.pxPerDay = .16;
            viewState.centerJd = gregorianToJd(208, 1, 1);
            layout(); draw();
            window.capture = () => {
                const calls = [], original = ctx.fillText.bind(ctx);
                ctx.fillText = (text,x,y,...rest) => {
                    const m = ctx.getTransform();
                    calls.push({text,x,y,upright:!m.b && !m.c});
                    original(text,x,y,...rest);
                };
                draw();
                ctx.fillText = original;
                return calls;
            };
        }""")
        button = page.locator("#toolbar [data-action=orientation]")
        button.click()
        calls = page.evaluate("capture()")
        self.assertTrue(all(c["upright"] for c in calls))
        self.assertTrue(any(c["text"].isdigit() for c in calls))
        for title in ("东汉末年", "赤壁之战", "魏蜀吴"):
            letters = [c for c in calls if c["text"] in title]
            self.assertEqual([c["text"] for c in letters], list(title))
            self.assertEqual(len({c["x"] for c in letters}), 1)
            self.assertTrue(all(a["y"] < b["y"] for a,b in zip(letters, letters[1:])))
        button.click()
        self.assertIn("赤壁之战", page.evaluate("capture().map(c => c.text)"))

    def test_period_tracks_survive_scale_and_edits(self):
        workspace = Workspace()
        for uid, start, stop in [("first", 1, 3), ("next", 3, 5), ("near", 6, 8),
                                 ("overlap", 2, 7), ("point", 4, 4)]:
            workspace.add(Event(uid, "Stable", JDNTimestamp.from_ymd(2000, 1, start),
                                JDNTimestamp.from_ymd(2000, 1, stop), "event", {"title": [uid]}))
        self.run_browser(create_app(workspace), self.check_stable_periods)

    def check_stable_periods(self, page):
        page.wait_for_function("bands.length === 1 && !refreshTimer")
        page.evaluate("""() => {
            window.zoomTo = scale => {
                viewState.pxPerDay = scale;
                layout(); draw();
                return Object.fromEntries(layoutItems.filter(i => !i.point && !i.group)
                    .map(i => [i.event.uuid, i.track]));
            };
            viewState.centerJd = gregorianToJd(2000,1,4);
        }""")
        # A floating point caption can share the only available track with a bar.
        self.assertTrue(page.evaluate("""() => {
            const pair = allEvents.filter(e => ["point","overlap"].includes(e.uuid));
            const plan = TimelineLayout.solve(pair, 100, 1, null, () => 42, "auto", {});
            return plan.slots.get("overlap").track === 0 && plan.slots.get("point").track === 0 &&
                plan.slots.get("point").width > 10 && !plan.groups.length;
        }"""))
        for mode in ("auto", "points", "periods"):
            page.evaluate("mode => { timeline.updateThread('Stable',{mode}); optimizeLayout('Stable'); }", mode)
            initial = page.evaluate("zoomTo(10)")
            self.assertEqual(initial["first"], initial["next"])
            self.assertEqual(initial["first"], initial["near"])
            self.assertNotEqual(initial["first"], initial["overlap"])
            for scale in (.0001, .02, .5, 1, 50, .02):
                self.assertEqual(page.evaluate("s => zoomTo(s)", scale), initial)
                self.assertTrue(page.evaluate("""() => {
                    const find = id => layoutItems.find(i => i.event.uuid === id);
                    const a = find("first"), b = find("next"), c = find("near");
                    // Hit the bar edge away from the floating point caption.
                    const y = a.cross + 2;
                    return a.t1 === b.t0 && Math.abs(a.w - 2 * viewState.pxPerDay) < 1e-7 &&
                        itemAt(a.t1, y)?.event.uuid === "next" &&
                        !itemAt((b.t1 + c.t0)/2, y);
                }"""))
        url = page.url + "api/events"
        page.request.delete(url + "/overlap")
        page.wait_for_function("!allEvents.some(e => e.uuid === 'overlap')")
        initial.pop("overlap")
        self.assertEqual(page.evaluate("zoomTo(10)"), initial)
        response = page.request.post(url, data={"source": "Stable", "uuid": "new",
            "labels": {"time": ["1900/2001"], "title": ["New long bar"]}})
        self.assertEqual(response.status, 201)
        page.wait_for_function("layoutItems.some(i => i.event.uuid === 'new')")
        added = page.evaluate("zoomTo(10)")
        self.assertNotEqual(added["new"], initial["first"])
        self.assertEqual(page.evaluate("zoomTo(.02)"), added)
        added.pop("new")
        self.assertEqual(added, initial)

    def test_point_caption_distance_across_zoom_levels(self):
        ws = Workspace()
        date = JDNTimestamp.from_year(2000)
        ws.add(Event("p", "Point", date, date, "event", {"title": ["甲"]}))
        self.run_browser(create_app(ws), self.check_caption_distance)

    def check_caption_distance(self, page):
        page.wait_for_function("bands.length === 1 && !refreshTimer")
        for vertical in (False, True):
            distances = page.evaluate("""vertical => {
                viewState.orientation = vertical ? "vertical" : "horizontal";
                viewState.centerJd = usToJd(allEvents[0].since);
                // Exercise an unrenderable date as well as one that fits.
                allEvents[0].time_text = vertical ? "2000" : "very long date ".repeat(8);
                trackPlans.delete("Point");
                return [.1, .64, .66, 1, .5, .1].map(scale => {
                    viewState.pxPerDay = scale;
                    layout();
                    const item = layoutItems.find(i => i.event.uuid === "p");
                    const original = ctx.fillText;
                    let distance;
                    ctx.fillText = function(text, x, y, ...args) {
                        if (text.startsWith("甲")) {
                            const w = this.measureText(text).width;
                            const left = x - (this.textAlign === "center" ? w/2 :
                                this.textAlign === "right" ? w : 0);
                            distance = (vertical ? y : left) - item.anchor;
                        }
                        original.call(this, text, x, y, ...args);
                    };
                    try { draw(); } finally { ctx.fillText = original; }
                    return distance;
                });
            }""", vertical)
            self.assertTrue(all(d is not None and 0 < d < 22 for d in distances), distances)
            self.assertLess(max(distances) - min(distances), 0.1, distances)

    def test_buffered_layout(self):
        ws = Workspace()
        events = []
        for i in range(600):
            date = JDNTimestamp.from_year(1600 + i)
            events.append(Event(str(i), "Range", date, date, "event"))
        events.append(Event("era", "Range", JDNTimestamp.from_year(1000),
                            JDNTimestamp.from_year(2400), "event"))
        ws.load_events(events)
        self.run_browser(create_app(ws), self.check_buffered_layout)

    def check_buffered_layout(self, page):
        page.wait_for_function("bands.length === 1 && !refreshTimer")
        for vertical in (False, True):
            result = page.evaluate("""vertical => {
                viewState.orientation = vertical ? "vertical" : "horizontal";
                window.gotoYear = (year, scale=1) => {
                    viewState.pxPerDay = scale;
                    viewState.centerJd = gregorianToJd(year,1,1);
                    layout(); draw();
                    return trackPlans.get("Range");
                };
                const first = gotoYear(2000);
                const small = first.pieces.length < 12 && first.slots.has("era") &&
                    first.slots.has("400") && !first.slots.has("100");
                viewState.centerJd += 100;
                layout();
                const pan = first === trackPlans.get("Range");
                gotoYear(2000,2);
                const cached = first === gotoYear(2000);
                const next = gotoYear(2001);
                const overlap = first !== next && first.index === next.index &&
                    next.slots.get("400").track === first.slots.get("400").track;
                const distant = gotoYear(1700);
                return [small,pan,cached,overlap,distant.slots.has("100"),
                    distant.slots.get("era").track === first.slots.get("era").track];
            }""", vertical)
            self.assertEqual(result, [True]*6)
        page.evaluate("void gotoYear(2000)")
        response = page.request.delete(page.url + "api/events/100")
        self.assertTrue(response.ok)
        page.wait_for_function("!allEvents.some(e => e.uuid === '100')")
        self.assertTrue(page.evaluate("""() => {
            const p = gotoYear(1700);
            return !p.pieces.some(e => e.uuid === "100") && p.slots.has("era");
        }"""))

    def test_points_periods_and_panning(self):
        workspace = Workspace()
        for name, start, end in [("Era", 1200, 2300), ("Reign", 1800, 1930),
                                 ("A", 1900, 1900), ("B", 1901, 1901), ("C", 1902, 1902)]:
            workspace.add(Event(name, "Mixed", JDNTimestamp.from_year(start),
                                JDNTimestamp.from_year(end), "event", {"title": [name]}))
        self.run_browser(create_app(workspace), self.check_mixed)

    def check_mixed(self, page):
        page.wait_for_function("bands.length === 1 && !refreshTimer")
        # Walk every detail level in both directions, including the hysteresis
        # band. A point and its period overlap in time, never in screen space.
        levels = page.evaluate("""() => {
            const measure = () => 100;
            const mixed = allEvents.filter(e => ["Era","A"].includes(e.uuid));
            let plan;
            return [.001,.02,.06,.08,.06,.04,1,.001].map(scale => {
                plan = TimelineLayout.solve(mixed, scale, 4, plan, measure, "auto", {});
                const period = plan.slots.get("Era"), point = plan.slots.get("A");
                return [point.level, point.width, point.track > period.track];
            });
        }""")
        self.assertEqual([v[0] for v in levels], [0, 1, 1, 2, 2, 1, 3, 0])
        self.assertEqual([v[1] for v in levels], [9, 88, 88, 122, 122, 88, 122, 9])
        self.assertTrue(all(v[2] for v in levels))
        page.evaluate("""() => {
            viewState.centerJd = gregorianToJd(1901, 1, 1);
            viewState.pxPerDay = 0.12;
            layout(); draw();
        }""")
        for vertical in (False, True):
            if vertical:
                page.click("#toolbar [data-action=orientation]")
            box = page.locator(".ht-canvas").bounding_box()
            cx, cy = box["x"] + box["width"]/2, box["y"] + box["height"]/2
            page.evaluate("""() => {
                window.initial = new Map(layoutItems.map(i => [i.event.uuid, [i.track, i.t0]]));
                window.labels = [];
                const original = ctx.fillText.bind(ctx);
                ctx.fillText = (text, x, y, ...rest) => {
                    if (text === "Era" || ["E","r","a"].includes(text)) {
                        const m = ctx.getTransform();
                        labels.push({text, x, y, upright:m.b === 0 && m.c === 0 && m.a > 0 && m.d > 0});
                    }
                    original(text,x,y,...rest);
                };
                draw();
                ctx.fillText = original;
            }""")
            self.assertTrue(page.evaluate("""labels.every(p => p.upright && p.x >= 0 && p.x < canvas.width &&
                p.y >= 0 && p.y < canvas.height)"""))
            self.assertEqual(page.evaluate("labels.map(p => p.text)"), list("Era") if vertical else ["Era"])
            if vertical:
                self.assertTrue(page.evaluate("""labels.every((p,k) => p.x === labels[0].x &&
                    (!k || p.y > labels[k-1].y))"""))
            self.assertTrue(page.evaluate("""layoutItems.filter(i => i.event.uuid.length === 1)
                .every(i => i.track > initial.get('Era')[0] && i.anchor === timeToAxis(usToJd(i.event.since)))"""))
            x, y = (cx-90, cy) if vertical else (cx, cy-90)
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + (0 if vertical else 73), y + (73 if vertical else 0), steps=6)
            page.mouse.up()
            self.assertTrue(page.evaluate("""layoutItems.every(i => {
                const [track, t] = initial.get(i.event.uuid);
                return track === i.track && Math.abs(i.t0 - t - 73) < 0.01;
            })"""))
            page.mouse.move(cx, cy)
            page.keyboard.down("Control")
            for delta in [120]*12 + [-120]*12:
                prev = page.evaluate("viewState.pxPerDay")
                page.mouse.wheel(0, delta)
                page.wait_for_function("value => viewState.pxPerDay !== value", arg=prev)
                self.assertTrue(page.evaluate("""layoutItems.every((a,k) => a.group ||
                    (a.event.uuid !== 'Era' || a.track === initial.get('Era')[0]) &&
                    layoutItems.slice(k+1).every(b => b.group || a.track !== b.track ||
                        a.t1 <= b.t0 || b.t1 <= a.t0))"""))
            page.keyboard.up("Control")
            self.assertTrue(page.evaluate("layoutItems.every(i => i.track === initial.get(i.event.uuid)[0])"))

    def test_time_jump_and_large_years(self):
        self.run_browser(create_app(Workspace()), self.check_time_jump, locale="zh-CN")

    def check_time_jump(self, page):
        page.wait_for_function("!needsSnapshot && !refreshTimer")
        self.assertEqual(page.evaluate("[-9999,-1699999,-11999999,-99999999,0,1368].map(fmtYear)"),
                         ["公元前1万", "公元前170万", "公元前1.2千万", "公元前1亿", "公元前1", "1368"])
        self.assertEqual(page.evaluate("fmtYear(-12344)"), "公元前1.2345万")
        page.click("#toolbar [data-action=jump]")
        page.fill("#jump-time", "2023-02-30")
        page.press("#jump-time", "Enter")
        page.wait_for_function("jumpError.textContent.length > 0")
        self.assertTrue(page.is_visible("#jump-dialog"))

        def submit(text):
            page.fill("#jump-time", text)
            page.press("#jump-time", "Enter")
            page.wait_for_selector("#jump-dialog", state="hidden")
            return page.evaluate("jdToGregorian(viewState.centerJd)")

        self.assertEqual(submit("公元前 1 亿年")["year"], -99999999)
        page.keyboard.press("g")
        self.assertEqual(submit("170万年前")["year"], page.evaluate("new Date().getFullYear()-1700000"))
        page.click("#toolbar [data-action=orientation]")
        page.keyboard.press("g")
        self.assertEqual(submit("前221")["year"], -220)
        self.assertAlmostEqual(page.evaluate("axisLength()/viewState.pxPerDay/YEAR"), 30)
        page.keyboard.press("g")
        page.check("#jump-keep")
        date = submit("1368-01-23")
        self.assertEqual([date["year"], date["month"], date["day"]], [1368, 1, 23])
        self.assertAlmostEqual(page.evaluate("axisLength()/viewState.pxPerDay/YEAR"), 30)
        page.keyboard.press("g")
        page.uncheck("#jump-keep")
        self.assertEqual(submit("1368/1644")["year"], 1506)
        self.assertTrue(page.evaluate("300 < axisLength()/viewState.pxPerDay/YEAR && axisLength()/viewState.pxPerDay/YEAR < 310"))
        page.reload()
        self.assertEqual(page.evaluate("jdToGregorian(viewState.centerJd).year"), 1506)
        self.assertEqual(page.evaluate("viewState.orientation"), "vertical")
        page.select_option("#language", "en")
        self.assertEqual(page.evaluate("fmtYear(-1699999)"), "1.7M BC")

    def test_dynasty_file_keeps_axis_ticks(self):
        source = Path(__file__).resolve().parents[2] / "depot/中国史/历代脉络/中国朝代表.yaml"
        with tempfile.TemporaryDirectory() as tmp:
            self.run_browser(create_app(library_dir=Path(tmp)),
                             lambda page: self.check_dynasty_ticks(page, source), locale="zh-CN")

    def check_dynasty_ticks(self, page, source):
        page.click("#toolbar [data-action=files]")
        page.set_input_files("#local-file", str(source))
        page.wait_for_selector("#file-dialog", state="hidden")
        page.wait_for_function("allEvents.some(e => e.abstract === '原始社会')")
        def span():
            return page.evaluate("axisLength()/viewState.pxPerDay/YEAR")

        def check_prehistory():
            x, y = page.evaluate("""() => {
                const i = layoutItems.find(i => i.event.abstract === "原始社会");
                const t = (Math.max(i.t0,0) + Math.min(i.t1,axisLength()))/2;
                const c = i.cross + i.height/2;
                return viewState.orientation === "horizontal" ? [t,c] : [c,t];
            }""")
            box = page.locator(".ht-canvas").bounding_box()
            page.mouse.move(box["x"] + x, box["y"] + y)
            cells = page.locator(".ht-tooltip span")
            self.assertTrue(cells.evaluate_all("els => els.length > 0 && els.every(e => e.scrollWidth <= e.clientWidth)"))
            text = page.inner_text(".ht-tooltip")
            self.assertIn("公元前170万年", text)
            self.assertIn("公元前21世纪", text)
            self.assertIn("169.8万年", text)
            self.assertNotIn("100%", text)

        def check_chain():
            chain = page.evaluate("""() => {
                const chain = ["黄帝时期","夏朝","商朝","西周"].map(title =>
                    layoutItems.find(i => i.event.abstract === title));
                return chain.map((i,n) => [i.track, !n || chain[n-1].t1 === i.t0,
                    !n || chain[n-1].event.until === i.event.since]);
            }""")
            self.assertEqual(chain, [[chain[0][0], True, True]] * 4)

        initial = span()
        self.assertTrue(4000 < initial < 6000, initial)
        check_chain()
        check_prehistory()
        # Simulate the old default cache with the four dynasties split.
        page.wait_for_function("!layoutFiles.get(threads[0].source).busy")
        page.evaluate("""async () => {
            const source = threads[0].source;
            const ids = ["黄帝时期","夏朝","商朝","西周"].map(title =>
                allEvents.find(e => e.abstract === title).uuid);
            const s = layoutFiles.get(source);
            const tracks = s.tracks.map(t => ({events:t.events.filter(id => !ids.includes(id))}));
            ids.forEach((id,n) => tracks[[1,2,0,1][n]].events.push(id));
            await api("/api/layout?" + new URLSearchParams({source,revision:s.revision}), {
                method:"PUT",headers:{"Content-Type":"application/json"},
                body:JSON.stringify({version:1,tracks})
            });
        }""")
        page.reload()
        page.wait_for_function("layoutItems.some(i => i.event.abstract === '夏朝')")
        check_chain()
        self.assertTrue(page.evaluate("""() => {
            const find = name => layoutItems.find(i => i.event.abstract === name);
            const xia = find("夏朝"), shang = find("商朝");
            const ancient = find("黄帝时期"), pre = find("原始社会");
            const events = allEvents.filter(e => ["夏朝","商朝"].includes(e.abstract));
            const tracks = [{events:[{id:xia.event.uuid,manual:true}]},{events:[shang.event.uuid]}];
            const pinned = TimelineLayout.arrange(events, tracks, null, false, true);
            const added = TimelineLayout.arrange(events, [{events:[]},{events:[xia.event.uuid]}], null);
            return pinned.assignments.get(xia.event.uuid).track === 0 &&
                pinned.assignments.get(shang.event.uuid).track === 1 &&
                added.assignments.get(shang.event.uuid).track === 1 &&
                pre.track !== ancient.track && pre.t1 > ancient.t0 &&
                itemAt(shang.t0, shang.cross+2) === shang;
        }"""))
        self.assertTrue(page.evaluate("""layoutItems.some(i => i.event.abstract === "原始社会" &&
            i.t0 < 0 && i.t1 > 0)"""))
        page.click("#toolbar [data-action=fit]")
        self.assertGreater(span(), 1700000)
        # Restore a previously blank overview on the same running service.
        page.reload()
        page.wait_for_function("allEvents.some(e => e.abstract === '原始社会')")
        for orientation in ("horizontal", "vertical"):
            if orientation == "vertical":
                page.click("#toolbar [data-action=orientation]")
                page.evaluate("fitToView()")
            check_chain()
            check_prehistory()
            ticks = page.evaluate("""() => {
                const labels = [];
                const original = ctx.fillText;
                ctx.fillText = function(text, ...args) {
                    if (this.fillStyle === "#52525b" && this.globalAlpha === 1) labels.push(text);
                    original.call(this, text, ...args);
                };
                try { draw(); } finally { ctx.fillText = original; }
                return {years:axisLength()/viewState.pxPerDay/YEAR, labels};
            }""")
            self.assertGreater(ticks["years"], 1700000)
            self.assertGreaterEqual(len(set(ticks["labels"])), 3, ticks)
            self.assertIn("公元前100万", ticks["labels"])
            self.assertEqual(len(ticks["labels"]), len(set(ticks["labels"])))
            self.assertTrue(page.evaluate("""() => [1e-11, 1e-8, 1e-6, .0001, .01, 1].every(scale =>
                tickLayers(viewState.centerJd, scale, axisLength()).some(layer =>
                    layer.role !== "minor" && layer.ticks.length >= 2))"""))
        page.evaluate("""() => {
            const rect = canvas.getBoundingClientRect();
            for (let i = 0; i < 12; i++) canvas.dispatchEvent(new WheelEvent("wheel", {
                clientX:rect.x + rect.width/2, clientY:rect.y + rect.height/2,
                deltaY:-120, ctrlKey:true, cancelable:true
            }));
        }""")
        scale = page.evaluate("viewState.pxPerDay")
        self.assertAlmostEqual(page.evaluate("axisLength()/viewState.pxPerDay/YEAR"),
                               ticks["years"] / 1.2**12)
        page.reload()
        page.wait_for_function("allEvents.some(e => e.abstract === '原始社会')")
        self.assertEqual(page.evaluate("viewState.pxPerDay"), scale)
        self.assertTrue(page.evaluate("""tickLayers(viewState.centerJd, viewState.pxPerDay, axisLength())
            .some(l => l.role === "major" && l.ticks.length >= 2)"""))
        page.click("#toolbar [data-action=main-period]")
        self.assertAlmostEqual(span(), initial)
        page.click("#toolbar [data-action=fit]")
        page.keyboard.press("Home")
        self.assertAlmostEqual(span(), initial)
        self.assertEqual(page.evaluate("viewState.orientation"), "vertical")

    def test_legacy_leaders(self):
        from universal_history.service.file_library import read_events

        depot = Path(__file__).resolve().parents[2] / "depot/中国史"
        workspace = Workspace()
        for name in ("历代史/03-三国-事件", "历代脉络/中国朝代表", "历代史/03-三国-人物"):
            for event in read_events(depot / (name + ".yaml")):
                workspace.add(event)
        self.run_browser(create_app(workspace), self.check_legacy)

    def check_legacy(self, page):
        page.wait_for_function("allEvents.length === 170 && !needsSnapshot && !refreshTimer")
        page.evaluate("""() => {
            window.snapshot = () => Object.fromEntries(layoutItems.filter(i => !i.group)
              .map(i => [i.event.uuid, [i.track, Math.round((i.t0-i.anchor)*100)/100, Math.round((i.t1-i.t0)*100)/100, i.dot]]));
            viewState.axisOffset = 18;
            viewState.centerJd = gregorianToJd(208, 1, 1);
        }""")
        for vertical in (False, True):
            if vertical:
                page.click("#toolbar [data-action=orientation]")
            period_tracks = None
            for scale in (0.006, 0.04, 0.14, 0.9, 0.14):
                result = page.evaluate("""scale => {
                    viewState.pxPerDay = scale;
                    layout(); draw();
                    const first = JSON.stringify(snapshot());
                    const old = layoutItems.map(i => i.anchor);
                    viewState.centerJd -= 91/scale;
                    layout(); draw();
                    const stable = first === JSON.stringify(snapshot()) &&
                        layoutItems.every((i,k) => Math.abs(i.anchor-old[k]-91)<0.01);
                    viewState.centerJd += 91/scale;
                    layout(); draw();
                    const labels = layoutItems.filter(i => i.point && !i.bare);
                    return [stable, labels.every((i,k) => labels.slice(k+1).every(j =>
                      i.thread !== j.thread || i.track !== j.track || i.t1 <= j.t0 || j.t1 <= i.t0)),
                      labels.length > 0, layoutItems.reduce((n,i)=>n+(i.group?.length||1),0)];
                }""", scale)
                self.assertEqual(result, [True, True, scale > 0.01, 161])
                current = page.evaluate("""Object.fromEntries(layoutItems.filter(i => !i.point && !i.group)
                    .map(i => [TimelineLayout.key(i.event), i.track]))""")
                self.assertTrue(current)
                if period_tracks is None:
                    period_tracks = current
                self.assertEqual(current, period_tracks)
            old = page.evaluate("snapshot()")
            parent = page.evaluate("allEvents.find(e=>e.abstract==='赤壁之战')")
            start = JDNTimestamp.from_ymd(208, 9, 9).value
            payload = {"source": parent["source"], "since": start, "until": start,
                       "labels": {"title": ["probe"], "part_of": [parent["uuid"]]}}
            url = page.url + "api/events"
            saved = page.request.post(url, data=payload)
            self.assertTrue(saved.ok)
            uid = saved.json()["uuid"]
            page.wait_for_function("id => layoutItems.some(i=>i.event.uuid===id && i.linked)", arg=uid)
            self.assertTrue(page.evaluate("""id => {
              const i = layoutItems.find(x => x.event.uuid===id);
              const p = layoutItems.find(x => x.event.uuid===i.event.part_of[0]);
              return i.dot === p.cross + ITEM_H/2 &&
                (viewState.orientation === "horizontal" ? itemAt(i.anchor,i.dot) : itemAt(i.dot,i.anchor)) === i;
            }""", uid))
            tip = page.evaluate("""id => {
                const i = layoutItems.find(x => x.event.uuid === id);
                showTips(viewState.orientation === "horizontal"
                    ? {x:i.anchor,y:i.dot} : {x:i.dot,y:i.anchor});
                return [...tooltip.children].map(row => row.innerText);
            }""", uid)
            self.assertEqual(len(tip), 2)
            self.assertIn("probe", tip[0])
            self.assertIn("Part of 赤壁之战", tip[1])
            self.assertNotIn(".his", "".join(tip))
            current = page.evaluate("snapshot()")
            for key, value in old.items():
                self.assertEqual(value, current[key])
            self.check_repaint(page, tolerance=2)
            self.assertTrue(page.request.delete(url + "/" + uid).ok)
            page.wait_for_function("allEvents.length===170")
            self.assertEqual(old, page.evaluate("snapshot()"))
            self.check_repaint(page, tolerance=2)

    def test_dense_group_and_manual_card(self):
        workspace = Workspace()
        date = JDNTimestamp.from_year(2000)
        for i in range(50):
            workspace.add(Event(f"p{i}", "Dense", date, date, "event", {"title": [f"Entry {i}"]}))
        self.run_browser(create_app(workspace), self.check_dense)

    def check_dense(self, page):
        page.wait_for_function("allEvents.length === 50")
        page.click("#toolbar [data-action=fit]")
        page.evaluate("window.cluster = layoutItems.find(i => i.group)")
        self.assertTrue(page.evaluate("cluster.group.length > 1"))
        self.assertEqual(page.evaluate("""() => {
            showTips({x:cluster.anchor, y:cluster.cross+5});
            return tooltip.children.length;
        }"""), 3)
        self.assertIn("events", page.inner_text(".ht-tooltip"))
        self.assertEqual(page.evaluate("""new Set(layoutItems.flatMap(i =>
            (i.group || [i.event]).map(e => e.uuid))).size"""), 50)
        box = page.locator(".ht-canvas").bounding_box()
        x, y = page.evaluate("[cluster.x + cluster.w/2, cluster.y + cluster.h/2]")
        page.mouse.click(box["x"]+x, box["y"]+y)
        page.wait_for_selector("#text-dialog.open")
        self.assertEqual(page.locator("#text-body .menu-item").count(), page.evaluate("cluster.group.length"))
        page.locator('#text-dialog [data-close="text-dialog"]').last.click()
        page.evaluate("""() => {
            window.card = layoutItems.find(i => i.point && i.w > 10);
            window.anchorTime = card.event.since;
        }""")
        x, y = page.evaluate("[card.x + card.w/2, card.y + card.h/2]")
        page.mouse.move(box["x"]+x, box["y"]+y)
        page.keyboard.down("Alt")
        page.mouse.down()
        page.mouse.move(box["x"]+x+55, box["y"]+y, steps=4)
        page.mouse.up()
        page.keyboard.up("Alt")
        self.assertTrue(page.evaluate("""layoutItems.some(i => i.event.uuid === card.event.uuid &&
            i.anchor === card.anchor && i.event.since === anchorTime && i.x > card.x + 50)"""))
        self.assertTrue(page.evaluate("timeline.hasPins('Dense')"))

    def test_live_canvas(self):
        workspace = Workspace()
        for source in ["One", "Two", "Three"]:
            date = JDNTimestamp.from_year(2000)
            workspace.add(Event(source, source, date, date, "event", {"title": [source]}))
        self.run_browser(create_app(workspace), self.check_pixels)

    def check_pixels(self, page):
        page.wait_for_function("bands.length === 3 && !needsSnapshot && !applyingChanges && !refreshTimer")
        api = page.url + "api/events"
        for vertical in (False, True):
            if vertical:
                page.click("#toolbar [data-action=orientation]")
            page.click("#toolbar [data-action=fit]")
            page.evaluate("""() => {
                window.oldItem = layoutItems.find(i => i.event.uuid === "One");
                window.oldBands = bands;
            }""")
            box = page.locator(".ht-canvas").bounding_box()
            x, y = page.evaluate("[oldItem.x + 5, oldItem.y + 5]")
            page.mouse.move(box["x"] + x, box["y"] + y)
            self.assertTrue(page.is_visible(".ht-guides"))
            event = page.request.get(api + "/One").json()
            event.pop("revision")
            event.pop("uuid")
            event["labels"]["title"] = ["Overlap"]
            created = page.request.post(api, data=event).json()
            uid = created["uuid"]
            page.wait_for_function("layoutItems.length === 4")
            self.assertTrue(page.evaluate("layoutItems.at(-1).track !== oldItem.track"))
            self.assertTrue(page.evaluate("layoutItems.includes(oldItem) && bands === oldBands"))
            self.assertTrue(page.is_visible(".ht-guides"))
            self.check_repaint(page)
            event["uuid"] = uid
            event["since"] = JDNTimestamp.from_ymd(2000, 3, 1).value
            event["until"] = JDNTimestamp.from_ymd(2000, 4, 1).value
            event["labels"]["title"] = ["Moved"]
            self.assertTrue(page.request.post(api, data=event).ok)
            page.wait_for_function("layoutItems.some(i => i.event.abstract === 'Moved')")
            self.check_repaint(page)
            self.assertTrue(page.request.delete(api + "/" + uid).ok)
            page.wait_for_function("layoutItems.length === 3")
            self.assertTrue(page.evaluate("layoutItems.includes(oldItem) && bands === oldBands"))
            self.assertTrue(page.is_visible(".ht-guides"))
            self.check_repaint(page)
            page.mouse.move(box["x"]+31, box["y"]+32)
            page.mouse.down()
            page.mouse.move(box["x"]+59, box["y"]+60)
            page.mouse.up()
            self.assertTrue(page.evaluate("""layoutItems.every(i => i.event.uuid !== oldItem.event.uuid ||
                (i.track === oldItem.track && Math.abs(i.anchor - oldItem.anchor - 28) < 0.01))"""))
            page.evaluate("window.oldBands = bands; window.oldItem = layoutItems.find(i => i.event.uuid === 'One')")
            page.evaluate("queueChange({type: 'resync'})")
            page.wait_for_function("!needsSnapshot && !applyingChanges && !refreshTimer")
            self.assertTrue(page.evaluate("layoutItems.includes(oldItem) && bands === oldBands"))

    def check_repaint(self, page, tolerance=0):
        # Fractional lines clipped by the dirty rectangle may differ in AA rounding.
        self.assertTrue(page.evaluate("""tolerance => {
            const partial = ctx.getImageData(0,0,canvas.width,canvas.height).data;
            draw();
            const full = ctx.getImageData(0,0,canvas.width,canvas.height).data;
            return full.every((value,i) => Math.abs(value - partial[i]) <= tolerance);
        }""", tolerance))

    def test_language_switch_keeps_draft(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.run_browser(create_app(library_dir=Path(tmp)), self.check_language, "zh-CN")

    def check_language(self, page):
        self.assertEqual(page.inner_text("#browse"), "浏览")
        self.assertEqual(page.evaluate("fmtYear(0)"), "公元前1")
        self.assertEqual(page.evaluate("tr('Untranslated {n}', {n:3})"), "Untranslated 3")
        page.click("#toolbar [data-action=files]")
        page.fill("#new-name", "File.json")
        page.click("#create-file")
        page.fill("#ed-event", "Title")
        page.click("#preview")
        page.wait_for_selector("#note-preview p")
        page.click("#live-toggle")
        state = "[viewState.centerJd, viewState.pxPerDay, editorDirty, selectionVersion]"
        before = page.evaluate(state)
        page.select_option("#language", "en")
        self.assertEqual(page.inner_text("#browse"), "Browse")
        self.assertEqual(page.inner_text("#live-toggle"), "Resume updates")
        self.assertEqual(page.evaluate("fmtYear(0)"), "1 BC")
        self.assertEqual(page.evaluate(state), before)
        page.select_option("#language", "zh-CN")
        self.assertEqual(page.inner_text("#live-toggle"), "恢复更新")
        self.assertEqual(page.inner_text("#note-preview p"), "Title")
        self.assertEqual(page.input_value("#ed-event"), "Title")
        self.assertIn("File.json", page.inner_text("#owner-path"))
        page.select_option("#language", "en")
        page.reload()
        self.assertEqual(page.get_attribute("html", "lang"), "en")
        self.assertEqual(page.inner_text("#browse"), "Browse")

    def test_markdown_note(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.run_browser(create_app(library_dir=Path(tmp)), self.check_markdown)

    def check_markdown(self, page):
        page.click("#toolbar [data-action=files]")
        page.fill("#new-name", "notes.his")
        page.click("#create-file")
        text = "# Archive\n\n**Alice** went to Rome."
        page.fill("#ed-event", text)
        page.click("#preview")
        page.wait_for_selector("#note-preview strong")
        page.click("#preview")
        page.route("**/api/agent/analyze", lambda route: route.fulfill(json={"fragments": [
            {"action": "Journey", "quote": text, "time": "", "places": ["Rome"],
             "people": [{"name": "Alice", "role": "traveler"}]}]}))
        page.once("dialog", lambda dialog: dialog.accept())
        page.click("#analyze")
        page.click("#analysis button:first-of-type")
        self.assertEqual(page.input_value("#ed-people"), "Alice")
        self.assertEqual(page.input_value("#ed-event"), text)
        page.click("#ed-apply")
        page.wait_for_selector("#page-details h3")
        self.assertEqual(page.inner_text("#page-details h3"), "Archive")
        page.click("#page-details button")
        page.wait_for_selector("#matches button")
        self.assertIn("Same people", page.inner_text("#match-count"))
        page.check("#undated")
        page.click("#matches button")
        page.wait_for_selector("#page-details h3")
        page.click("[data-tab=content]")
        page.wait_for_selector("#page-content strong")
        page.click("#ed-edit")
        page.wait_for_selector("#ed-event")
        self.assertEqual(page.input_value("#ed-event"), text)
        self.assertTrue(page.is_visible("#page-content #ed-event"))
        page.fill("#page-content #ed-brief", "A new summary")
        page.fill("#ed-event", "**Revised**")
        page.click("[data-tab=details]")
        page.fill("#ed-title", "Second edition")
        page.click("[data-tab=content]")
        self.assertEqual(page.input_value("#ed-event"), "**Revised**")
        page.click("#ed-apply")
        page.wait_for_selector("#page-content strong")
        self.assertEqual(page.inner_text("#page-content strong"), "Revised")
        self.assertIn("A new summary", page.inner_text("#page-content"))
        page.click("[data-tab=details]")
        self.assertEqual(page.inner_text("#page-details h3"), "Second edition")
        page.click("#ed-edit")
        page.wait_for_selector("#page-details #ed-title")
        for width in (1280, 330):
            page.set_viewport_size({"width": width, "height": 780})
            self.assertTrue(page.locator(".radio-grid").evaluate("""grid =>
                grid.scrollWidth <= grid.clientWidth && [...grid.children].every(label =>
                    label.offsetHeight < 40 && label.querySelector('input').offsetWidth < 24)
            """))
        page.click("#ed-cancel")
        page.wait_for_selector("#page-details h3")

    def test_yaml_document(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            self.run_browser(create_app(library_dir=root), lambda page: self.check_document(page, root))

    def check_document(self, page, root):
        page.click("#toolbar [data-action=files]")
        page.fill("#new-name", "story.md")
        page.click("#create-file")
        page.click("#open-document")
        page.fill("#document-body", "# Free writing\n\nA passage.")
        page.click("#document-save")
        page.wait_for_selector("#document-dialog", state="hidden")
        page.click("#open-document")
        page.locator("#document-body").evaluate("el => el.setSelectionRange(16, 26)")
        page.click("#document-cite")
        page.fill("#ed-title", "One")
        page.fill("#ed-time", "1399/1402")
        page.fill("#ed-event", "Event note")
        page.click("#ed-apply")
        page.wait_for_selector("#page-details h3")
        page.click('[data-tab="content"]')
        page.wait_for_selector("#page-content h1")
        self.assertIn("Event note", page.inner_text("#page-content"))
        self.assertEqual((root / "story.md").read_text(encoding="utf8"), "# Free writing\n\nA passage.")
        self.assertIn("1399/1402", (root / "story.md.yaml").read_text(encoding="utf8"))
        page.click("#page-content .evidence-link")
        self.assertEqual(page.locator("#document-body").evaluate(
            "el => el.value.slice(el.selectionStart, el.selectionEnd)"), "A passage.")
        page.fill("#document-body", "Draft")
        (root / "story.md").write_text("External", encoding="utf8")
        page.click("#document-save")
        page.wait_for_function("document.querySelector('#document-status').textContent.includes('changed')")
        self.assertEqual(page.input_value("#document-body"), "Draft")

    def test_import_and_ownership(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            app = create_app(file_library=AllowedFileLibrary([root]), library_dir=root)
            self.run_browser(app, lambda page: self.check_imports(page, root))

    def check_imports(self, page, root):
        page.click("#toolbar [data-action=files]")
        page.fill("#new-name", "first.his")
        page.click("#create-file")
        page.wait_for_selector("#ed-title")
        self.assertIn("first.his", page.inner_text("#owner-path"))
        page.fill("#ed-title", "Example")
        page.fill("#ed-time", "2001-01-01")
        page.fill("#ed-event", "Body, with details")
        page.click("#ed-apply")
        page.wait_for_selector("#page-details h3")
        self.assertNotIn("Body", page.inner_text("#page-details"))
        page.click("[data-tab=content]")
        page.wait_for_selector("#page-content .detail-value")
        self.assertIn("Body, with details", page.inner_text("#page-content"))
        page.click("#ed-close")
        page.click("#toolbar [data-action=files]")
        page.locator(".file-item").filter(has_text="first.his").get_by_text("Reload").click()
        page.wait_for_selector("#file-dialog", state="hidden")
        page.click("#toolbar [data-action=files]")
        page.set_input_files("#local-file", {"name": "device.json", "mimeType": "application/json",
                                             "buffer": b'[{"uuid":"d","labels":{"title":["Device"]}}]'})
        page.wait_for_selector("#file-dialog", state="hidden")
        page.click("#toolbar [data-action=editor]")
        self.assertEqual(page.input_value("#ed-source"), "")
        page.select_option("#ed-source", str(root / "device.json"))
        page.fill("#ed-title", "Second")
        page.fill("#ed-time", "2002-02-02")
        page.click("#ed-apply")
        page.wait_for_selector("#page-details h3")
        self.assertIn("Second", (root / "device.json").read_text())
        self.assertNotIn("Second", (root / "first.his").read_text())
        page.click("#ed-close")
        headers = {"Access-Control-Allow-Origin": "*"}
        page.route("https://example.test/api/list", lambda r: r.fulfill(
            json={"files": [{"name": "published.json", "path": "History/published.json",
                             "url": "download/1"}]}, headers=headers))
        page.route("https://example.test/api/download/1", lambda r: r.fulfill(
            json=[{"uuid": "p", "labels": {"title": ["Published"]}}], headers=headers))
        page.route("https://raw.githubusercontent.com/org/repo/main/raw.json", lambda r: r.fulfill(
            json=[{"uuid": "g", "labels": {"title": ["GitHub"]}}], headers=headers))
        page.click("#toolbar [data-action=files]")
        page.fill("#remote-url", "https://example.test/api/list")
        page.click("#fetch-list")
        page.locator("#file-list summary", has_text="History").click()
        page.get_by_text("Import copy", exact=True).click()
        page.wait_for_selector("#file-dialog", state="hidden")
        page.click("#toolbar [data-action=files]")
        page.fill("#remote-url", "https://github.com/org/repo/blob/main/raw.json")
        page.click("#fetch-file")
        page.wait_for_selector("#file-dialog", state="hidden")
        self.assertIn("Published", (root / "published.json").read_text())
        self.assertIn("GitHub", (root / "raw.json").read_text())

    def test_thread_layout_and_crosshair(self):
        workspace = Workspace()
        for source in ("First", "Second", "Third"):
            workspace.add(Event(source, source, JDNTimestamp.from_year(-2),
                                JDNTimestamp.from_year(3), "event", {"title": [source]}))
        app = create_app(workspace)
        self.run_browser(app, self.check_timeline)

    def check_timeline(self, page):
        page.wait_for_function("bands.length === 3")
        for vertical in (False, True):
            if vertical:
                page.click("#toolbar [data-action=orientation]")
            page.click("#toolbar [data-action=fit]")
            box = page.locator(".ht-canvas").bounding_box()
            x, y, w, h = (box[k] for k in ("x", "y", "width", "height"))
            for dx, dy in ((6, 6), (w-6, 6), (6, h-6), (w-6, h-6)):
                page.mouse.move(x+dx, y+dy)
                tip = page.locator(".ht-tooltip").bounding_box()
                self.assertIsNotNone(tip, (dx, dy))
                self.assertTrue(x <= tip["x"] <= x+w-tip["width"])
                self.assertTrue(y <= tip["y"] <= y+h-tip["height"])
            px, py = page.evaluate("""() => {
                const i = layoutItems[0];
                return [i.x + i.w/2, i.y + i.h/2];
            }""")
            page.mouse.move(x+px, y+py)
            text = page.inner_text(".ht-tooltip")
            self.assertEqual(page.locator(".ht-tooltip > div").count(), 2)
            self.assertNotIn("memory only", text)
            self.assertIn("%", text)
            self.assertIn("Year 3 / 6", text)
            self.assertIn("3 BC", text)
            page.keyboard.down("Shift")
            comparison = page.inner_text(".ht-tooltip")
            self.assertEqual(page.locator(".ht-tooltip > div").count(), 4)
            for name in ("First", "Second", "Third"):
                self.assertIn(name, comparison)
            page.keyboard.up("Shift")
            self.assertTrue(page.evaluate("""bands.every(b => {
                const cross = b.start + b.bandSize/2;
                return (viewState.orientation === "horizontal"
                    ? threadAt(1, cross) : threadAt(cross, 1)) === b.thread;
            })"""))
            for index in (1, 0):
                at = page.evaluate(f"dividers[{index}].at")
                px, py = (x+at, y+h/2) if vertical else (x+w/2, y+at)
                page.mouse.move(px, py)
                page.mouse.down()
                page.mouse.move(px + (24 if vertical else 0), py + (0 if vertical else 24))
                self.assertTrue(page.is_hidden(".ht-guides"))
                page.mouse.up()
                self.assertAlmostEqual(page.evaluate(f"dividers[{index}].at"), at+24, delta=1)
        before = page.evaluate("dividers.map(d => d.at)")
        page.reload()
        page.wait_for_function("bands.length === 3")
        self.assertEqual(page.evaluate("dividers.map(d => d.at)"), before)
        page.click("#tips")
        page.mouse.move(x+25, y+25)
        self.assertTrue(page.is_hidden(".ht-guides"))

    def run_browser(self, app, check, locale="en-US", instrument=True):
        app.mount("/", StaticFiles(directory=str(_WEB_DIR), html=True))
        server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        with socket.socket() as sock, sync_playwright() as pw:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            def serve():
                # Use a socket selector for this in-process HTTP fixture. Windows
                # Proactor can miss connection_lost on a reset keep-alive socket.
                loop = asyncio.SelectorEventLoop()
                try:
                    loop.run_until_complete(server.serve(sockets=[sock]))
                    loop.run_until_complete(loop.shutdown_asyncgens())
                    loop.run_until_complete(loop.shutdown_default_executor())
                finally:
                    loop.close()

            worker = threading.Thread(target=serve, daemon=True)
            worker.start()
            try:
                browser = pw.chromium.launch(channel=os.getenv("UH_BROWSER"))
                page = browser.new_page(locale=locale, viewport={"width": 1200, "height": 760})
                if instrument:
                    instrument_timeline(page, _WEB_DIR)
                page.set_default_timeout(5000)
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                # Repeated pixel reads can switch Chrome from GPU to CPU mid-test.
                page.add_init_script("""const getContext=HTMLCanvasElement.prototype.getContext;
                    HTMLCanvasElement.prototype.getContext=function(type, options) {
                        return getContext.call(this, type, {...options, willReadFrequently:true});
                    };""")
                page.goto(f"http://127.0.0.1:{sock.getsockname()[1]}")
                try:
                    check(page)
                    self.assertFalse(errors)
                finally:
                    page.close()
                    browser.close()
            finally:
                server.should_exit = True
                worker.join(timeout=5)
                self.assertFalse(worker.is_alive(), "Disconnected tabs blocked shutdown")
