"""Read standalone YAML collections and one-to-many document annotations."""
from __future__ import annotations

import hashlib
from pathlib import Path
from uuid import NAMESPACE_URL, uuid4, uuid5

import yaml

from universal_history.chrono.jdn_timestamp import JDNTimestamp
from universal_history.chrono.projection import project
from universal_history.models.event import resolve_times
from universal_history.models import Event

YAML_SUFFIXES = {".yaml", ".yml"}
TEXT_SUFFIXES = {".md", ".txt"}
MAX_BYTES = 16 * 1024 * 1024
_FIELDS = {"title": "title", "brief": "brief", "note": "event", "time": "time",
           "people": "people", "places": "location", "organizations": "organization",
           "tags": "tags", "part_of": "part_of", "references": "references",
           "related_events": "related_events"}
_SCALARS = {"title", "brief", "note", "time"}


class _Loader(yaml.SafeLoader):
    """Reject duplicate keys, aliases and deeply nested input before construction."""

    def __init__(self, stream):
        super().__init__(stream)
        self.descend_stack = []

    def compose_node(self, parent, index):
        if self.check_event(yaml.AliasEvent) or len(self.descend_stack) > 48:
            raise ValueError("Unsupported YAML alias or nesting depth")
        self.descend_stack.append(None)
        try:
            return super().compose_node(parent, index)
        finally:
            self.descend_stack.pop()

    def construct_object(self, node, deep=False):
        if isinstance(node, yaml.ScalarNode) and node.tag not in {
            "tag:yaml.org,2002:" + kind for kind in ("str", "null", "bool", "int", "float")
        }:
            raise ValueError("Unsupported YAML tag")
        return super().construct_object(node, deep)

    def construct_mapping(self, node, deep=False):
        keys = set()
        for key, _ in node.value:
            if key.tag != "tag:yaml.org,2002:str" or key.value in keys:
                raise ValueError("YAML requires unique string keys")
            keys.add(key.value)
        for key, value in node.value:
            if key.value in ("time", "id", "event_id", "document_id") and isinstance(value, yaml.ScalarNode):
                value.tag = "tag:yaml.org,2002:str"
        return super().construct_mapping(node, deep)


