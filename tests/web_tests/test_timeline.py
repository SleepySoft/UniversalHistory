"""Browser regression checks. See README for the optional Playwright dependency."""
from __future__ import annotations

import os
import socket
import threading
import tempfile
from pathlib import Path
import unittest

import uvicorn
from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright

from universal_history import Event, JDNTimestamp, Workspace
from universal_history.service.__main__ import _WEB_DIR
from universal_history.service.agent_api import create_app
from universal_history.service.file_library import AllowedFileLibrary


class TimelineTest(unittest.TestCase):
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
        event = page.request.get(page.url + "api/events/" + uid).json()
        event["labels"]["title"] = ["Updated elsewhere"]
        self.assertTrue(page.request.post(page.url + "api/events?persist=true", data=event).ok)
        page.click("#ed-apply")
        page.wait_for_function("document.querySelector('#editor-error').textContent.includes('changed')")
        self.assertEqual(page.input_value("#ed-title"), "Edited locally")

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
            box = page.locator("#canvas").bounding_box()
            x, y = page.evaluate("[oldItem.x + 5, oldItem.y + 5]")
            page.mouse.move(box["x"] + x, box["y"] + y)
            self.assertTrue(page.is_visible("#guides"))
            event = page.request.get(api + "/One").json()
            event.pop("revision")
            event.pop("uuid")
            event["labels"]["title"] = ["Overlap"]
            created = page.request.post(api, data=event).json()
            uid = created["uuid"]
            page.wait_for_function("layoutItems.length === 4")
            self.assertTrue(page.evaluate("layoutItems.at(-1).track !== oldItem.track"))
            self.assertTrue(page.evaluate("layoutItems.includes(oldItem) && bands === oldBands"))
            self.assertTrue(page.is_visible("#guides"))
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
            self.assertTrue(page.is_visible("#guides"))
            self.check_repaint(page)
            page.evaluate("queueChange({type: 'resync'})")
            page.wait_for_function("!needsSnapshot && !applyingChanges && !refreshTimer")
            self.assertTrue(page.evaluate("layoutItems.includes(oldItem) && bands === oldBands"))

    def check_repaint(self, page):
        self.assertTrue(page.evaluate("""() => {
            const partial = canvas.toDataURL();
            draw();
            return partial === canvas.toDataURL();
        }"""))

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
            json={"files": [{"name": "published.json", "url": "download/1"}]}, headers=headers))
        page.route("https://example.test/api/download/1", lambda r: r.fulfill(
            json=[{"uuid": "p", "labels": {"title": ["Published"]}}], headers=headers))
        page.route("https://raw.githubusercontent.com/org/repo/main/raw.json", lambda r: r.fulfill(
            json=[{"uuid": "g", "labels": {"title": ["GitHub"]}}], headers=headers))
        page.click("#toolbar [data-action=files]")
        page.fill("#remote-url", "https://example.test/api/list")
        page.click("#fetch-list")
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
            box = page.locator("#canvas").bounding_box()
            x, y, w, h = (box[k] for k in ("x", "y", "width", "height"))
            for dx, dy in ((6, 6), (w-6, 6), (6, h-6), (w-6, h-6)):
                page.mouse.move(x+dx, y+dy)
                tip = page.locator("#tooltip").bounding_box()
                self.assertIsNotNone(tip, (dx, dy))
                self.assertTrue(x <= tip["x"] <= x+w-tip["width"])
                self.assertTrue(y <= tip["y"] <= y+h-tip["height"])
            px, py = page.evaluate("""() => {
                const i = layoutItems[0];
                return [i.x + i.w/2, i.y + i.h/2];
            }""")
            page.mouse.move(x+px, y+py)
            text = page.inner_text("#tooltip")
            self.assertIn("Year 3 / 6", text)
            self.assertIn("3 BC", text)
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
                self.assertTrue(page.is_hidden("#guides"))
                page.mouse.up()
                self.assertAlmostEqual(page.evaluate(f"dividers[{index}].at"), at+24, delta=1)
        before = page.evaluate("dividers.map(d => d.at)")
        page.reload()
        page.wait_for_function("bands.length === 3")
        self.assertEqual(page.evaluate("dividers.map(d => d.at)"), before)
        page.click("#tips")
        page.mouse.move(x+25, y+25)
        self.assertTrue(page.is_hidden("#guides"))

    def run_browser(self, app, check):
        app.mount("/", StaticFiles(directory=str(_WEB_DIR), html=True))
        server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
        with socket.socket() as sock, sync_playwright() as pw:
            sock.bind(("127.0.0.1", 0))
            sock.listen()
            worker = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            worker.start()
            try:
                browser = pw.chromium.launch(channel=os.getenv("UH_BROWSER"))
                page = browser.new_page(viewport={"width": 1200, "height": 760})
                page.set_default_timeout(5000)
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(f"http://127.0.0.1:{sock.getsockname()[1]}")
                check(page)
                self.assertFalse(errors)
                browser.close()
            finally:
                server.should_exit = True
                worker.join(timeout=5)
                self.assertFalse(worker.is_alive(), "Disconnected tabs blocked shutdown")
