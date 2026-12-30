import unittest

from universal_history.chrono.jdn_timestamp import JDNTimestamp
from universal_history.models import Event, Workspace


class TestWorkspaceSignals(unittest.TestCase):

    def test_bulk_load_and_lookup_do_not_flatten_workspace(self):
        class GuardedWorkspace(Workspace):
            def events(self, source=None):
                if source is None:
                    raise AssertionError("Unexpected full workspace scan")
                return super().events(source)

        ws = GuardedWorkspace()
        batch = [Event(str(i), "a", None, None, "event") for i in range(100)]
        ws.load_events(batch)
        self.assertIs(ws.get_by_uuid("99"), batch[-1])
        self.assertIsNone(ws.get_by_uuid("missing"))

    def test_uuid_index_tracks_source_changes_before_signals(self):
        ws = Workspace()
        first = Event("x", "a", None, None, "event")
        moved = Event("x", "b", None, None, "event")
        ws.add(first)
        with self.assertRaises(ValueError):
            ws.add(moved)
        ws.upsert(moved)
        self.assertIs(ws.get_by_uuid("x"), moved)
        self.assertEqual(ws.events("a"), [])
        ws.add(Event("y", "b", None, None, "event"))
        seen = []
        ws.event_removed.connect(lambda uid: seen.append((ws.get_by_uuid("x"), ws.get_by_uuid("y"))))
        ws.load({"b": [moved]})
        self.assertEqual(seen, [(None, None), (None, None)])
        self.assertIs(ws.remove("x"), moved)
        self.assertIsNone(ws.get_by_uuid("x"))
        ws.add(first)
        ws.clear()
        self.assertIsNone(ws.get_by_uuid("x"))

    def test_listeners_are_local_and_can_disconnect(self):
        first, other = Workspace(), Workspace()
        received = []
        first.event_removed.connect(received.append)
        other.event_removed.emit("other")
        first.event_removed.emit("first")
        first.event_removed.disconnect(received.append)
        first.event_removed.emit("after")
        self.assertEqual(received, ["first"])

    def test_upsert_emits_updated_for_existing(self):
        ws = Workspace()
        captured = []
        ws.event_added.connect(lambda e: captured.append(("added", e.uuid)))
        ws.event_updated.connect(lambda e: captured.append(("updated", e.uuid)))

        event = Event("u1", "s1", JDNTimestamp.from_ymd(2000, 1, 1),
                      JDNTimestamp.from_ymd(2000, 1, 1), "event")
        ws.upsert(event)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0][0], "added")

        event2 = Event("u1", "s1", JDNTimestamp.from_ymd(2001, 1, 1),
                       JDNTimestamp.from_ymd(2001, 1, 1), "event")
        ws.upsert(event2)
        self.assertEqual(len(captured), 2)
        self.assertEqual(captured[1][0], "updated")

    def test_remove_emits_removed(self):
        ws = Workspace()
        event = Event("u1", "s1", JDNTimestamp.from_ymd(2000, 1, 1),
                      JDNTimestamp.from_ymd(2000, 1, 1), "event")
        ws.upsert(event)

        captured = []
        ws.event_removed.connect(lambda uid: captured.append(uid))
        ws.remove("u1")
        self.assertEqual(captured, ["u1"])

    def test_load_replaces_existing_source(self):
        ws = Workspace()
        ws.load({"s1": [Event("u1", "s1", JDNTimestamp.from_ymd(2000, 1, 1),
                               JDNTimestamp.from_ymd(2000, 1, 1), "event")]})
        ws.load({"s1": [Event("u2", "s1", JDNTimestamp.from_ymd(2001, 1, 1),
                               JDNTimestamp.from_ymd(2001, 1, 1), "event")]})

        self.assertEqual(len(ws.events("s1")), 1)
        self.assertEqual(ws.events("s1")[0].uuid, "u2")


if __name__ == "__main__":
    unittest.main()
