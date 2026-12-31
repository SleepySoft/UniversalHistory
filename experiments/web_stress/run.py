"""Run from UniversalHistory with python -m experiments.web_stress.run."""
from __future__ import annotations

import argparse
import asyncio
from contextlib import contextmanager
from datetime import date, timedelta
import json
import os
from pathlib import Path
import random
import shutil
import socket
from tempfile import TemporaryDirectory
import threading
from time import perf_counter, sleep

from fastapi.staticfiles import StaticFiles
from playwright.sync_api import sync_playwright
import uvicorn

from .instrument import instrument_timeline
from universal_history.service.__main__ import _WEB_DIR
from universal_history.service.agent_api import create_app

HERE = Path(__file__).resolve().parent
DEPOT = HERE.parents[1] / "depot/中国史"


def prepare(root, size, kind, sources, inside=None):
    if size == 0:
        for title in ("三国时期事件", "中国朝代表", "三国时期人物"):
            source = DEPOT / ("三国" if title.startswith("三国") else "") / (title + ".yaml")
            shutil.copyfile(source, root / source.name)
        return
    rng = random.Random(1097)
    rows = []
    for i in range(size):
        if inside is None:
            start = date(1800, 1, 1) + timedelta(days=rng.randrange(146097))
        elif i < inside:
            # Stay inside even at maximum zoom, including year-long periods.
            start = date(1997, 1, 1) + timedelta(days=rng.randrange(6 * 365))
        else:
            start = date(1800, 1, 1) + timedelta(days=rng.randrange(150 * 365))
        raw = start.isoformat()
        if i % 10 < 3:
            raw += "/" + (start + timedelta(days=rng.randint(7, 365))).isoformat()
        title = f"沿海州县地方史料编纂记录 {i}"
        if kind == "yaml":
            rows.append(f"  - id: e{i}\n    title: {title}\n    time: '{raw}'\n")
        else:
            rows.append({"uuid": f"e{i}", "labels": {"time": [raw], "title": [title]}})
    for i in range(sources):
        part = rows[i*size//sources:(i+1)*size//sources]
        path = root / f"sample{i}.{kind}"
        path.write_text("events:\n" + "".join(part) if kind == "yaml" else
                        json.dumps(part, ensure_ascii=False), encoding="utf8")


@contextmanager
def serve(root):
    app = create_app(library_dir=root)
    app.mount("/", StaticFiles(directory=str(_WEB_DIR), html=True))
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()

        def worker():
            loop = asyncio.SelectorEventLoop()
            try:
                loop.run_until_complete(server.serve(sockets=[sock]))
                loop.run_until_complete(loop.shutdown_default_executor())
            finally:
                loop.close()

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        try:
            for _ in range(500):
                if server.started:
                    break
                sleep(.01)
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            server.should_exit = True
            thread.join(10)


def run(browser, url, size, args):
    page = browser.new_page(locale="zh-CN", viewport={"width": 1440, "height": 900})
    instrument_timeline(page, _WEB_DIR)
    page.set_default_timeout(180000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        catalog = page.request.get(url + "/api/files").json()["files"]
        start = perf_counter()
        total = 0
        for item in catalog:
            response = page.request.post(url + "/api/files/load", data={"file_id":item["id"]})
            if not response.ok:
                raise RuntimeError(response.text())
            total += response.json()["event_count"]
        if total != (size or 175):
            raise ValueError(f"Unexpected fixture size {total}")
        record = {"n":total, "sources":len(catalog), "format":args.format if size else "his", "samples":args.samples,
                  "browser":browser.version, "load_ms":round(1000*(perf_counter()-start)), "views":[]}
        if args.inside is not None:
            record["inside"] = args.inside
        print(f"{total} loaded {record['load_ms']} ms", flush=True)
        page.goto(url + "/?year=" + ("2000" if size else "208") + "&years=20")
        page.wait_for_function("""n => allEvents.length === n && layoutItems.length &&
            !needsSnapshot && !refreshTimer && !applyingChanges""", arg=total)
        record["page_ms"] = page.evaluate("Math.round(performance.now())")
        page.wait_for_function("""threads.every(t => !layoutFiles.get(t.source).busy)""")
        if page.evaluate("threads.some(t=>!!layoutFiles.get(t.source).error)"):
            raise RuntimeError("Layout write failed")
        record["ready_ms"] = page.evaluate("Math.round(performance.now())")
        print("page", record["page_ms"], "saved", record["ready_ms"], flush=True)
        if size:
            record["writes"] = page.evaluate((HERE / "live.js").read_text(encoding="utf8"))
            print(record["writes"], flush=True)
        for span in args.spans:
            view = page.evaluate((HERE / "motion.js").read_text(encoding="utf8"),
                                 {"span":span, "vertical":args.vertical, "samples":args.samples})
            record["views"].append(view)
            print(span, "visible", view["visible"], "fps / handler p95",
                  [(view[a]["fps"], view[a]["handler"]["p95"]) for a in ("pan","zoom","uncachedZoom")], flush=True)
        if errors:
            raise RuntimeError(errors)
        return record
    finally:
        page.context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sizes", nargs="+", type=int, default=[0, 1000, 3000, 5000, 10000, 20000])
    parser.add_argument("--spans", nargs="+", type=int, default=[20, 440])
    parser.add_argument("--samples", type=int, default=32)
    parser.add_argument("--sources", type=int, default=1)
    parser.add_argument("--inside", type=int, help="Place N events near 2000 and the rest before 1952")
    parser.add_argument("--vertical", action="store_true")
    parser.add_argument("--format", choices=["json", "yaml"], default="json")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if (args.samples < 1 or min(args.spans) <= 0 or args.sources < 1
            or any(n and n < args.sources for n in args.sizes)):
        parser.error("Use positive samples and spans, and at least one record per source")
    if args.inside is not None and (args.spans != [20] or not 0 < args.inside <= min(args.sizes)):
        parser.error("--inside requires --spans 20 and a positive count within every synthetic size")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.getenv("UH_BROWSER"))
        for size in args.sizes:
            with TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                prepare(root, size, args.format, args.sources, args.inside)
                with serve(root) as url:
                    result = run(browser, url, size, args)
                    with args.out.open("a", encoding="utf8") as f:
                        print(json.dumps(result), file=f)
        browser.close()


if __name__ == "__main__":
    main()
