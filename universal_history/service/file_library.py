"""Allow-listed server files for the web frontend.

The HTTP API accepts a plain filename for new copies, never a client path. It only accepts an opaque
ID generated from a file that was discovered under one of the server-configured
allow-list roots.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Sequence

from universal_history.adapters import HisFileAdapter, JsonFileAdapter
from universal_history.adapters.layout_adapter import SUFFIX as LAYOUT_SUFFIX
from universal_history.adapters.yaml_adapter import YAML_SUFFIXES, load_yaml
from universal_history.models import Event, Workspace


SUPPORTED_SUFFIXES = {".his", ".json"} | YAML_SUFFIXES


@dataclass(frozen=True)
class LibraryFile:
    id: str
    name: str
    relative_path: str
    file_format: str
    size_bytes: int


class AllowedFileLibrary:
    """Discover and resolve files from explicit server-side roots."""

    def __init__(self, roots: Sequence[Path | str] = ()):
        self._roots: List[Path] = []
        for raw_root in roots:
            root = Path(raw_root).expanduser().resolve(strict=True)
            if root.is_file() and (root.suffix.lower() not in SUPPORTED_SUFFIXES or root.name.lower().endswith(LAYOUT_SUFFIX)):
                raise ValueError(f"Unsupported allowed file: {root}")
            if not root.is_file() and not root.is_dir():
                raise ValueError(f"Allowed path is not a file or directory: {root}")
            if root not in self._roots:
                self._roots.append(root)
        self._files: Dict[str, Path] = {}
        self._loaded_ids: set[str] = set()

    @property
    def roots(self) -> List[Path]:
        return list(self._roots)

    def list_files(self) -> List[LibraryFile]:
        files: Dict[str, LibraryFile] = {}
        self._files.clear()
        for root in self._roots:
            candidates = [root] if root.is_file() else self._scan_directory(root)
            for candidate in candidates:
                resolved = candidate.resolve(strict=True)
                if resolved.name.lower().endswith(LAYOUT_SUFFIX):
                    continue
                try:
                    relative = resolved.relative_to(root)
                except ValueError:
                    continue
                file_id = self.path_id(resolved)
                if file_id in files:
                    continue
                relative_path = (
                    root.name if root.is_file() else relative.as_posix()
                )
                files[file_id] = LibraryFile(
                    id=file_id,
                    name=resolved.name,
                    relative_path=relative_path,
                    file_format=resolved.suffix.lower().removeprefix("."),
                    size_bytes=resolved.stat().st_size,
                )
                self._files[file_id] = resolved
        return sorted(files.values(), key=lambda item: item.relative_path.lower())

    def resolve(self, file_id: str) -> Path:
        if file_id not in self._files:
            self.list_files()
        if file_id not in self._files:
            raise FileNotFoundError("File is not in the server allow-list")
        return self._files[file_id].resolve(strict=True)

    def mark_loaded(self, file_id: str) -> None:
        self._loaded_ids.add(file_id)

    @staticmethod
    def path_id(path: Path | str) -> str:
        resolved = Path(path).expanduser().resolve(strict=True)
        return hashlib.sha256(str(resolved).encode("utf-8")).hexdigest()

    def mark_loaded_path(self, path: Path | str) -> None:
        self.mark_loaded(self.path_id(path))

    def loaded_ids(self) -> set[str]:
        return set(self._loaded_ids)

    @staticmethod
    def _scan_directory(root: Path) -> List[Path]:
        candidates: List[Path] = []
        for candidate in root.rglob("*"):
            if not candidate.is_file():
                continue
            if candidate.suffix.lower() not in SUPPORTED_SUFFIXES:
                continue
            resolved = candidate.resolve(strict=False)
            try:
                resolved.relative_to(root)
            except ValueError:
                continue
            candidates.append(resolved)
        return candidates


def read_events(path: Path) -> list[Event]:
    if path.name.lower().endswith(LAYOUT_SUFFIX):
        raise ValueError("A layout is not an event file")
    if path.suffix.lower() in YAML_SUFFIXES:
        return load_yaml(path)
    adapter = JsonFileAdapter() if path.suffix.lower() == ".json" else HisFileAdapter()
    events = adapter.load_file(str(path))
    if path.suffix.lower() == ".his" and not events and path.read_bytes().strip():
        raise ValueError("No history records found")
    for event in events:
        if not event.source:
            event.source = str(path)
        if (not isinstance(event.source, str) or event.source in {"__filter__", "__proto__"}
                or not isinstance(event.uuid, str) or not event.uuid
                or any(not isinstance(tag, str) for tags in event.labels.values() for tag in tags)):
            raise ValueError("Invalid event source, UUID or labels")
    return events


def bind_file(workspace: Workspace, paths: dict[str, Path], path: Path,
              events: list[Event]) -> list[str]:
    """Validate ownership before replacing any records, including on reload."""
    grouped: dict[str, list[Event]] = {}
    current_owners = {e.uuid: paths.get(e.source) for e in workspace.events()}
    seen = set()
    for event in events:
        if event.uuid in seen or current_owners.get(event.uuid, path) != path:
            raise FileExistsError(f"Event already exists in the workspace: {event.uuid}")
        seen.add(event.uuid)
        grouped.setdefault(event.source, []).append(event)
    if not grouped:
        grouped[str(path)] = []
    for source in grouped:
        if (source in paths and paths[source] != path) or (
                source not in paths and source in workspace.sources()):
            raise FileExistsError(f"Source already belongs to another file: {source}")
    previous = [s for s, owner in paths.items() if owner == path]
    for source in previous:
        del paths[source]
        workspace.remove_source(source)
    paths.update(dict.fromkeys(grouped, path))
    workspace.load(grouped)
    return sorted(grouped)