# Dates, zero-padded years are text in this format.
_Loader.yaml_implicit_resolvers = {
    key: [(tag, rule) for tag, rule in rules if tag != "tag:yaml.org,2002:timestamp"]
    for key, rules in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def new_yaml() -> bytes:
    return f"version: 1\ndocument_id: {uuid4()}\nevents: []\n".encode()


def _read(raw: bytes) -> dict:
    if len(raw) > MAX_BYTES:
        raise ValueError("File exceeds 16 MiB")
    try:
        loader = _Loader(raw.decode("utf-8-sig") if raw.strip() else "events: []")
    except yaml.YAMLError as exc:
        raise ValueError("Invalid YAML") from exc
    try:
        doc = loader.get_single_data()
    except (yaml.YAMLError, TypeError, OverflowError) as exc:
        raise ValueError("Invalid YAML") from exc
    finally:
        loader.dispose()
    if (not isinstance(doc, dict) or str(doc.get("version", 1)) != "1"
            or not isinstance(doc.get("events"), list)):
        raise ValueError("Expected version 1 YAML with an events list")
    doc["version"] = 1
    if "document_id" in doc:
        _text(doc["document_id"])
    if not isinstance(doc.get("mentions", []), list):
        raise ValueError("Expected a list of event references")
    for item in doc.get("mentions", []):
        if not isinstance(item, dict):
            raise ValueError("Invalid event reference")
        _text(item.get("event_id"))
        _quotes(item)
    return doc


def _text(value) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Expected nonempty YAML text")
    return value


def _values(values):
    if not isinstance(values, list):
        raise ValueError("Expected a list of strings")
    return [_text(v) for v in values]


def _quotes(item):
    evidence = item.get("evidence", [])
    if not isinstance(evidence, list) or any(not isinstance(v, dict) for v in evidence):
        raise ValueError("Expected evidence entries with a quote")
    for v in evidence:
        for field in ("prefix", "suffix"):
            if not isinstance(v.get(field, ""), str):
                raise ValueError("Invalid quote context")
    return [_text(v.get("quote")) for v in evidence]


def _events(doc: dict, path: Path) -> list[Event]:
    records = []
    seen = set()
    for row in doc["events"]:
        if not isinstance(row, dict) or not isinstance(row.get("labels", {}), dict):
            raise ValueError("Expected YAML event mappings")
        uid = _text(row.get("id"))
        if uid in seen:
            raise ValueError("Duplicate YAML event ID")
        seen.add(uid)
        labels = {k: _values(v) for k, v in row.get("labels", {}).items()}
        if set(labels).intersection([*_FIELDS.values(), "evidence"]):
            raise ValueError("Use dedicated YAML fields for built-in labels")
        for field, label in _FIELDS.items():
            if field in row:
                labels[label] = [_text(row[field])] if field in _SCALARS else _values(row[field])
        if quotes := _quotes(row):
            labels["evidence"] = quotes
        if uid in labels.get("part_of", []):
            raise ValueError("An event cannot be its own parent")
        since = until = None
        if "time" in row:
            if "time_raw" in row:
                original = _text(row["time_raw"])
                if project(original).normalized == row["time"]:
                    labels["time"] = [original]
            if project(labels["time"][0]).status == "invalid":
                raise ValueError(f"Invalid event time for {uid}")
        elif "jdn_us" in row:
            pair = _values(row["jdn_us"])
            since, until = [JDNTimestamp(int(s)) for s in pair]
        records.append(Event(uid, str(path), since, until, _text(row.get("focus", "event")), labels))
    # Edges to unloaded files are allowed. Check the local subgraph iteratively.
    parents = {e.uuid: set(e.all_tags("part_of")) & seen for e in records}
    children = {}
    for child, ids in parents.items():
        for uid in ids:
            children.setdefault(uid, []).append(child)
    ready = [uid for uid, ids in parents.items() if not ids]
    while ready:
        uid = ready.pop()
        del parents[uid]
        for child in children.get(uid, []):
            parents[child].remove(uid)
            if not parents[child]:
                ready.append(child)
    if parents:
        raise ValueError("Circular part_of relationship")
    resolve_times(records)
    return records


def load_yaml(path: Path) -> list[Event]:
    return _events(_read(path.read_bytes()), path)


def _row(event, previous):
    row = dict(previous)
    row["id"] = event.uuid
    labels = dict(event.labels)
    for field, label in _FIELDS.items():
        row.pop(field, None)
        if values := labels.pop(label, []):
            if field in _SCALARS and len(values) != 1:
                raise ValueError(f"Expected one value for {field}")
            row[field] = values[0] if field in _SCALARS else values
    row.pop("time_raw", None)
    if "time" in row:
        expression = project(row["time"])
        if expression.normalized and expression.normalized != row["time"]:
            row["time_raw"], row["time"] = row["time"], expression.normalized
    row.pop("jdn_us", None)
    if "time" not in row and (event.since is not None or event.until is not None):
        if not event.has_time():
            raise ValueError("Provide both event endpoints")
        row["jdn_us"] = [str(event.since.value), str(event.until.value)]
    row.pop("focus", None)
    if event.focus_label != "event":
        row["focus"] = event.focus_label
    quotes = labels.pop("evidence", [])
    if quotes != _quotes(previous):
        if quotes:
            old = {v["quote"]: v for v in previous.get("evidence", [])}
            row["evidence"] = [old.get(quote, {"quote": quote}) for quote in quotes]
        else:
            row.pop("evidence", None)
    row.pop("labels", None)
    if labels:
        row["labels"] = labels
    return row


def yaml_bytes(original: bytes, path: Path, events: list[Event], *, append=False) -> bytes:
    doc = _read(original)
    doc.setdefault("document_id", _document_id(doc, path))
    loaded = _events(doc, path)
    previous = {row["id"]: row for row in doc["events"]}
    if append:
        events = loaded + events
    rows = {e.uuid: _row(e, previous.get(e.uuid, {})) for e in events}
    doc["events"] = [rows[key] for key in dict.fromkeys([*previous, *rows]) if key in rows]
    out = yaml.safe_dump(doc, allow_unicode=True, sort_keys=False, width=100).encode()
    parsed = _events(_read(out), path)
    # A changed reference may have moved dependent dates since the last snapshot.
    def stored(e):
        return (e.labels, e.focus_label, e.source, None if e.time_text() else (e.since, e.until))
    if len(parsed) != len(events) or {e.uuid: stored(e) for e in parsed} != {e.uuid: stored(e) for e in events}:
        raise ValueError("YAML fields or dates would change on reload")
    return out


def _document_id(doc: dict, path: Path) -> str:
    return doc.get("document_id") or str(uuid5(NAMESPACE_URL, path.resolve().as_uri()))


def mentions(path: Path) -> set[str]:
    return {m["event_id"] for m in _read(path.read_bytes()).get("mentions", [])}


def document_path(path: Path) -> Path | None:
    body = path.with_suffix("")
    if path.suffix.lower() in YAML_SUFFIXES and body.suffix.lower() in TEXT_SUFFIXES:
        return body
    return None


def document_view(path: Path, raw: bytes, event_id: str | None) -> dict:
    if len(raw) > MAX_BYTES:
        raise ValueError("File exceeds 16 MiB")
    text = raw.decode("utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    doc = _read(path.read_bytes())
    anchors = []
    candidates = [item for item in doc["events"] if item["id"] == event_id]
    candidates.extend(m for m in doc.get("mentions", []) if m["event_id"] == event_id)
    for item in candidates:
        for entry in item.get("evidence", []):
            quote = entry["quote"]
            prefix, suffix = entry.get("prefix", ""), entry.get("suffix", "")
            needle = prefix + quote + suffix
            pos = text.find(needle)
            unique = pos >= 0 and text.find(needle, pos + 1) < 0
            anchors.append({"quote": quote, "start": pos + len(prefix) if unique else None})
    return {"document_id": _document_id(doc, path), "name": path.stem, "text": text,
            "revision": hashlib.sha256(raw).hexdigest(), "anchors": anchors}
