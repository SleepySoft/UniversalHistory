# UniversalHistory

[中文](README.md) | English

## My Notes

### About This Project

In 2019, I created the [History](https://github.com/SleepySoft/History) project to study history.

In 2026, I rewrote this project with AI.

This is not a quick AI-built project. It carries forward the strengths and characteristics of the History project, while being more standard and more professional in its implementation.

One of the project's original goals was to express unbounded time. In the old project's implementation, I designed my own time mechanism and mapping method to extend years, months, days, and even weekdays proleptically backward into BCE.
In the new implementation, I kept this proleptic backward extension of the calendar, but changed the underlying time mechanism to the more standard [JDN time](universal_history/chrono/jdn_timestamp.py).

The way time is recorded is the core of historical record software. In fact, this project divides time into three layers:

```Text
**Natural-language source text → Standard expression (`normalized` / ISO 8601 / EDTF subset) → Time projection (`Projection` / JDN bounds)**
```

There is nothing left to "free improvisation" here; standards are what make it professional.

Another original goal of this project was multi-thread browsing and comparison. In the old project, I did not really implement this well: first, the layout of duration events and point events was tangled; second, file ownership when creating historical records was confusing. This version solves those problems.

Now you can create any number of threads and load one or more files into a single thread.

What is even better: besides browsing historical events along the time dimension, you can now browse them along the spatial dimension too. The implementation difficulty and workload went beyond my own abilities; I could only realize this idea with AI. The screenshot below demonstrates this feature.

## What's New

In this new project, I completely abandoned the desktop application and use a 100% web UI, because AI is clearly stronger at front-end work than traditional desktop UI development.

At the same time, in this project (and all my other projects), I added a SKILL directory. That means you only need to open an Agent and point it to this project's folder, and the AI will know how to write historical records for this project!

In other words, you do not need to edit files by hand; just discuss with AI, and AI will write the timeline you want as expected. The front-end page also supports live updates, so you can watch the page update in real time as the conversation proceeds.

## Interface Showcase

Below is a screenshot of the interface, showing all the features I mentioned above:

![](docs/ui-main-1.png)

![](docs/ui-main-2.png)

## Usage Instructions

If you do not want to read the long AI-written text below, look here:

- Mouse wheel / hold left button + drag: pan the timeline
- CTRL + mouse wheel: zoom the timeline
- Right-click: open the menu; try loading a file

- Interface — switch the timeline between horizontal and vertical display
- Interface — choose "Timeline only" or "Timeline and map"
- Interface — if records are linked to places, the corresponding places are highlighted
- Interface — select a place on the map to view that place's timeline

That is basically all the basic controls; let AI summarize the rest for you.

Feel free to explore the other advanced operations on your own.

## A Note from the Author

I hope this is useful to everyone. If there is anything you are not satisfied with, feel free to modify it yourself using AI. Also, if you think a change is valuable, you are welcome to submit a pull request.

Of course, if you have other brilliant ideas, I would also be happy to help you realize them.


## The following is AI's explanation

## Deployment and Running

### 1. Running from Source Locally

Requires Python 3.10+. Run the following in the project root.

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -e ".[test]"
python -m universal_history
```

Linux / macOS:

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e ".[test]"
python -m universal_history
```

Then open <http://127.0.0.1:8000/>. For serving only, replace `.[test]` with `.`. After installation you can also run `universal-history` or `universal-history-server` directly; they accept the same options.

By default the service listens only on localhost at `127.0.0.1:8000`. When no files, `--allow-root`, or `--library-dir` are specified and the service listens on localhost, the project's bundled `depot/` is listed as a browsable file library, but nothing is loaded automatically; files load only after you select them in **Open files**. The default file library is `~/.universal-history/files`, used for new files and imported copies; use `--library-dir PATH` to choose another writable directory.

### 2. Command-line Options

```bash
python -m universal_history [options] [files to load immediately...]

  --host HOST           Bind address; default 127.0.0.1
  --port PORT           Bind port; default 8000
  --allow-root PATH     Expose a directory to the web file library; repeatable
  --library-dir PATH    Directory for new files and imported copies
  files                 Files (.yaml/.json) loaded at startup; multiple allowed
```

Examples:

```bash
# Local only: expose a chosen data directory and a separate library
python -m universal_history --host 127.0.0.1 --port 8000 --allow-root "D:\HistoryData\depot" --library-dir "D:\HistoryData\library"

# Load two files immediately at startup
python -m universal_history depot/中国史/皇帝/01-秦汉三国皇帝.yaml depot/中国史/皇帝/06-元明清皇帝.yaml
```

Notes:

- `--host 0.0.0.0` or any non-local address disables automatic exposure of the project `depot/`; pass `--allow-root` explicitly or supply files at startup if you need the file library.
- Files under `--allow-root` can be edited by the web UI and **written back in place**. Only expose directories you are willing to let the page modify; back up important data or use copies first.
- The service has no built-in user authentication or permission isolation; every connected browser shares the same Workspace. Do not expose `--host 0.0.0.0` directly to the public Internet. For public deployment, place it behind a VPN, private network, or an authenticated HTTPS reverse proxy, and make sure the proxy forwards WebSocket connections (`/ws`).
- New files and files imported from a device or URL are server-side copies; the per-file limit is 16 MiB. For frequently edited YAML, about 500 records per file is comfortable; near 1,000 records, split by topic or era.

### 3. Long-running Service (systemd Example)

For a Linux server release, you can run the service under a dedicated unprivileged user managed by systemd. The following is only an example; adjust paths and user for your deployment:

```ini
[Unit]
Description=UniversalHistory web service
After=network.target

[Service]
User=history
WorkingDirectory=/opt/UniversalHistory
ExecStart=/opt/UniversalHistory/.venv/bin/python -m universal_history \
  --host 127.0.0.1 --port 8000 \
  --allow-root /opt/UniversalHistory/depot \
  --library-dir /var/lib/universal-history/files
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Save it as `/etc/systemd/system/universal-history.service`, then run `systemctl daemon-reload` and `systemctl enable --now universal-history`. The application itself listens only on localhost; the public entry point is handled by an authenticated reverse proxy. The proxy must forward the WebSocket upgrade headers for `/ws`.

### 4. PyInstaller Packaging

To publish a standalone executable directory:

```bash
python -m pip install pyinstaller
pyinstaller packaging/service.spec --distpath dist --workpath build -y
```

The Windows build is `dist\universal-history-server\universal-history-server.exe`; the Linux build is `dist/universal-history-server/universal-history-server`. The bundle contains the web front end, `SKILL/`, and `depot/`; it accepts the same runtime options as the module entry point. Before release, start it once in a clean directory and verify the static pages, file library, and `/ws`.

### 5. Pre-release Checks and Backup

- Run the full test suite: `python -m unittest discover -s tests -v` (see the [Web testing guide](docs/testing.md) for browser tests).
- Confirm that `--allow-root` exposes only the directories you intend, and that the library directory is writable and backed up; `*.layout.yaml` files are generated beside data files automatically, so include them in backups and migrations.
- For optional AI analysis, configure `UH_AI_URL`, `UH_AI_MODEL`, and optionally `UH_AI_KEY`; text is sent only when the user explicitly triggers analysis. The command-line script uses `UH_URL` for the server address (default `http://127.0.0.1:8000`).
- Before upgrading, stop the service and back up `depot/`, the import library, and layout files; update the code/dependencies and restart. Editing files directly on disk does not trigger the web Live update; restart the service or write through the web UI/API instead.

## Operation Instructions

### Opening and Saving

1. Open the workspace in a browser, then click **Open files** (or Ctrl+O). **Local library** lists authorized directories and supports searching by filename or path; selected files can be loaded individually or with **Load and merge display**.
2. Files do not load automatically by default. After loading, the timeline opens at the main period; press **Home** to return to it, or press **Ctrl+0** / click **Show all dates** for the full view.
3. In the file library, **Create file** creates new `.his`, `.json`, `.yaml`, or `.yml` files; creating or importing `.md`/`.txt` automatically creates a matching YAML annotation file.
4. **Import from device**, **Import URL**, and **Browse API** all create editable server-side copies; they do not write back to the device original or the remote source. Copies live in `--library-dir`.
5. Double-click an event in a thread to edit it; right-click for quick entry or deletion. Existing events keep their file ownership, and the details area shows the actual path. The web UI checks for disk conflicts first, preventing silent overwrites of external changes.

### Timeline and Threads

- Press **G** to open **Go to date**, enter `221 BC`, `1368-01-23`, or `1368/1644`, and press Enter; tick **Keep current zoom** to move the center only.
- Drag the canvas to pan, **Ctrl + wheel** to zoom around the pointer, **Rotate timeline** to switch orientation, and **Layout & sources** to manage sides, ordering, weights, and merge/split threads.
- **View → Map and geographic threads** opens the spatial view; the **Map** dropdown on the toolbar switches between floating, side-by-side, map-only, or timeline-only. Click a place to see that place's independent timeline; online street tiles require Internet access, custom layers stay in the current browser origin, and can be exported as GeoJSON.
- The top bar switches between Simplified Chinese and English. **Live** updates incrementally by UUID, pauses while dragging or when a dialog is open, and buffers changes while paused.
- **Filter** creates an in-memory filter thread; filter results cannot be written back to files, so edit in the original thread.

### Agent and Batch Entry

The repository provides the [event-entry Skill](SKILL/universal-history-entry/SKILL.md) and a standalone command-line script. The script only requires Python 3.10+, and should be run from the project root:

```bash
python SKILL/universal-history-entry/scripts/uh.py sources
python SKILL/universal-history-entry/scripts/uh.py search 赤壁 --start 200年 --end 220年
python SKILL/universal-history-entry/scripts/uh.py batch --source 中国史.yaml events.json
```

`add` and `batch` only preview by default; after checking the target path, dates, and duplicates, add `--commit` at the end of the command to write. If the service is not at the default address, add `--url http://127.0.0.1:port` before the subcommand or set `UH_URL`. The web page's **Live** mode only follows changes inside this service's workspace; after directly editing files on disk, restart the service and reopen the files.

[COVID-19 topic](./depot/专题史/公共卫生史/COVID-19导读.md) contains 169 records pending review. Open "Topics → Public Health History → COVID-19 pandemic" in the file library, or compare Wuhan, the Diamond Princess, spread in different places, and policy changes in the [cross-referenced chronology](./depot/专题史/公共卫生史/COVID-19年表.md).

The [World History guide](depot/世界史/README.md) divides modern history according to each country's own turning points; events and people are in separate files that can be loaded separately or merged. Modern history and cross-border topics contain 382 draft [events](depot/世界史/交错年表.md) and 78 [people](depot/世界史/人物索引.md), all pending review.

The [Chinese History guide](depot/中国史/README.md) contains 304 records pending review. Open "Modern People" alongside "Pre-1949", "Post-1949", and "Post-1949 Wars and Conflicts"; for the late Qing, use "11-Qing-Events". The [dynastic overview](depot/中国史/历代脉络/阅读表.md) collects the Chinese dynasty table and concurrent regimes. Events and people of each dynasty are concentrated in "Dynastic History", numbered by era.

In the file library, search for "people", select files from different countries, and choose [Load and merge display](docs/file-access.md). You can also merge or split existing threads in **Layout & sources**. Edits are still written back to the original files.

UniversalHistory runs independently. When started locally by default, **Open files** lists materials under `depot/` without loading them. When files, `--library-dir`, `--allow-root`, or another bind address are specified, only the explicit configuration and personal library are used.

Click a single place on the map to view an independent timeline for that place across all loaded periods. The horizontal axis is at the bottom and the vertical axis is on the right; drag the divider to resize.

Choose **View → Map and geographic threads** to add threads by region. The **Map** dropdown on the toolbar switches between floating, side-by-side, map-only, or timeline-only.

The web workspace uses [HistoryTimeline's public API](docs/spec/how/22-history-timeline.md) for the timeline. Coordinates, track allocation, drawing, crosshair, and incremental updates are handled by the widget; the workspace manages files, editing, network access, and layout persistence. You can open the [offline two-instance demo](universal_history/service/web/history-timeline/demo.html) directly.

A historical timeline in Python 3.10+. FastAPI provides REST and WebSocket endpoints, and the browser draws with Canvas. Desktop code and old documentation are in [recycled](recycled/README.zh_CN.md).

The [geographic view](docs/spec/how/23-history-map.md) supports floating, side-by-side, map-only, and timeline-only layouts. You can view place names and historical layers for the crosshair year, and select or draw regions to create geographic threads. Offline terrain is used by default; modern street tiles require Internet access. Custom layers stay in the current site's browser and can be exported as GeoJSON. Built-in Qing place names and illustrative routes are included; precise historical boundaries must be imported separately.

The [Qing history reading framework](depot/中国史/清朝/) spans 1583, when Nurhaci raised troops in Jianzhou, through 1912, when the Qing emperor abdicated, split into two YAML files with 160 events and 47 people. You can filter by importance and topic, or read the [chronology with sources and people links](depot/中国史/清朝/阅读表.md) directly. This batch still awaits review against primary sources.

The [Ming history](depot/中国史/明朝/) contains 50 records pending review, useful for checking single-point anchoring and multi-thread comparison. The [recursive research skill](SKILL/history-research/SKILL.md) starts from an event or period, first outlines the main line and turning points with sources, then expands branches by node number. It delivers reading drafts by default, retaining open questions and continuation entry points. The [historical object model](docs/spec/how/18-object-model.md) distinguishes existing records, supported stage attachment, and planned evidence and entity relationships.

The [standalone YAML and document annotation design](docs/spec/how/19-document-yaml.md) supports standalone YAML and Markdown or TXT documents paired with same-named YAML files. Source text and events are stored separately, and one article can annotate multiple events.

The [legacy time-parsing comparison](experiments/time_trial/README.md) covers 480 time fields and 60 excerpts, plus 18 calendar checks. The experiment does not change the workspace's parsing behavior.

The [offline time-expression prototype](experiments/time_expressions/README.md) demonstrates keeping source text when references are missing, re-evaluating after references are added, and blocking downstream misuse on conflicts. The prototype shares the base parser with the workspace.

[ADR-0001](docs/adr/0001-historical-time.md) adopted the [historical time design](docs/spec/how/20-historical-time.md), retaining source text and standard expressions and solving them to JDN time objects on demand, mixed on the existing timeline. It is integrated into the web UI, YAML, REST, and live updates. Open the [time expression example](examples/time-expressions.yaml) to try it. Of the legacy library's 480 time fields, 427 can be solved and 53 remain pending. The current implementation supports an EDTF subset; regnal years depend on explicit calendar evidence.

## Installation and Running

Activate the virtual environment in this directory, then run:

```bash
python -m pip install -e ".[test]"
python -m universal_history
```

Open the [local workspace](http://127.0.0.1:8000/), load files with **Open files**, and it locates the main period automatically. Press **Home** to return to the main period, or **Ctrl+0** / **Show all dates** to view the full range including distant records. File paths can also be passed directly on the command line. `python -m universal_history.service` uses the same entry point.

The service listens on localhost by default and has no authentication yet. Files in allowed directories can be written back by the web UI; when experimenting, use copies of your data.

## Files and Ownership

Click **Open files** or press Ctrl+O. **Local library** searches authorized directories by filename or path. Files opened here are saved in place. **Create file** creates `.his`, `.json`, `.yaml`, or `.yml`; creating or importing `.md` or `.txt` automatically creates a companion YAML annotation file. Device import can select source text and existing annotations together.

**Import from device** reads device files through the system picker. **Import URL** supports direct HTTPS links and GitHub file pages. **Browse API** requests a listing and downloads an item only after selection. All three create editable copies on the server, saved by default in `~/.universal-history/files`, configurable with `--library-dir PATH`. The per-file limit is 16 MiB. Device files are uploaded to the current service, and edits are not automatically synchronized back to the original device files or remote servers.

**Per-file sizing advice** For frequently edited YAML (including text and annotations), about 500 records per file is recommended; near 1,000, split by topic or era. JSON can be planned at about 5,000 events per file. These are performance suggestions; larger files still work. Imports have a separate hard limit of 16 MiB per file. Splitting mainly reduces save time; when multiple files are open, zoom performance still depends on the total loaded. See the [performance experiments](experiments/web_stress/README.md).

Global **New event** requires explicitly choosing a destination file. Creating or quick-entering inside a thread uses the file bound to that thread. Existing events keep their file ownership, and the editor shows the actual path. Empty files and files left after deleting their last event remain available for entry.

The timeline loads only the index. Click an item to view **Details**; switch to **Content** to load the summary, body, and extra labels. Editing also loads the complete event. See the [file access protocol](docs/file-access.md).

## Timeline Operations

Press **G** or click **Go to date**, enter `221 BC`, `1368-01-23`, or `1368/1644`, then press Enter. A single year shows 30 years before and after by default; a time range is fitted completely into view. Tick **Keep current zoom** to move only the center. Press **Home** to return to the main period.

Large years are displayed in units of ten thousand, ten million, and hundred million, preserving exact year counts. For navigation, `1.7 million BCE` is a fixed calendar year, while `1.7 million years ago` counts backward from the browser's current year. The latter is only for navigation and is never written back into historical records as a relative date.

Default framing is computed separately for each thread and then ranges are combined. On each side, at most 5% of start/end time endpoints may be skipped, and the gap between adjacent endpoints must exceed ten times the time span of the middle 90% (with a minimum span of one year). When fewer than ten dated events are present, the full range is kept. This rule only adjusts the viewport; a refresh keeps the previous viewport.

- When rotated to vertical orientation, event titles and thread filenames are upright and arranged top to bottom. Year digits stay together, while month/day and hour/minute move to separate lines. Horizontal and vertical layouts measure text and cache track positions separately.
- **View → Thread background colors** and **Track separators** can be toggled independently. Both are on by default, and the browser remembers your choices. Toggling display does not change event positions.
- **Layout & sources** assigns threads to either side, sets their order and relative weights. Drag the timeline to adjust space on both sides, and drag separators between adjacent threads to redistribute space. The browser saves the layout.
- Drag the canvas to pan, Ctrl + wheel to zoom around the cursor, and **Rotate timeline** to switch between horizontal and vertical.
- **Crosshair** controls the crosshair overlay. On empty space it shows the date. On an event, the first tooltip line shows title and time, and the second shows the crosshair date and duration progress or the parent/contemporary events. A question mark marks uncertain time; an aggregation marker previews two events. Tooltips flip sides near an edge.
- Click an event to view details, double-click to edit, and right-click to quick-enter within a thread. **Filter** creates an in-memory result thread.
- Select **Edit** on **Details** or **Content** to edit the current tab. Edit the event summary and Markdown on **Content**. Switching tabs keeps the draft. Linked source documents have their own editor.
- Drag the six-dot handle or empty toolbar space to move the floating map. Drag any corner to resize it while keeping the opposite corner fixed. Drag inside the map to pan. The browser remembers the floating position.

## Agent Entry and Live Updates

Use `$universal-history-entry` against a running workspace. For example: "Enter the events in this material into the loaded 中国史.yaml, keeping sources." The skill is served at `GET /api/agent/skill`; a repository copy is at [SKILL.md](SKILL/universal-history-entry/SKILL.md).

Browse supports full-text search, undated filtering, and exact tag lookup. Write can write Markdown only. AI analysis is triggered manually by the user and requires configuring UH_AI_URL, UH_AI_MODEL, and optionally UH_AI_KEY. See [evidence and composite-event design](docs/spec/how/17-historical-evidence.md).

The top bar switches between Simplified Chinese and English instantly. First use follows the browser; manual choices are saved for the current site. Changing language does not modify historical data, filenames, or API fields.

To add a language, copy [zh-CN.js](universal_history/service/web/zh-CN.js), change the language code, native name, and translations, and load the new script after i18n.js and before i18n.init() in index.html. English sentences are keys and fallback values. Initial UI text, titles, tooltips, and accessibility labels are bound automatically; dynamic text uses tr("Saved {file}", {file}). Keep named placeholders intact and do not translate user content or internal identifiers.

The [command-line script](SKILL/universal-history-entry/scripts/uh.py) requires only Python 3.10+. Run it from the directory containing this README. If the web page uses another port, pass `--url http://127.0.0.1:port` before the subcommand. Use `/?year=211&years=46` to center the web page on roughly 46 years around 211.

```bash
python SKILL/universal-history-entry/scripts/uh.py sources
python SKILL/universal-history-entry/scripts/uh.py search 赤壁 --start 200年 --end 220年
python SKILL/universal-history-entry/scripts/uh.py batch --source 中国史.yaml events.json
```

`add` and `batch` only preview by default. Verify the actual path, dates, and duplicates, then add `--commit` to save.

- The Agent verifies the source by path, previews parsed dates and duplicates, then submits to `POST /api/agent/events`. A batch holds at most 100 events and appends to only one loaded file.
- **Live** is on by default. Additions, edits, and deletions are merged by UUID and only affected time ranges are repainted. Unchanged events keep their tracks, and the viewport, partitions, crosshair, and editor drafts stay unchanged. Updates are deferred while dragging or when a dialog is open. Changes are buffered while paused and applied in a batch on resume. Disconnecting or overflowing the queue triggers an index resynchronization.
- Pausing only stops the web page from following notifications. The backend still saves normally; explicit loading, filtering, saving, and page refreshes still read current data. A single workspace is shared by all clients, and no authentication is provided yet; limit use to trusted local machines.

See [Agent API and synchronization rules](docs/spec/how/16-agent-api.md).

### Mixed Event Layout

Large threads compute point positions within the visible time range and a buffer on each side, while duration events keep global tracks. Repeated zooming can reuse recent layouts. The first zoom to an overview still depends on the total number of events; see the [stress tests](experiments/web_stress/README.md).

Duration events are drawn between their actual start and end dates, with titles centered in the visible portion. A point's dot marks its date, and a leader line connects to a floating title that can avoid collisions. As you zoom out, titles collapse in stages; when space is insufficient, click **+count** to see groups or zoom in.

- **Layout & sources** lets each thread choose Auto, Periods first, or Points first. Duration events allocate tracks by time overlap; when the end of one period and the start of the next in the same thread use the same explicit year or date, they share a junction. Continuous unbranched intervals prefer the same track, such as the Yellow Emperor period, Xia, Shang, and Western Zhou. Bars leave no temporal gaps and have no minimum width. Clicking a shared boundary selects the later interval. With fixed track capacity, zooming, panning, and ordinary additions/deletions preserve existing duration-event tracks. Point titles can dynamically avoid collisions, float over bars, or simplify when crowded. **View → Optimize layout** actively tidies gaps.
- **Alt + drag** moves a bar or point title to another track without changing its date. Right-click to clear manual positioning or re-arrange the thread.
- [Standalone layout files](docs/spec/how/21-layout-files.md) live beside data files. The default layout saves automatically. In **Layout & sources**, select a thread, click **Save layout as…** to create a copy, then manually save changes or load another scheme.
- Hold **Shift** to compare multiple threads at the crosshair time; press **Space** to freeze or release the current tooltip.

## Tests

```bash
python -m unittest discover -s tests -v
```

Browser tests run separately; see the [Web testing guide](docs/testing.md).
