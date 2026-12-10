"""Offline checks for metering and grouped-request guard fidelity."""
import importlib.util
from pathlib import Path
import unittest
from dataclasses import replace

spec = importlib.util.spec_from_file_location(
    "metered_comparison", Path(__file__).resolve().parents[2] / "scripts/translation-v2-cost-compare.py")
experiment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(experiment)


class ExperimentsTests(unittest.TestCase):
    def setUp(self):
        self.line = experiment.v.SourceLine("id", 0, 1, "This is the source.", "0", "male", "captured", "punctuation")
        self.valid = {"line_id": "id", "source_first_words": ["This", "is", "the", "source."],
                      "translation": "This is the full translation.", "delivery_note": ""}

    def test_actual_corpus_group_sizes(self):
        for count in (67, 69):
            groups = experiment.split_groups(list(range(count)))
            self.assertTrue(all(3 <= len(g) <= 4 for g in groups))
            self.assertEqual([i for group in groups for i in group], list(range(count)))

    def test_same_prefix_guard(self):
        self.assertEqual(experiment.reason_for(self.line, self.valid), "")
        bad = {**self.valid, "source_first_words": ["Wrong"]}
        self.assertEqual(experiment.reason_for(self.line, bad), "source_prefix_mismatch")

    def test_same_id_guard(self):
        self.assertEqual(experiment.reason_for(self.line, {**self.valid, "line_id": "wrong"}), "line_id_mismatch")

    def test_same_length_guard(self):
        source = replace(self.line, text="This is the source we need translated.")
        reply = {**self.valid, "source_first_words": experiment.v.first_words(source.text), "translation": "x"}
        self.assertEqual(experiment.reason_for(source, reply),
                         "translation_under_half_expected_length")

    def test_meter_cached_input_and_output(self):
        meter = experiment.Meter(Path("/tmp/unused"))
        meter.records = [{"usage": {"prompt_tokens": 1000, "completion_tokens": 100,
                                    "prompt_tokens_details": {"cached_tokens": 200}}, "http_status": 200}]
        self.assertAlmostEqual(meter.totals("gpt-6.1-terra")["calculated_api_cost_usd"], .0025)

    def test_duplicate_group_ids_are_withheld(self):
        line2 = experiment.v.SourceLine("id2", 1, 2, "Another source sentence.", "0", "male", "captured", "punctuation")
        class FakeMeter:
            target_language = "Hindi"
            def request(_, model, payload, check, grouped=False):
                if len(payload["target_lines"])==1:
                    source = payload["target_lines"][0]
                    return {"translations":[{"line_id":source["id"],
                        "source_first_words":source["source_first_words"],
                        "translation":source["text"],"delivery_note":""}]}
                return {"translations": [self.valid, self.valid]}
        results = experiment.grouped_translate([self.line, line2], "gpt-6.1-terra", FakeMeter())
        self.assertTrue(all(r.status == "translated" and r.text for r in results.values()))
        self.assertTrue(all(len(r.attempts) == 2 for r in results.values()))

    def test_quota_stops_additional_network_requests(self):
        experiment.QUOTA_EXHAUSTED.set()
        try:
            result = experiment.Meter(Path("/tmp/unused")).request("gpt-6.1-terra", {}, lambda: None)
            self.assertEqual(result, {"_error": "provider_quota_exhausted"})
        finally:
            experiment.QUOTA_EXHAUSTED.clear()

    def test_mini_uses_normal_engine_guards(self):
        results = experiment.v.translate_lines(
            [self.line], "English", "gpt-6-luna",
            lambda model, payload, check: self.valid)
        self.assertEqual(results["id"].status, "translated")


if __name__ == "__main__":
    unittest.main()
