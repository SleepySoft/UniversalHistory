"""
Agent API — REST + WebSocket backend over the Workspace model.

Wire format reuses the ``universal-history/v1`` JSON schema (timestamps are
exact JDN microsecond integers). All Workspace mutations broadcast to every
connected WebSocket client, so web frontends and agents stay in sync.

Run: ``python -m universal_history.service [file.his|file.uh.json ...]``
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from functools import wraps
from pathlib import Path, PureWindowsPath
from threading import RLock
import uuid as uuid_module
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from universal_history.adapters import (
    FileFingerprints,
    HisFileAdapter,
    JsonFileAdapter,
    SaveConflictError,
    event_from_dict,
    event_to_dict,
)
from universal_history.chrono.jdn_timestamp import JDNTimestamp
from universal_history.chrono.time_utils import format_jdn, parse_time_text
from universal_history.models import Event, Workspace
from universal_history.service.notes import router as notes_router
from universal_history.service.agent_entry import EntryBatch, ingest
from universal_history.service.file_library import AllowedFileLibrary, bind_file, read_events


# ----------------------------------------------------------------------
# Schemas
# ----------------------------------------------------------------------

class EventIn(BaseModel):
    """Create/update payload. uuid optional on create (server assigns)."""
    revision: Optional[str] = None
    uuid: Optional[str] = None
    source: str
    since: Optional[int] = None  # JDN microseconds
    until: Optional[int] = None
    focus_label: str = "event"
    labels: dict[str, list[str]] = {}


class EventOut(BaseModel):
    abstract: str
    revision: str
    uuid: str
    source: str
    since: Optional[int]
    until: Optional[int]
    focus_label: str
    labels: dict


class IndexOut(BaseModel):
    """EventIndex wire form: pointer + time range + abstract."""
    part_of: Optional[List[str]] = None
    uuid: str
    source: str
    since: Optional[int]
    until: Optional[int]
    abstract: str


class SourceOut(BaseModel):
    path: Optional[str] = None
    source: str
    event_count: int


class FileLoadIn(BaseModel):
    file_id: str


class FileLoadOut(BaseModel):
    file_id: str
    sources: List[str]
    event_count: int


class SourceSaveIn(BaseModel):
    force: bool = False


# ----------------------------------------------------------------------
# WebSocket broadcast hub
# ----------------------------------------------------------------------

class BroadcastHub:
    """Fan-out of Workspace change notifications to WebSocket clients."""

    def __init__(self):
        self._queues: dict[asyncio.Queue, asyncio.AbstractEventLoop] = {}

    def connect(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=1000)
        self._queues[q] = asyncio.get_running_loop()
        return q

    def disconnect(self, q: asyncio.Queue) -> None:
        self._queues.pop(q, None)

    def notify(self, payload: dict) -> None:
        def enqueue(q: asyncio.Queue) -> None:
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                # A slow client must recover a snapshot instead of missing changes.
                while not q.empty():
                    q.get_nowait()
                q.put_nowait({"type": "resync"})

        # FastAPI runs synchronous mutations on worker threads.
        for queue, loop in self._queues.copy().items():
            if not loop.is_closed():
                loop.call_soon_threadsafe(enqueue, queue)


def _versioned(event: Event) -> dict:
    data = event_to_dict(event)
    raw = json.dumps(data, sort_keys=True, ensure_ascii=False).encode("utf-8")
    data["abstract"] = event.abstract()
    data["revision"] = hashlib.sha256(raw).hexdigest()
    return data


def _index_to_dict(index) -> dict:
    return {
        "uuid": index.uuid,
        "source": index.source,
        "since": index.since.value if index.since is not None else None,
        "until": index.until.value if index.until is not None else None,
        "abstract": index.abstract,
        **({"part_of": list(index.part_of)} if index.part_of else {}),
    }


def _parse_label_query(text: Optional[str]) -> dict:
    result = {}
    for segment in (text or "").split(";"):
        value = segment.strip()
        if not value:
            continue
        colon = value.find(":")
        if colon <= 0:
            continue
        label = value[:colon].strip()
        tags = [tag.strip() for tag in value[colon + 1:].split(",") if tag.strip()]
        if label and tags:
            result[label] = tags
    return result


# ----------------------------------------------------------------------
# App factory
# ----------------------------------------------------------------------

def create_app(
    workspace: Optional[Workspace] = None,
    file_library: Optional[AllowedFileLibrary] = None,
    library_dir: Optional[Path] = None,
) -> FastAPI:
    workspace = workspace or Workspace()
    if library_dir is not None:
        library_dir = library_dir.expanduser().resolve(strict=True)
        if not library_dir.is_dir():
            raise ValueError("Import destination must be a directory")
    file_library = file_library or AllowedFileLibrary([library_dir] if library_dir else [])
    hub = BroadcastHub()
    source_paths: dict[str, Path] = {}
    lock = RLock()

    def serialized(handler):
        @wraps(handler)
        def wrapped(*args, **kwargs):
            with lock:
                return handler(*args, **kwargs)
        return wrapped

    fingerprints = FileFingerprints()

    app = FastAPI(title="UniversalHistory Agent API", version="1.0")
    app.include_router(notes_router)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Wire model signals to broadcasts.
    def _broadcast_event(kind: str, event: Event):
        hub.notify({"type": kind, "event": event_to_dict(event)})

    workspace.event_added.connect(lambda e: _broadcast_event("event_added", e))
    workspace.event_updated.connect(lambda e: _broadcast_event("event_updated", e))
    workspace.event_removed.connect(
        lambda u: hub.notify({"type": "event_removed", "uuid": u})
    )
    workspace.source_loaded.connect(
        lambda s: hub.notify({"type": "source_loaded", "source": s})
    )
    workspace.source_removed.connect(
        lambda s: hub.notify({"type": "source_removed", "source": s})
    )

    # ------------------------------------------------------------------
    # REST
    # ------------------------------------------------------------------

    @app.get("/api/schema")
    def schema():
        """Self-description for agents/LLMs."""
        return {
            "format": "universal-history/v1",
            "time": "JDN microsecond integers; astronomical year numbering "
                    "(year 0 = 1 BC); null = no time",
            "agent": {
                "skill": "/api/agent/skill", "cli": "/api/agent/cli",
                "search": "/api/agent/search", "append": "/api/agent/events",
                "analyze": "/api/agent/analyze", "batch_limit": 100, "default_dry_run": True,
                "example": {"source": "<source from GET /api/sources>", "dry_run": True,
                            "events": [{"title": "Example", "time": "2001-01-01"}]},
                "conflict": "409: review the file or conflicting event before retrying",
            },
            "endpoints": [
                "GET /api/sources",
                "GET /api/events?source=&focus_label=&include_labels=&exclude_labels=&time_from=&time_to=",
                "GET /api/events/{uuid}?summary=true",
                "GET /api/events/{uuid}",
                "GET /api/parse_time?text=",
                "GET /api/files",
                "POST /api/files/load",
                "POST /api/files/import?name=",
                "GET /api/agent/skill",
                "GET /api/agent/cli",
                "GET /api/agent/search?q=&source=&start=&end=&offset=&limit=&field=&undated=",
                "POST /api/agent/events (append only, dry_run defaults to true)",
                "POST /api/events?persist=true",
                "DELETE /api/events/{uuid}?persist=true",
                "POST /api/sources/{source}/save",
                "WS /ws (change notifications)",
            ],
        }

    @app.get("/api/sources", response_model=List[SourceOut])
    @serialized
    def list_sources():
        return [
            {"source": s, "event_count": len(workspace.events(s)),
             "path": str(source_paths[s]) if s in source_paths else None}
            for s in dict.fromkeys([*source_paths, *workspace.sources()])
        ]

    @app.get("/api/events", response_model=List[IndexOut], response_model_exclude_unset=True)
    @serialized
    def list_events(source: Optional[str] = None,
                    focus_label: Optional[str] = None,
                    time_from: Optional[int] = None,
                    time_to: Optional[int] = None,
                    include_labels: Optional[str] = None,
                    exclude_labels: Optional[str] = None,
                    uuid: Optional[List[str]] = Query(default=None)):
        time_range = None
        if time_from is not None or time_to is not None:
            time_range = (
                JDNTimestamp(time_from) if time_from is not None else None,
                JDNTimestamp(time_to) if time_to is not None else None,
            )
        events = workspace.select(
            sources=[source] if source else None,
            event_ids=set(uuid) if uuid is not None else None,
            focus_label=focus_label,
            include_labels=_parse_label_query(include_labels),
            include_all=True,
            exclude_labels=_parse_label_query(exclude_labels),
            exclude_any=True,
            time_range=time_range,
        )
        return [_index_to_dict(e.to_index()) for e in events]

    @app.get("/api/events/{event_uuid}", response_model=EventOut)
    @serialized
    def get_event(event_uuid: str, summary: bool = False):
        event = workspace.get_by_uuid(event_uuid)
        if event is None:
            raise HTTPException(status_code=404, detail="event not found")
        data = _versioned(event)
        if summary:
            data["labels"] = {k: v for k, v in data["labels"].items()
                              if k in {"title", "time", "people", "location", "organization", "tags"}}
        return data

    @app.get("/api/parse_time")
    def parse_time(text: str):
        """Parse natural-language time text (server-side, same parser as the
        desktop app) into JDN microsecond endpoints for the web frontend."""
        since, until, _ = parse_time_text(text)
        return {
            "since": since.value if since is not None else None,
            "until": until.value if until is not None else None,
            "start": format_jdn(since), "end": format_jdn(until),
        }

    skill_dir = Path(__file__).resolve().parents[2] / "SKILL" / "universal-history-entry"

    @app.get("/api/agent/search")
    @serialized
    def agent_search(q: str = "", source: Optional[str] = None,
                     start: Optional[str] = None, end: Optional[str] = None,
                     field: str = "", undated: bool = False,
                     offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100)):
        """Search titles, bodies and labels. Time bounds are inclusive and overlap periods."""
        if source is not None and source not in source_paths and source not in workspace.sources():
            raise HTTPException(404, "Unknown source. Check GET /api/sources.")
        lo = parse_time_text(start)[0] if start is not None else None
        hi = parse_time_text(end)[1] if end is not None else None
        if (start is not None and lo is None) or (end is not None and hi is None):
            raise HTTPException(422, "Invalid date. Check GET /api/parse_time.")
        if lo is not None and hi is not None and hi < lo:
            raise HTTPException(422, "end must be on or after start")
        events = workspace.select(sources=[source] if source else None,
                                  time_range=(lo, hi) if start or end else None)
        term = q.strip().casefold()
        if undated:
            events = [e for e in events if e.since is None]
        if field:
            events = [e for e in events if any(term == v.casefold() for v in e.labels.get(field, []))]
        elif term:
            events = [e for e in events if any(term in value.casefold()
                      for tags in e.labels.values() for value in tags)]
        events.sort(key=lambda e: (e.since is None, e.since.value if e.since else 0, e.uuid))
        items = [{"uuid": e.uuid, "source": e.source, "abstract": e.abstract(),
                  "time": e.labels.get("time", []), "start": format_jdn(e.since),
                  "end": format_jdn(e.until)} for e in events[offset:offset+limit]]
        return {"total": len(events), "offset": offset, "items": items,
                "next_offset": offset + limit if offset + limit < len(events) else None}

    @app.get("/api/agent/cli", response_class=PlainTextResponse)
    def entry_cli():
        return (skill_dir / "scripts" / "uh.py").read_text(encoding="utf-8")

    @app.get("/api/agent/skill", response_class=PlainTextResponse)
    def entry_skill():
        skill = skill_dir / "SKILL.md"
        return skill.read_text(encoding="utf-8")

    @app.post("/api/agent/events")
    @serialized
    def append_agent_events(batch: EntryBatch, request: Request):
        if request.headers.get("sec-fetch-site") == "cross-site":
            raise HTTPException(403, "Use a trusted agent client")
        return ingest(batch, workspace, source_paths, fingerprints)

    @app.post("/api/events", response_model=EventOut, status_code=201)
    @serialized
    def upsert_event(payload: EventIn, persist: bool = False, force: bool = False):
        if not payload.source:
            raise HTTPException(status_code=400, detail="source is required")
        event = Event(
            uuid=payload.uuid or str(uuid_module.uuid4()),
            source=payload.source,
            since=JDNTimestamp(payload.since) if payload.since is not None else None,
            until=JDNTimestamp(payload.until) if payload.until is not None else None,
            focus_label=payload.focus_label or "event",
            labels={k: list(v) for k, v in payload.labels.items()},
        )
        existing = workspace.get_by_uuid(event.uuid)
        if payload.revision and (not existing or _versioned(existing)["revision"] != payload.revision):
            raise HTTPException(409, "Event changed or was removed. Your draft is preserved. Review before editing again.")
        if existing and existing.source != event.source:
            raise HTTPException(409, "An event cannot change its owning file")
        if persist:
            write_source(event.source, force, event.uuid, event)
        try:
            workspace.upsert(event)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        return _versioned(event)

    @app.get("/api/files")
    @serialized
    def list_files():
        files = file_library.list_files()
        loaded_ids = file_library.loaded_ids()
        return {
            "library_dir": str(library_dir) if library_dir else None,
            "roots": [str(root) for root in file_library.roots],
            "files": [
                {
                    "id": item.id,
                    "name": item.name,
                    "path": item.relative_path,
                    "location": str(file_library.resolve(item.id)),
                    "format": item.file_format,
                    "size_bytes": item.size_bytes,
                    "loaded": item.id in loaded_ids,
                }
                for item in files
            ],
        }

    @app.post("/api/files/load", response_model=FileLoadOut)
    @serialized
    def load_file(payload: FileLoadIn):
        try:
            path = file_library.resolve(payload.file_id)
        except FileNotFoundError:
            raise HTTPException(status_code=404, detail="allowed file not found")
        except (OSError, ValueError) as e:
            raise HTTPException(status_code=400, detail=str(e))

        return load_path(path, payload.file_id)

    def load_path(path: Path, file_id: str):
        try:
            events = read_events(path)
            sources = bind_file(workspace, source_paths, path, events)
        except FileExistsError as exc:
            raise HTTPException(409, str(exc)) from exc
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
            raise HTTPException(400, f"Invalid file: {exc}") from exc
        file_library.mark_loaded(file_id)
        fingerprints.remember(str(path))
        return {"file_id": file_id, "sources": sources, "event_count": len(events)}

    @app.post("/api/files/import", response_model=FileLoadOut)
    async def import_file(name: str, request: Request):
        if request.headers.get("sec-fetch-site") == "cross-site":
            raise HTTPException(403, "Open the workspace to import files")
        if library_dir is None:
            raise HTTPException(403, "No import directory configured")
        if (not name.strip() or name != name.strip() or PureWindowsPath(name).name != name
                or ":" in name or chr(0) in name or PureWindowsPath(name).is_reserved()
                or Path(name).suffix.lower() not in {".json", ".his"}):
            raise HTTPException(400, "Choose a plain .his or .json filename")
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > 16 * 1024 * 1024:
                raise HTTPException(413, "File exceeds 16 MiB")
            data.extend(chunk)
        return await asyncio.to_thread(create_copy, library_dir / name, data)

    @serialized
    def create_copy(path: Path, data: bytearray):
        if path in source_paths.values():
            raise HTTPException(409, "File is already open in the workspace")
        try:
            stream = path.open("xb")
        except FileExistsError as exc:
            raise HTTPException(409, "File already exists. Open it or choose another name.") from exc
        except OSError as exc:
            raise HTTPException(400, str(exc)) from exc
        try:
            with stream:
                if not data and path.suffix.lower() == ".json":
                    data = b'{"format":"universal-history/v1","events":[]}\n'
                stream.write(data)
            file_id = file_library.path_id(path)
            return load_path(path, file_id)
        except Exception:
            path.unlink(missing_ok=True)
            raise

    @app.delete("/api/events/{event_uuid}", status_code=204)
    @serialized
    def delete_event(event_uuid: str, persist: bool = False, force: bool = False):
        event = workspace.get_by_uuid(event_uuid)
        if event and persist:
            write_source(event.source, force, event_uuid)
        if workspace.remove(event_uuid) is None:
            raise HTTPException(status_code=404, detail="event not found")

    @app.post("/api/sources/{source:path}/save")
    @serialized
    def save_source(source: str, payload: SourceSaveIn):
        return write_source(source, payload.force)

    def write_source(source: str, force: bool, changed: Optional[str] = None,
                     replacement: Optional[Event] = None):
        path = source_paths.get(source)
        if path is None:
            raise HTTPException(
                status_code=404,
                detail="source is not associated with a writable server file",
            )
        try:
            sources = [s for s, mapped_path in source_paths.items() if mapped_path == path]
            events = [event for mapped_source in sources for event in workspace.events(mapped_source)]
            if changed is not None:
                events = [e for e in events if e.uuid != changed]
                if replacement:
                    events.append(replacement)
            if not force and fingerprints.has_conflict(str(path)):
                raise SaveConflictError(
                    f"File changed on disk since it was loaded: {path}"
                )
            if path.suffix.lower() == ".json":
                JsonFileAdapter().save_file(
                    str(path), events, force=force
                )
            else:
                HisFileAdapter().save_file(
                    str(path), events, force=force
                )
        except SaveConflictError as e:
            raise HTTPException(status_code=409, detail=str(e))
        except (OSError, ValueError) as e:
            raise HTTPException(status_code=400, detail=str(e))
        fingerprints.remember(str(path))
        return {"source": source, "path": str(path), "event_count": len(events)}

    # ------------------------------------------------------------------
    # WebSocket
    # ------------------------------------------------------------------

    @app.websocket("/ws")
    async def ws(ws: WebSocket, index: bool = False):
        await ws.accept()
        queue = hub.connect()

        async def send_updates():
            while True:
                payload = await queue.get()
                if index and "event" in payload:
                    event = event_from_dict(payload["event"])
                    payload = {**payload, "event": _index_to_dict(event.to_index())}
                await ws.send_text(json.dumps(payload, ensure_ascii=False))

        async def watch_disconnect():
            while (await ws.receive())["type"] != "websocket.disconnect":
                pass

        tasks = []
        try:
            await ws.send_text(json.dumps({
                "type": "hello",
                "sources": [s for s in workspace.sources()],
            }))
            # A quiet workspace may never enqueue another update after a tab closes.
            tasks = [asyncio.create_task(send_updates()), asyncio.create_task(watch_disconnect())]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            hub.disconnect(queue)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    app.state.workspace = workspace
    app.state.hub = hub
    app.state.file_library = file_library
    app.state.source_paths = source_paths
    app.state.file_fingerprints = fingerprints
    return app
