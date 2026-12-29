"""Bounded, resumable traversal of selected public Wikipedia article links."""
from __future__ import annotations

import argparse
from collections import deque
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import time
import unicodedata
from urllib.parse import quote, unquote, urljoin, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


def key(title):
    return "_".join(unicodedata.normalize("NFC", title).split()).strip("_")


def article(url, host):
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.netloc != host or parts.query:
        return None
    if not parts.path.startswith("/wiki/"):
        return None
    title = key(unquote(parts.path[6:]))
    if not title or ":" in title or title.startswith(("/", ".")):
        return None
    return title


class Reader(HTMLParser):
    def __init__(self, url):
        super().__init__()
        self.url = url
        self.links, self.text = set(), []
        self.skip = 0
        self.canonical = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ("style", "script", "noscript"):
            self.skip += 1
        if tag in ("p", "li", "h2", "h3", "tr"):
            self.text.append("\n")
        if tag in ("a", "link") and attrs.get("href"):
            title = article(urljoin(self.url, attrs["href"]), urlsplit(self.url).netloc)
            if title and tag == "a":
                self.links.add(title)
            if title and attrs.get("rel") == "canonical":
                self.canonical = title

    def handle_endtag(self, tag):
        if tag in ("style", "script", "noscript"):
            self.skip = max(0, self.skip - 1)

    def handle_data(self, data):
        if not self.skip:
            self.text.append(data)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def walk(seed, allowed, depth, limit, fetch):
    queue = deque([(seed, None, 0)])
    seen = {seed}
    emitted = set()
    while queue and limit > 0:
        title, parent, level = queue.popleft()
        if title in emitted:
            continue
        page = fetch(title)
        limit -= 1
        canonical = page.get("canonical") or title
        seen.add(canonical)
        if canonical in emitted:
            continue
        if not page.get("error"):
            emitted.add(canonical)
        yield dict(title=title, parent=parent, depth=level,
                   **{k: v for k, v in page.items() if k not in ("text", "links")})
        if level < depth:
            for child in sorted(allowed.intersection(page.get("links", [])) - seen):
                seen.add(child)
                queue.append((child, title, level + 1))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("seed")
    parser.add_argument("topics", type=Path, help="UTF-8 article titles, one per line")
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--lang", choices=["zh", "en"], default="zh")
    parser.add_argument("--limit", type=int, default=30)
    parser.add_argument("--depth", type=int, default=2)
    args = parser.parse_args()
    host = args.lang + ".wikipedia.org"
    cache = args.cache / host
    cache.mkdir(parents=True, exist_ok=True)
    allowed = {key(s) for s in args.topics.read_text(encoding="utf-8-sig").splitlines() if s.strip()}
    opener = build_opener(NoRedirect)

    def fetch(title):
        url = "https://" + host + "/wiki/" + quote(title, safe="()_-,")
        if article(url, host) != title:
            raise ValueError(title)
        file = cache / (hashlib.sha256(url.encode()).hexdigest() + ".json")
        if file.exists():
            return json.loads(file.read_text(encoding="utf-8"))
        time.sleep(1.2)
        try:
            request = Request(url, headers={"User-Agent": "UniversalHistoryResearch/0.1 (local educational study)"})
            with opener.open(request, timeout=15) as response:
                raw = response.read(8_000_001)
                if len(raw) > 8_000_000:
                    raise ValueError("Page too large")
            reader = Reader(url)
            reader.feed(raw.decode("utf-8"))
            page = dict(url=url, canonical=reader.canonical, links=sorted(reader.links),
                        text="".join(reader.text), sha256=hashlib.sha256(raw).hexdigest())
        except (OSError, ValueError) as exc:
            if getattr(exc, "code", None) in (429, 503):
                raise SystemExit("Service busy. Stop and resume later.") from exc
            page = dict(url=url, error=str(exc))
        temp = file.with_suffix(".tmp")
        temp.write_text(json.dumps(page, ensure_ascii=False), encoding="utf-8")
        temp.replace(file)
        return page

    for item in walk(key(args.seed), allowed, args.depth, args.limit, fetch):
        print(json.dumps(item, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
