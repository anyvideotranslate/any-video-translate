import unittest
from unittest.mock import patch, Mock
from pathlib import Path
import numpy as np

import progressive_language as detector


class ProgressiveTests(unittest.TestCase):
    def test_cached_model_loads_without_network_lookup(self):
        with patch.object(detector, "_model", None), \
                patch("faster_whisper.utils.download_model", return_value="/cached/model") as download, \
                patch("faster_whisper.WhisperModel") as load:
            self.assertIs(detector.model(), load.return_value)
            self.assertIs(detector.model(), load.return_value)
            download.assert_called_once()
            self.assertTrue(download.call_args.kwargs["local_files_only"])
            self.assertEqual(load.call_args.args, ("/cached/model",))
            load.assert_called_once()

    def test_missing_cache_downloads_model_before_loading(self):
        from huggingface_hub.errors import LocalEntryNotFoundError
        with patch.object(detector, "_model", None), \
                patch("faster_whisper.utils.download_model",
                      side_effect=[LocalEntryNotFoundError("not cached"), "/downloaded/model"]) as download, \
                patch("faster_whisper.WhisperModel") as load:
            self.assertIs(detector.model(), load.return_value)
            self.assertEqual(download.call_count, 2)
            self.assertTrue(download.call_args_list[0].kwargs["local_files_only"])
            self.assertNotIn("local_files_only", download.call_args_list[1].kwargs)
            self.assertEqual(load.call_args.args, ("/downloaded/model",))

    def test_corrupt_model_fails_explicitly_without_repeated_download(self):
        with patch.object(detector, "_model", None), \
                patch("faster_whisper.utils.download_model", return_value="/cached/model") as download, \
                patch("faster_whisper.WhisperModel", side_effect=RuntimeError("invalid model")):
            with self.assertRaisesRegex(RuntimeError, "invalid model"):
                detector.model()
            self.assertIsNone(detector._model)
            download.assert_called_once()

    def run_detector(self, probabilities, speech=True, check=lambda: None, transcript=""):
        fake = Mock()
        fake.detect_language.side_effect = [("", 0, p) for p in probabilities]
        raw = Mock(stdout=np.zeros(30 * detector.SR, dtype=np.float32).tobytes())
        spans = [{"start": 0, "end": 30 * detector.SR}] if speech else []
        with patch.object(detector, "model", return_value=fake), \
                patch("subprocess.run", return_value=raw), \
                patch.object(detector, "transcribe_sample", return_value=transcript), \
                patch("faster_whisper.vad.get_speech_timestamps", return_value=spans):
            result = detector.detect(Path("fixture.mp4"), 300, Path("private"), check)
        return result, fake

    def test_first_confident_sample_stops_at_twenty_seconds(self):
        result, fake = self.run_detector([[("en", .95), ("hi", .05)]])
        self.assertEqual(result["sample_count"], 1)
        self.assertEqual(result["samples"][0]["speech_seconds"], 20)
        self.assertEqual(result["language"], "en")
        self.assertFalse(result["requires_source_confirmation"])
        fake.detect_language.assert_called_once()

    def test_second_sample_combines_probabilities_with_speech_weights(self):
        result, fake = self.run_detector([
            [("en", .8), ("hi", .2)], [("en", .96), ("hi", .04)]])
        self.assertEqual(result["sample_count"], 2)
        self.assertAlmostEqual(result["confidence"], (20 * .8 + 15 * .96) / 35, places=5)
        self.assertEqual(result["language"], "en")
        self.assertEqual([x["speech_seconds"] for x in result["samples"]], [20, 15])

    def test_mixed_evidence_never_silently_guesses(self):
        result, fake = self.run_detector([
            [("en", .7), ("hi", .3)], [("en", .2), ("hi", .8)],
            [("en", .6), ("hi", .4)]])
        self.assertEqual(result["sample_count"], 3)
        self.assertEqual(sum(s["speech_seconds"] for s in result["samples"]), 50)
        self.assertIsNone(result["language"])
        self.assertTrue(result["requires_source_confirmation"])
        self.assertEqual(fake.detect_language.call_count, 3)
        ends = [x["search_end_seconds"] for x in result["samples"]]
        self.assertEqual(ends, sorted(set(ends)))

    def test_no_speech_never_calls_language_model(self):
        result, fake = self.run_detector([], speech=False)
        self.assertIsNone(result["language"])
        self.assertTrue(result["requires_source_confirmation"])
        self.assertEqual(result["sample_count"], 0)
        fake.detect_language.assert_not_called()

    def test_cancelled_detection_stops_before_inference(self):
        def cancel():
            raise RuntimeError("cancelled")
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            self.run_detector([], check=cancel)

    def test_conflict_does_not_artificially_increase_certainty(self):
        language, confidence = detector.combine([
            (20, [("en", .9), ("hi", .1)]), (15, [("en", .1), ("hi", .9)])])
        self.assertEqual(language, "en")
        self.assertLess(confidence, .6)

    def test_kannada_script_rescues_low_audio_probability_without_inventing_confidence(self):
        result, fake = self.run_detector(
            [[("kn", .49), ("te", .32), ("ml", .14)]],
            transcript="ನಾನು ನನ್ನ ಜೀವನದಲ್ಲಿ ಮಾತನಾಡುತ್ತೇನೆ")
        self.assertEqual(result["language"], "kn")
        self.assertFalse(result["requires_source_confirmation"])
        self.assertEqual(result["decision_source"], "transcript_script")
        self.assertEqual(result["confidence"], .49)
        self.assertEqual(result["samples"][0]["sample_candidates"][1]["code"], "te")
        fake.detect_language.assert_called_once()

    def test_uncertain_audio_retains_ranked_choices(self):
        result, _ = self.run_detector([
            [("kn", .5), ("te", .3), ("ml", .2)],
            [("kn", .5), ("te", .3), ("ml", .2)],
            [("kn", .5), ("te", .3), ("ml", .2)]])
        self.assertTrue(result["requires_source_confirmation"])
        self.assertEqual([c["code"] for c in result["source_candidates"]], ["kn", "te", "ml"])
