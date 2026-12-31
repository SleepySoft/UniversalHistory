"""Checks for the migration fixture. Run against the local depot and frozen evidence."""
import json
import unittest

from .trial import DEPOT, HERE, trial


class ExtractionTrialTests(unittest.TestCase):
    def test_legacy_evidence(self):
        cases = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
        report, evidence, review = trial(DEPOT, cases)
        self.assertEqual(len(evidence), 29)
        self.assertEqual(len({item["uuid"] for item in evidence}), 12)
        self.assertEqual(report["sample"]["person_pairs"], 28)
        self.assertEqual(report["sample"]["lexicon_hits"], 20)
        from .trial import COMPARISON
        self.assertEqual(len([x for x in evidence if "赤壁" in x["quote"] and COMPARISON.search(x["quote"])]), 1)
        self.assertTrue(review)
        self.assertTrue(all(item["end"] - item["start"] == len(item["quote"])
                            for item in review + evidence))
