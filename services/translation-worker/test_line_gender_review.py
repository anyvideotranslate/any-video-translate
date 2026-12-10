import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

import line_gender_review as review
import voice_gender as v


def line(gender, duration, speaker="0"):
    return {"speaker_id": speaker, "predicted_gender": gender,
            "speaking_seconds": duration, "sample_seconds": min(3., duration)}


class LocalLineGenderTests(unittest.TestCase):
    def test_samples_every_line_across_full_timeline_under_each_cap(self):
        rows = [{"speaker": "0", "start": i*5., "end": i*5.+4.} for i in range(100)]
        plan = review.sample_plan(rows)
        self.assertEqual(len(plan), 100)
        self.assertGreater(plan[99], 0)
        self.assertLessEqual(max(plan.values()), 3)
        self.assertAlmostEqual(sum(plan.values()), 60)

    def test_weighted_not_line_count_majority(self):
        rows = [line("male", 10)]+[line("female", 1) for _ in range(4)]
        result = review.resolve_groups(rows)["0"]
        self.assertEqual(result["majority_gender"], "male")
        self.assertTrue(result["mixed"])
        self.assertEqual({r["voice_id"] for r in rows}, {"0:male", "0:female"})

    def test_split_at_exact_quarter_and_three_lines(self):
        rows = [line("male", 3) for _ in range(3)]+[line("female", 1) for _ in range(3)]
        self.assertTrue(review.resolve_groups(rows)["0"]["mixed"])

    def test_large_minority_in_two_lines_does_not_split(self):
        rows = [line("male", 3) for _ in range(5)]+[line("female", 3) for _ in range(2)]
        self.assertFalse(review.resolve_groups(rows)["0"]["mixed"])
        self.assertEqual({r["assigned_gender"] for r in rows}, {"male"})
        self.assertEqual({r["voice_id"] for r in rows}, {"0"})

    def test_one_wrong_line_does_not_flip_voice(self):
        rows = [line("male", 1), line("female", 1), line("male", 1)]
        review.resolve_groups(rows)
        self.assertEqual([r["assigned_gender"] for r in rows], ["male"]*3)

    def test_three_minor_lines_below_quarter_do_not_split(self):
        rows = [line("male", 10)]+[line("female", .5) for _ in range(3)]
        self.assertFalse(review.resolve_groups(rows)["0"]["mixed"])

    def test_unsure_model_uses_line_pitch_without_inventing_confidence(self):
        rows = [{"speaker": "0", "start": 0., "end": 1., "original": "Hello"}]
        with patch.object(v, "_session", object()), \
             patch("pipeline._read_wav", return_value=(np.ones(16000), 16000)), \
             patch.object(v, "predict", return_value={"gender": "female", "confidence": .6,
                                                      "sample_seconds": 1.}), \
             patch("pipeline._median_pitch", return_value=130.):
            result = review.analyze(Path("unused"), rows)
        row = result["lines"][0]
        self.assertEqual(row["model_gender"], "female")
        self.assertEqual(row["predicted_gender"], "male")
        self.assertEqual(row["confidence"], .6)
        self.assertEqual(row["method"], "line_pitch_fallback")
        self.assertFalse(result["production_enabled"])

    def test_missing_model_uses_previous_pitch_method(self):
        rows = [{"speaker": "0", "start": 0., "end": 1., "original": "Hello"}]
        with patch.object(v, "_session", None), \
             patch("pipeline._read_wav", return_value=(np.ones(16000), 16000)), \
             patch("pipeline._median_pitch", return_value=130.):
            result = review.analyze(Path("unused"), rows)
        self.assertEqual(result["lines"][0]["predicted_gender"], "male")
        self.assertIsNone(result["lines"][0]["confidence"])
        self.assertEqual(result["lines"][0]["method"], "legacy_pitch_model_unavailable")

    def test_over_budget_diagnostic_is_explicitly_not_production_enabled(self):
        rows = [{"speaker": "0", "start": 0., "end": 1., "original": "Hello"}]
        with patch.object(v, "_session", None), \
             patch("pipeline._read_wav", return_value=(np.ones(16000), 16000)), \
             patch("pipeline._median_pitch", return_value=130.), \
             patch.object(review.time, "monotonic", side_effect=[0., 17.45]):
            result = review.analyze(Path("unused"), rows)
        self.assertFalse(result["budget_met"])
        self.assertFalse(result["production_enabled"])
        self.assertEqual(result["analysis_seconds"], 17.45)


if __name__ == "__main__":
    unittest.main()
