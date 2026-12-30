#!/usr/bin/env python3
"""UniversalHistory agent CLI. Python 3.10+, no third-party dependencies."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def options():
    parser = Arguments(description=__doc__)
    parser.add_argument("--url", default=os.getenv("UH_URL", "http://127.0.0.1:8000"),
                        help="URL of the running workspace (default: UH_URL or localhost:8000)")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("schema", help="Discover capabilities and the batch schema")
    commands.add_parser("sources", help="List loaded sources and their actual file paths")
    commands.add_parser("files", help="List files available to open")
    commands.add_parser("open", help="Open an unloaded file by ID").add_argument("file_id")
    document = commands.add_parser("document", help="Read the companion document and quote locations")
    document.add_argument("--source", required=True)
    document.add_argument("--event-id")
    commands.add_parser("create", help="Create a new library file").add_argument("name")
    commands.add_parser("time", help="Check a date or period").add_argument("text")
    commands.add_parser("analyze", help="Send Markdown to configured AI for suggestions").add_argument("file")
    get = commands.add_parser("get", help="Read one event by UUID")
    get.add_argument("uuid")
    get.add_argument("--summary", action="store_true")
    search = commands.add_parser("search", help="Search labels and text, optionally within dates")
    search.add_argument("query", nargs="?", default="")
    search.add_argument("--source")
    search.add_argument("--undated", action="store_true")
    search.add_argument("--field", help="Match an exact label value, for example people")
    search.add_argument("--certain-only", action="store_true", help="Exclude possible time matches")
    search.add_argument("--start", help="Inclusive lower date")
    search.add_argument("--end", help="Inclusive upper date")
    search.add_argument("--limit", type=int, default=20)
    search.add_argument("--offset", type=int, default=0)
    for mode in ("add", "batch"):
        cmd = commands.add_parser(mode, help="Preview events; persist only with --commit")
        cmd.add_argument("--source", required=True, help="Source key, exact path or unique filename")
        cmd.add_argument("--commit", action="store_true", help="Append to the specified file")
        if mode == "batch":
            cmd.add_argument("file", help="UTF-8 JSON array of events, or - for standard input")
        else:
            cmd.add_argument("--title", default="")
            cmd.add_argument("--time", default="")
            cmd.add_argument("--markdown", help="Read Markdown body from a UTF-8 file or -")
            cmd.add_argument("--label", action="append", default=[], metavar="NAME=VALUE",
                             help="Repeat to add people, tags, event, references or other fields")
    return parser.parse_args()


def run(args):
    def call(endpoint, *, query=None, data=None):
        url = args.url.rstrip("/") + "/api/" + endpoint
        if query:
            url += "?" + urlencode({k: v for k, v in query.items() if v is not None})
        body = data
        if data is not None and not isinstance(data, bytes):
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        with urlopen(Request(url, data=body, headers=headers), timeout=70 if endpoint == "agent/analyze" else 30) as response:
            return json.load(response)

    def target(value):
        sources = call("sources")
        matches = [s for s in sources if value in (s["source"], s["path"])]
        if not matches:
            matches = [s for s in sources if s["path"] and
                       s["path"].replace("\\", "/").split("/")[-1] == value]
        if len(matches) != 1:
            raise ValueError("Unknown or ambiguous target. Run sources and specify a unique source.")
        if not matches[0]["path"] and args.command != "search":
            raise ValueError("This source has no writable file")
        return matches[0]["source"]

    command = args.command
    if command in {"sources", "schema", "files"}:
        return call(command)
    if command == "open":
        files = call("files")["files"]
        match = next((f for f in files if f["id"] == args.file_id), None)
        if not match or match["loaded"]:
            raise ValueError("Unknown or already loaded file. Check files and sources.")
        return call("files/load", data={"file_id": args.file_id})
    if command == "document":
        return call("document", query={"source": target(args.source), "event_id": args.event_id})
    if command == "create":
        return call("files/import", query={"name": args.name}, data=b"")
    if command == "time":
        return call("parse_time", query={"text": args.text})
    if command == "get":
        return call("events/" + quote(args.uuid, safe=""), query={"summary": int(args.summary)})
    if command == "search":
        return call("agent/search", query={"q": args.query, "field": args.field, "undated": args.undated, "start": args.start, "end": args.end,
                    "source": target(args.source) if args.source else None,
                    "certain_only": args.certain_only, "limit": args.limit, "offset": args.offset})

    def read_text(path):
        raw = sys.stdin.buffer.read() if path == "-" else Path(path).read_bytes()
        return raw.decode("utf-8-sig")

    if command == "analyze":
        return call("agent/analyze", data={"text": read_text(args.file)})
    if command == "batch":
        events = json.loads(read_text(args.file))
        if not isinstance(events, list) or not 1 <= len(events) <= 100:
            raise ValueError("Expected a JSON array of 1 to 100 event objects")
    else:
        labels = {"event": [read_text(args.markdown)]} if args.markdown else {}
        for spec in args.label:
            name, sep, value = spec.partition("=")
            if not sep or not name or not value.strip():
                raise ValueError("Use --label NAME=VALUE")
            labels.setdefault(name, []).append(value)
        title = args.title
        if not title and labels.get("event"):
            title = labels["event"][0].strip().split("\n")[0].lstrip("# ").strip()[:80]
        events = [{"title": title, "time": args.time, "labels": labels}]
    return call("agent/events", data={"source": target(args.source), "events": events,
                                      "dry_run": not args.commit})


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    try:
        result = run(options())
    except HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(body)["detail"]
        except (ValueError, KeyError, TypeError):
            detail = body[:500]
        error = {"status": exc.code, "error": detail}
    except (ValueError, OSError) as exc:
        error = {"error": str(exc)}
    else:
        print(json.dumps(result, ensure_ascii=False))
        return 0
    print(json.dumps(error, ensure_ascii=False), file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
