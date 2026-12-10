import time
import unittest
from pathlib import Path
from unittest.mock import patch, MagicMock
import numpy as np
import pipeline as p
import voice_gender as v


class WholeSpeakerTests(unittest.TestCase):
    def test_samples_include_late_speech_and_exclude_other_speakers(self):
        x = np.arange(16000*120, dtype=np.float32)
        sample, duration, spans = v.sample_spans(x, 16000, [(0, 10), (55, 65), (110, 120)])
        self.assertEqual(duration, 30)
        self.assertEqual(len(sample), 48000)
        self.assertGreater(spans[-1][0], 110)
        self.assertEqual(len(spans), 3)
        self.assertTrue(all(b-a <= 1.001 for a, b in spans))

    def test_duration_counts_overlap_once(self):
        _, duration, _ = v.sample_spans(np.ones(16000*10), 16000, [(0, 4), (3, 8)])
        self.assertEqual(duration, 8)

    def test_one_unlabelled_speaker_keeps_one_gender_after_batched_line_votes(self):
        utterances = [p.Utterance(0, 1, "First."), p.Utterance(2, 3, "Second.")]
        session = MagicMock()
        session.get_session_options.return_value.intra_op_num_threads = 4
        with patch("fast_line_gender.decode_once", return_value=(np.ones(64000), 16000)), \
             patch.object(p, "_median_pitch", return_value=300), \
              patch.object(v, "_session", session), \
              patch.object(v, "predict_batch", return_value=({
                  i: {"gender": "male", "confidence": .95, "speaking_seconds": 1,
                      "sample_seconds": 1} for i in [0, 1]}, 1)) as classify:
            p._assign_genders(Path("unused"), utterances)
        self.assertGreaterEqual(classify.call_count, 1)
        self.assertEqual([u.gender for u in utterances], ["male", "male"])
        self.assertEqual([u.speaker for u in utterances], ["0", "0"])

    def test_mentions_are_not_speaker_gender(self):
        u = [p.Utterance(0, 2, "She's accused of murder.", "judge"),
             p.Utterance(3, 4, "I agree with him.", "lawyer")]
        self.assertEqual(v.context_evidence(u), {})

    def test_direct_address_is_anchored_to_other_speaker(self):
        u = [p.Utterance(0, 2, "Your honor.", "lawyer"),
             p.Utterance(2, 3, "Hang on.", "judge"),
             p.Utterance(3, 4, "Just relax, lady.", "judge")]
        self.assertEqual(v.context_evidence(u)["lawyer"][0]["gender"], "female")
        self.assertNotIn("judge", v.context_evidence(u))

    def test_missing_model_is_explicit_not_female(self):
        with patch.object(v, "_session", None):
            with self.assertRaisesRegex(RuntimeError, "not initialized"):
                v.predict(np.ones(32000), 16000, [(0, 2)], time.monotonic()+3)

    def test_frontend_shape_and_finiteness(self):
        f = v.features(np.random.default_rng(4).normal(0, .1, 32000).astype(np.float32))
        self.assertEqual(f.shape, (1, 80, 201))
        self.assertTrue(np.isfinite(f).all())
        self.assertLess(abs(float(f.mean())), .0001)


if __name__ == "__main__":
    unittest.main()
