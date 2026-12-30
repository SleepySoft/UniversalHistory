"""White-box probes for browser tests only. Never shipped with the widget."""
from pathlib import Path


def instrument_timeline(page, web: Path):
    source = (web / "history-timeline/history-timeline.js").read_text(encoding="utf8")
    marker = "    // Public API."
    assert source.count(marker) == 1
    probe = """
    Object.assign(window, {canvas, ctx, guides, tooltip, axisLength, direction, BASE, ITEM_H,
      TRACK_GAP, YEAR, tickLayers, gregorianToJd, jdToGregorian, timeToAxis, usToJd,
      trackPlans, zoomHistory, viewState, TimelineLayout, itemAt, threadAt, showTips, fmtYear});
    Object.defineProperties(window, {
      layoutItems:{get:()=>layoutItems}, bands:{get:()=>bands}, dividers:{get:()=>dividers},
      resizing:{get:()=>resizing},
      layout:{get:()=>layout,set:fn=>layout=fn}, draw:{get:()=>draw,set:fn=>draw=fn}
    });
    """
    page.route("**/history-timeline/history-timeline.js", lambda route: route.fulfill(
        body=source.replace(marker, probe + marker), content_type="text/javascript; charset=utf-8"))
