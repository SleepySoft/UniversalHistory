"""Time UUID checks during fresh model loads, without browser/network overhead."""
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter

from universal_history import Workspace
from universal_history.service.file_library import bind_file, read_events

from .run import prepare


def probe(size):
    workspace = Workspace()
    lookup = workspace.get_by_uuid
    elapsed = 0
    calls = 0

    def timed(key):
        nonlocal calls, elapsed
        start = perf_counter()
        result = lookup(key)
        elapsed += perf_counter() - start
        calls += 1
        return result

    workspace.get_by_uuid = timed
    with TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        prepare(root, size, "json", 1)
        path = next(root.glob("*.json"))
        start = perf_counter()
        bind_file(workspace, {}, path, read_events(path))
        duration = perf_counter() - start
        print(f"{size}: {calls} lookups, {elapsed*1000:.0f} / {duration*1000:.0f} ms ({elapsed/duration:.1%})")


if __name__ == "__main__":
    for n in (1000, 5000, 10000, 20000):
        probe(n)
