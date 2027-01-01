# UniversalHistory

The [COVID-19 guide](./depot/专题史/公共卫生史/COVID-19导读.md) connects 169 draft records on Wuhan, the Diamond Princess, international spread and changes in public health policy. The [chronology](./depot/专题史/公共卫生史/COVID-19年表.md) links to the sources for each entry.

The [world history guide](depot/世界史/README.md) uses country-specific starting dates. Modern history and cross-border topics cover 382 draft [events](depot/世界史/交错年表.md) and 78 [people](depot/世界史/人物索引.md). Load files separately or merge them into one thread.

The [Chinese history guide](depot/中国史/README.md) connects dynastic timelines with modern China before and after 1949. Load the separate conflict chronology alongside domestic history. The [biographical guide](depot/中国史/近现代史/人物阅读表.md) links people across 1949. The 304 new records are research drafts.

UniversalHistory runs independently. The default local server lists its [YAML collections](depot/) without loading them. Explicit files, library paths, allowed roots or a different bind address disable this default.

[Merge files into one thread](docs/file-access.md) from the library or layout panel. Edits stay in the original files. New records require a destination when several sources are writable unless you set a default.

Click a map marker to explore all dated records for that place on an independent timeline. Rotate it to dock below or beside the map, drag the divider to resize, and select an event to read it.

The [map workspace](docs/spec/how/23-history-map.md) links places, time and geographic threads. Start with the offline terrain map or opt into online street tiles. Import and export GeoJSON, draw routes and regions, or overlay a georeferenced image. Custom layers are local to the browser origin.

The [HistoryTimeline widget](docs/spec/how/22-history-timeline.md) runs without a backend. Open the [offline demo](universal_history/service/web/history-timeline/demo.html) to compare two independent views. The workspace handles files, editing, live subscriptions and layout persistence.

A web timeline for comparing historical events across multiple threads. The Python 3.10+ service exposes REST and WebSocket endpoints and serves the Canvas workspace. See the [Chinese guide](README.zh_CN.md) for interactions and [archived desktop guide](recycled/README.md) for migration context.

Explore the [Ming sample](depot/中国史/明朝/), the [recursive research skill](SKILL/history-research/SKILL.md) and the proposed [historical object model](docs/spec/how/18-object-model.md).

Use [standalone YAML or document annotations](docs/spec/how/19-document-yaml.md) for event collections. Import a Markdown or text file to create its YAML sidecar, or select both files together. Saving an event leaves the original text untouched.

See the [historical date comparison](experiments/time_trial/README.md) for results on 480 fields and 60 excerpts.

The [offline time expression prototype](experiments/time_expressions/) replays missing references, calendar checks and conflicts independently of the web app.

[ADR-0001](docs/adr/0001-historical-time.md) records the accepted design for [time parsing, storage, queries and rendering](docs/spec/how/20-historical-time.md). The web workspace, YAML and agent API now support an EDTF subset, linked dates and disjoint occurrences. Open the [synthetic timeline](examples/time-expressions.yaml) to try them.

## Run locally

From the UniversalHistory directory in a virtual environment, run the following commands.

```bash
python -m pip install -e ".[test]"
python -m universal_history
```

