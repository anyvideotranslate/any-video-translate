import os
from pathlib import Path
from types import SimpleNamespace
import time
import unittest
from unittest.mock import MagicMock, patch

import numpy as np
import fast_line_gender as fast
import voice_gender as v


def rows(n):
    return [{"start": i*2., "end": i*2.+1., "speaker": "0", "original": f"Line {i}"} for i in range(n)]


class FastGenderTests(unittest.TestCase):
    def test_uncertain_line_expands_before_pitched_minority_can_trigger_refinement(self):
        data = [{"start":i*4., "end":i*4.+3., "speaker":"0",
                 "original":f"Line {i}"} for i in range(6)]
        calls = []
        def predict(samples,sr,requests,deadline):
            calls.append(requests)
            return {i:{"gender":"female" if i==0 and limit<1.8 else "male",
                        "confidence":.7 if i==0 and limit<1.8 else .99,
                        "sample_seconds":limit,"sample_spans":spans}
                    for i,spans,limit in requests},1
        session = MagicMock()
        with patch.object(v,"_session",session), \
             patch.object(fast,"decode_once",return_value=(np.ones(16000*24),16000)), \
             patch.object(v,"predict_batch",side_effect=predict), \
             patch("pipeline._median_pitch",return_value=220):
            result = fast.analyze_fast(Path("unused"),data)
        self.assertEqual(len(calls),2)
        self.assertEqual(result["refined_ids"],[])
        self.assertFalse(result["groups"]["0"]["mixed"])
        self.assertEqual(result["lines"][0]["assigned_gender"],"male")
        self.assertGreater(calls[1][0][2],calls[0][0][2])
        self.assertLessEqual(sum(r["sample_seconds"] for r in result["sample_audit"]),20)

    def test_deadline_does_not_run_or_replace_evidence_with_coarse_fallback(self):
        with patch.object(v,"_session",MagicMock()), \
             patch.object(fast,"decode_once",return_value=(np.ones(16000*4),16000)), \
             patch.object(v,"predict_batch",side_effect=TimeoutError("deadline")), \
             patch.object(fast,"legacy_result") as coarse:
            result = fast.analyze_fast(Path("unused"),rows(2))
        self.assertTrue(result["budget_exhausted"])
        self.assertFalse(result["analysis_complete"])
        coarse.assert_not_called()
        self.assertNotEqual(result["lines"][0]["assigned_gender"], "unknown")

    def test_timeout_preserves_completed_predictions(self):
        error = TimeoutError("ceiling")
        error.predictions = {0: {"gender":"male","confidence":.99,"sample_seconds":1.}}
        error.batches = 1
        with patch.object(v,"_session",MagicMock()), \
             patch.object(fast,"decode_once",return_value=(np.ones(16000*8),16000)), \
             patch.object(v,"predict_batch",side_effect=error), \
             patch("pipeline._median_pitch",return_value=220):
            result = fast.analyze_fast(Path("unused"),rows(3))
        self.assertEqual(result["groups"]["0"]["majority_gender"],"male")
        self.assertEqual(len(result["sample_audit"]),1)
        self.assertTrue(result["budget_exhausted"])

    def test_target_is_not_inference_deadline(self):
        with patch.object(v,"_session",MagicMock()), \
             patch.object(fast,"decode_once",return_value=(np.ones(16000*8),16000)), \
             patch.object(v,"predict_batch",return_value=({},0)) as predict:
            start = time.monotonic()
            fast.analyze_fast(Path("unused"), rows(3))
        self.assertGreater(predict.call_args.args[3]-start,8.9)

    def analyze(self, data, female=()):
        session = MagicMock()
        session.get_session_options.return_value.intra_op_num_threads = 4
        calls = []
        def predict(samples, sr, requests, deadline):
            calls.append(requests)
            return {i: {"gender": "female" if i in female else "male", "confidence": .99,
                        "sample_seconds": limit, "sample_spans": spans}
                    for i, spans, limit in requests}, 1
        with patch.object(v, "_session", session), \
             patch.object(fast, "decode_once", return_value=(np.ones(3200000), 16000)) as decode, \
             patch.object(v, "predict_batch", side_effect=predict):
            result = fast.analyze_fast(Path("unused"), data)
        decode.assert_called_once()
        return result, calls

    def test_pilot_spreads_long_lines_over_whole_video(self):
        plan = fast.pilot_plan(rows(100))
        self.assertTrue({0, 50, 99}.issubset(plan))
        self.assertGreaterEqual(len(plan), 3)
        self.assertGreaterEqual(sum(plan.values()), 6)
        self.assertLessEqual(sum(plan.values()), 20)

    def test_three_samples_are_one_batch_no_refinement_when_consistent(self):
        result, calls = self.analyze(rows(100))
        self.assertEqual(len(calls), 1)
        self.assertGreaterEqual(result["sampled_lines"], 3)
        self.assertGreaterEqual(result["groups"]["0"]["sample_seconds"], 6)
        self.assertEqual(result["refined_ids"], [])
        self.assertEqual(result["groups"]["0"]["majority_gender"], "male")
        self.assertFalse(result["groups"]["0"]["mixed"])

    def test_fifteen_percent_screen_checks_remaining_lines_and_keeps_split_rule(self):
        result, calls = self.analyze(rows(10), female={1, 4, 5, 7})
        self.assertEqual(len(calls), 2)
        self.assertEqual(result["refined_ids"], ["0"])
        self.assertTrue(result["groups"]["0"]["mixed"])
        self.assertEqual({r["voice_id"] for r in result["lines"]}, {"0:male", "0:female"})
        self.assertEqual(result["groups"]["0"]["line_counts"]["female"], 4)

    def test_single_minor_line_never_splits(self):
        result, _ = self.analyze(rows(10), female={4})
        self.assertFalse(result["groups"]["0"]["mixed"])
        self.assertEqual({r["assigned_gender"] for r in result["lines"]}, {"male"})

    def test_refinement_stays_under_twenty_seconds(self):
        result, calls = self.analyze(rows(100), female={0, 4})
        self.assertEqual(len(calls), 2)
        self.assertLessEqual(sum(r["sample_seconds"] for r in result["lines"]), 20.000001)
        self.assertEqual(result["sampled_lines"], 100)

    def test_under_point_six_lines_inherit_without_model_calls(self):
        data = rows(10)+[{"start": 100., "end": 100.5, "speaker": "0", "original": "Short"}]
        result, calls = self.analyze(data, female={1, 4, 5, 7})
        self.assertTrue(all(10 not in {entry[0] for entry in block} for block in calls))
        self.assertEqual(result["lines"][-1]["sample_seconds"], 0)
        self.assertEqual(result["lines"][-1]["assigned_gender"], "male")

    def test_exact_feature_lengths_are_bucketed_without_padding(self):
        class FakeSession:
            def __init__(self):
                self.shapes = []
            def run(self, outputs, inputs, run):
                self.shapes.append(inputs["features"].shape)
                return [np.tile([3., 0.], (inputs["features"].shape[0], 1))]
        session = FakeSession()
        with patch.object(v, "_session", session):
            result, batches = v.predict_batch(np.ones(16000*6), 16000,
                [(0, [(0, 1)], 1), (1, [(2, 3)], 1), (2, [(4, 4.6)], .6)], time.monotonic()+5)
        self.assertEqual(batches, 2)
        self.assertEqual(sorted(shape[0] for shape in session.shapes), [1, 2])
        self.assertEqual(set(result), {0, 1, 2})
        self.assertGreater(result[0]["confidence"], .95)

    def test_safety_timer_returns_completed_batch_evidence(self):
        class Session:
            calls = 0
            def run(self, outputs, inputs, run):
                self.calls += 1
                if self.calls == 1:
                    return [np.tile([3., 0.], (inputs["features"].shape[0], 1))]
                while not run.terminate:
                    time.sleep(.001)
                raise RuntimeError("terminate flag")
        session = Session()
        with patch.object(v, "_session", session):
            with self.assertRaises(TimeoutError) as caught:
                v.predict_batch(np.ones(16000*6), 16000,
                    [(0, [(0, 1)], 1), (1, [(2, 4)], 2)], time.monotonic()+.1)
        self.assertEqual(caught.exception.batches, 1)
        self.assertEqual(caught.exception.predictions[0]["gender"], "male")
        self.assertNotIn(1, caught.exception.predictions)

    def test_warm_initializer_does_not_reload_per_job(self):
        session = MagicMock()
        with patch.object(v, "_session", session), patch.object(v.MODEL_PATH.__class__, "read_bytes") as read:
            v.initialize()
            v.initialize()
        read.assert_not_called()
        session.run.assert_not_called()

    def test_missing_model_uses_approved_legacy_fallback_without_loading(self):
        with patch.object(v, "_session", None), \
             patch.object(fast, "decode_once", return_value=(np.ones(64000), 16000)), \
             patch("pipeline._median_pitch", return_value=140), \
             patch.object(v, "initialize") as initialize:
            result = fast.analyze_fast(Path("unused"), rows(2))
        initialize.assert_not_called()
        self.assertIn("model_not_loaded", result["fallback"])
        self.assertEqual(result["groups"]["0"]["majority_gender"], "male")


if __name__ == "__main__":
    unittest.main()
