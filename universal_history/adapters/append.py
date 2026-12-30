"""Stage append-only imports without rewriting old .his records."""
from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile

from universal_history.adapters.his_adapter import HisFileAdapter, SaveConflictError
from universal_history.adapters.json_adapter import FORMAT_ID, event_to_dict
from universal_history.models import Event
from universal_history.adapters.yaml_adapter import YAML_SUFFIXES, yaml_bytes


def append_events(path: Path, events: list[Event], *, dry_run: bool) -> None:
    original = path.read_bytes()
    if path.suffix.lower() in YAML_SUFFIXES:
        content = yaml_bytes(original, path, events, append=True)
    elif path.suffix.lower() == ".his":
        adapter = HisFileAdapter()
        text = "\n\n".join(adapter._event_to_his_text(e) for e in events)
        addition = text.encode("utf-8")
        content = original + (b"\n\n" if original else b"") + addition
    else:
        document = json.loads(original) if original.strip() else {
            "format": FORMAT_ID, "source": str(path), "events": []}
        records = document if isinstance(document, list) else document.setdefault("events", [])
        records.extend(event_to_dict(e) for e in events)
        content = (json.dumps(document, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    if path.suffix.lower() == ".his":
        with NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as stream:
            temp = Path(stream.name)
        try:
            temp.write_bytes(addition)
            parsed = adapter.load_file(str(temp))
            if len(parsed) != len(events):
                raise ValueError("The .his parser split or merged a new event")
            for expected, actual in zip(events, parsed):
                if (expected.uuid != actual.uuid or expected.since != actual.since
                        or expected.until != actual.until or expected.labels != actual.labels):
                    raise ValueError(f"Cannot round-trip .his fields or date for {expected.title()}")
        finally:
            temp.unlink(missing_ok=True)
    if not dry_run:
        replace_bytes(path, original, content)


def replace_bytes(path: Path, original: bytes, content: bytes) -> None:
    with NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as stream:
        temp = Path(stream.name)
    try:
        temp.write_bytes(content)
        shutil.copymode(path, temp)
        if not path.exists() or path.read_bytes() != original:
            raise SaveConflictError("File changed during save")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
