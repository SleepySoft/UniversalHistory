"""Editable, revision-checked timeline arrangements beside an owned data file."""
from __future__ import annotations

import hashlib
from pathlib import Path
import re
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .append import replace_bytes
from .his_adapter import SaveConflictError
from .yaml_adapter import MAX_BYTES, _Loader


class StrictRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Member(StrictRecord):
    id: str = Field(min_length=1)
    part: int = Field(default=0, ge=0)
    manual: bool = False


class Track(StrictRecord):
    name: str = ""
    events: list[str | Member]


class Arrangement(StrictRecord):
    version: Literal[1]
    tracks: list[Track] = Field(max_length=100000)

    @model_validator(mode="after")
    def unique_members(self):
        seen = set()
        for track in self.tracks:
            for item in track.events:
                key = (item, 0) if isinstance(item, str) else (item.id, item.part)
                if not key[0] or key in seen:
                    raise ValueError("Empty or repeated layout member")
                seen.add(key)
        return self


SUFFIX = ".layout.yaml"
NAME = re.compile(r"[\w -]{1,64}")


def layout_path(owner: Path, source: str, name: str) -> Path:
    if name and (not NAME.fullmatch(name) or name.strip() != name):
        raise ValueError("Invalid layout name")
    # JSON can hold several independently arranged sources in one file.
    prefix = owner.name
    if source != str(owner) and owner.suffix.lower() == ".json":
        prefix += "-" + hashlib.sha256(source.encode()).hexdigest()[:16]
    path = owner.with_name(prefix + ("@" + name if name else "") + SUFFIX)
    if owner.is_symlink() or owner.resolve(strict=True) != owner or path.is_symlink():
        raise ValueError("Unsafe layout path")
    return path


def layout_names(owner: Path, source: str) -> list[str]:
    prefix = layout_path(owner, source, "").name[:-len(SUFFIX)] + "@"
    return sorted(p.name[len(prefix):-len(SUFFIX)] for p in owner.parent.iterdir()
                  if p.name.startswith(prefix) and p.name.endswith(SUFFIX)
                  and NAME.fullmatch(p.name[len(prefix):-len(SUFFIX)])
                  and not p.is_symlink() and p.is_file())


def read_layout(path: Path):
    if not path.exists():
        return None, "", None
    if not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise ValueError("Invalid layout file")
    raw = path.read_bytes()
    try:
        data = Arrangement.model_validate(yaml.load(raw.decode("utf-8-sig"), Loader=_Loader))
    except (yaml.YAMLError, ValueError) as exc:
        raise ValueError("Invalid layout file") from exc
    return data, hashlib.sha256(raw).hexdigest(), raw


def write_layout(path: Path, data: Arrangement, revision: str) -> str:
    previous, current, raw = read_layout(path)
    if previous == data:
        return current
    if revision != current:
        raise SaveConflictError("Layout changed on disk")
    content = yaml.safe_dump(data.model_dump(exclude_defaults=True), sort_keys=False,
                             allow_unicode=True, width=100).encode()
    if len(content) > MAX_BYTES:
        raise ValueError("Layout is too large")
    if raw is None:
        try:
            with path.open("xb") as stream:
                stream.write(content)
        except FileExistsError as exc:
            raise SaveConflictError("Layout changed on disk") from exc
    else:
        replace_bytes(path, raw, content)
    return hashlib.sha256(content).hexdigest()
