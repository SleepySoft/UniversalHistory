# UniversalHistory

A web timeline for comparing historical events across multiple threads. The Python 3.10+ service exposes REST and WebSocket endpoints and serves the Canvas workspace. See the [Chinese guide](README.zh_CN.md) for interactions and [archived desktop guide](recycled/README.md) for migration context.

## Run locally

From this directory in a virtual environment, replace the sample data path with your own if needed.

```bash
python -m pip install -e ".[test]"
python -m universal_history --allow-root ../History/depot
```

Open [the workspace](http://127.0.0.1:8000/), choose **Open files**, then **Fit to view**. Edits can overwrite allowed files. Use copies when experimenting. Keep the unauthenticated service on localhost.

Drag the axis or thread dividers to resize regions. Use **Crosshair** to inspect dates, event summaries and elapsed years. Drag to pan and use Ctrl + wheel to zoom.

## Files and ownership

**Open files** lists authorized paths for in-place editing. Creating a new file, importing from your device, importing an HTTPS or GitHub URL, and selecting a file from **Browse API** use the server library (`~/.universal-history/files`, configurable with `--library-dir`). Imports are editable copies up to 16 MiB. The original stays unchanged. See the [catalog contract](docs/file-access.md).

**New event** asks for a destination. Creating inside a thread uses its bound file. Existing events retain their owner. Select an event for metadata and open **Content** for the full text.

## Agent entry

Use the [entry skill](SKILL/universal-history-entry/SKILL.md) or fetch it from `GET /api/agent/skill`. The append-only endpoint `POST /api/agent/events` previews by default. Set `dry_run` to false to persist a verified batch of up to 100 events to one loaded source. **Live** pauses incoming view updates without stopping writes. Resume to apply buffered additions, edits and deletions by UUID. Only affected time spans are repainted. Unchanged events keep their tracks, and the viewport, crosshair and drafts stay in place. Reconnection or queue overflow triggers index reconciliation.

Browse supports full-text search, undated records and exact label matches. Write accepts Markdown without a date. [Optional analysis](docs/spec/how/17-historical-evidence.md) uses UH_AI_URL (full chat completions endpoint), UH_AI_MODEL and optionally UH_AI_KEY. Only an explicit request sends the body to the configured service.

Run the [standalone CLI](SKILL/universal-history-entry/scripts/uh.py) with Python 3.10+. Set `UH_URL` to the running workspace URL if it differs from http://127.0.0.1:8000. Use `/?year=211&years=46` to open a 46-year view centered on 211.

```bash
python SKILL/universal-history-entry/scripts/uh.py sources
python SKILL/universal-history-entry/scripts/uh.py search Rome --limit 10
python SKILL/universal-history-entry/scripts/uh.py batch --source example.json events.json
```

Both `add` and `batch` preview the target path, dates and duplicates. Append `--commit` to save.

## Reading dense timelines

Duration titles stay inside the visible interval. Zoom from point markers to compact and full cards. Click a count badge to browse overflow. Pan without repacking, or select **View → Optimize layout** to reclaim gaps. Alt-drag a card to pin its position without changing its date. Use Shift to compare threads and Space to freeze a tooltip.

## Tests and packaging

Run `python -m unittest discover -s tests -v`. See [browser tests](docs/testing.md) for the separate Playwright suite. To bundle the server with PyInstaller installed, run `pyinstaller packaging/service.spec`.
