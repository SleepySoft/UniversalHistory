"""Checks for the migration fixture. Run from UniversalHistory alongside History."""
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
        self.assertEqual([item["title"] for item in report["chibi"] if item["comparison"]],
                         ["西罗马帝国"])
        self.assertTrue(review)
        self.assertTrue(all(item["end"] - item["start"] == len(item["quote"])
                            for item in review + evidence))