Open [the workspace](http://127.0.0.1:8000/), then choose **Open files**. The timeline opens on the main period. Press **Home** to return to it or choose **Show all dates** (Ctrl+0) to include distant events. Edits can overwrite allowed files. Use copies when experimenting. Keep the unauthenticated service on localhost.

In vertical orientation, captions and thread filenames read top to bottom with upright characters. Tick labels keep year digits together and stack date and time components.

In **View**, toggle **Thread backgrounds** and **Track separators** independently. Both default to on. Your browser remembers the settings without moving events.

Drag the axis or thread dividers to resize regions. Use **Crosshair** to inspect dates, event summaries and elapsed years. Drag to pan and use Ctrl + wheel to zoom.

## Files and ownership

**Open files** lists authorized paths for in-place editing. Creating a new file, importing from your device, importing an HTTPS or GitHub URL, and selecting a file from **Browse API** use the server library (`~/.universal-history/files`, configurable with `--library-dir`). Imports are editable copies up to 16 MiB. The original stays unchanged. See the [catalog contract](docs/file-access.md).

**New event** asks for a destination. Creating inside a thread uses its bound file. Existing events retain their owner. Select an event for metadata and open **Content** for the full text.

**File sizing.** For frequent edits, aim for about 500 events per YAML file (including Markdown or text annotations). Consider splitting by topic or era near 1,000. For JSON, start with about 5,000 events per file. These are performance guidelines. The separate 16 MiB import limit still applies. Smaller files reduce save costs, but zoom performance depends on the total loaded across files. See the [benchmarks](experiments/web_stress/README.md).

## Agent entry

Use the [entry skill](SKILL/universal-history-entry/SKILL.md) or fetch it from `GET /api/agent/skill`. The append-only endpoint `POST /api/agent/events` previews by default. Set `dry_run` to false to persist a verified batch of up to 100 events to one loaded source. **Live** pauses incoming view updates without stopping writes. Resume to apply buffered additions, edits and deletions by UUID. Only affected time spans are repainted. Unchanged events keep their tracks, and the viewport, crosshair and drafts stay in place. Reconnection or queue overflow triggers index reconciliation.

Browse supports full-text search, undated records and exact label matches. Write accepts Markdown without a date. [Optional analysis](docs/spec/how/17-historical-evidence.md) uses UH_AI_URL (full chat completions endpoint), UH_AI_MODEL and optionally UH_AI_KEY. Only an explicit request sends the body to the configured service.

The top bar switches between English and Simplified Chinese. The first visit follows browser preferences. Manual choices persist per origin. Language changes preserve the draft, viewport and Live state.

To add a locale, copy [zh-CN.js](universal_history/service/web/zh-CN.js), change the locale code, native name and values, then load it after i18n.js and before i18n.init() in index.html. English text is the fallback key. Use tr("Saved {file}", {file}) for dynamic text and keep named placeholders intact.

Run the [standalone CLI](SKILL/universal-history-entry/scripts/uh.py) with Python 3.10+. Set `UH_URL` to the running workspace URL if it differs from http://127.0.0.1:8000. Use `/?year=211&years=46` to open a 46-year view centered on 211.

```bash
python SKILL/universal-history-entry/scripts/uh.py sources
python SKILL/universal-history-entry/scripts/uh.py search Rome --limit 10
python SKILL/universal-history-entry/scripts/uh.py batch --source example.json events.json
```

Both `add` and `batch` preview the target path, dates and duplicates. Append `--commit` to save.

## Reading dense timelines

Use **Go to date** or press **G**, then enter a year, date or range such as `221 BC`, `1368-01-23` or `1368/1644`. Select **Keep current zoom** to move the center only. Large years use K, M and B. For navigation, `1.7M BC` is absolute and `1.7M years ago` counts back from the current year.

Large threads position points in a buffered time window while retaining global period tracks. Recent zoom layouts are reused. New overview scales can still require work across the full dataset.

Durations reserve tracks by time overlap. Adjacent periods can share a track and meet at a common edge. Bars have no minimum width. A click on the shared edge selects the later interval. At fixed capacity, zooming and adding or deleting events preserve existing bars’ tracks. Point captions can move or float over bars. Duration titles stay inside the visible interval. Zoom from point markers to floating labels and dates. Click a count badge to browse overflow. Pan without repacking, or select **View → Optimize layout** to reclaim gaps. Alt-drag a bar or point caption to move it to another track. The default [layout file](docs/spec/how/21-layout-files.md) saves automatically beside the event file. In **Layout & sources**, select a thread and use **Save layout as…** before making an alternative arrangement. Named layouts require explicit saves and loads. Use Shift to compare threads and Space to freeze a tooltip.

## Tests and packaging

Run `python -m unittest discover -s tests -v`. See [browser tests](docs/testing.md) for the separate Playwright suite. To bundle the server with PyInstaller installed, run `pyinstaller packaging/service.spec`.
