"""Append-only agent intake. The caller holds the workspace mutation lock."""
from __future__ import annotations

import re
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field

from universal_history.adapters import FileFingerprints, SaveConflictError
from universal_history.adapters.append import append_events
from universal_history.chrono.time_utils import format_jdn, parse_time_text
from universal_history.models import Event, Workspace


class Entry(BaseModel, extra="forbid"):
    title: str
    time: str = ""
    labels: dict[str, list[str]] = Field(default_factory=dict)


class EntryBatch(BaseModel, extra="forbid"):
    source: str
    events: list[Entry]
    dry_run: bool = Field(default=True, strict=True)


def ingest(batch: EntryBatch, workspace: Workspace, paths: dict[str, Path],
           fingerprints: FileFingerprints) -> dict:
    path = paths.get(batch.source)
    if path is None:
        raise HTTPException(404, "Choose a loaded source with a file path")
    if not 1 <= len(batch.events) <= 100:
        raise HTTPException(422, "Supply 1 to 100 events for one file")
    if not path.is_file() or fingerprints.has_conflict(str(path)):
        raise HTTPException(409, "File changed on disk. Review before reloading.")
    existing = {(e.title(), e.since.value if e.since else None,
                 e.until.value if e.until else None): e for e in workspace.events(batch.source)}
    pending = []
    results = []
    for i, row in enumerate(batch.events, 1):
        title, time = row.title.strip(), row.time.strip()
        since, until, _ = parse_time_text(time) if time else (None, None, None)
        if not title or (time and (since is None or until is None)) or (not time and not row.labels.get("event")):
            raise HTTPException(422, f"Event {i}: provide a title and a valid date or undated body")
        for key, values in row.labels.items():
            if (key.lower() in {"uuid", "source", "title", "time", "since", "until"}
                    or not re.fullmatch(r"[\w.-]+", key) or not values
                    or any(not value.strip() for value in values)):
                raise HTTPException(422, f"Event {i}: invalid or reserved label {key}")
        labels = {**row.labels, "title": [title]}
        if time:
            labels["time"] = [time]
        if path.suffix.lower() == ".his":
            labels.setdefault("event", ["end"])
        key = title, since.value if since else None, until.value if until else None
        event = existing.get(key)
        duplicate = event is not None
        if duplicate:
            if event.labels != labels or event.focus_label != "event":
                raise HTTPException(409, f"Event {i}: same title and dates with different content")
        else:
            event = Event(str(uuid4()), batch.source, since, until, "event", labels)
            existing[key] = event
            pending.append(event)
        results.append({"title": title, "start": format_jdn(since), "end": format_jdn(until),
                        "duplicate": duplicate,
                        "uuid": event.uuid if not batch.dry_run or event not in pending else None})
    if pending:
        try:
            append_events(path, pending, dry_run=batch.dry_run)
        except SaveConflictError as exc:
            raise HTTPException(409, str(exc)) from exc
        except (ValueError, OSError) as exc:
            raise HTTPException(422, str(exc)) from exc
        if not batch.dry_run:
            fingerprints.remember(str(path))
            for event in pending:
                workspace.add(event)
    return {"source": batch.source, "path": str(path), "dry_run": batch.dry_run,
            "added": 0 if batch.dry_run else len(pending), "events": results}
