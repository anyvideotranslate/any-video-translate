"""Free regression coverage: fixed budgets, backup selection, cap, and quality."""
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pipeline as p
import video_jobs as j
from translation_v2 import SourceLine, short_variant
from translation_v2_duration import budget, window, estimate
from translation_v2_fitting import fit_line
import translation_v2_client as client


class IndependentFittingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        d = Path(self.temp.name)
        self.job = j.Job("d" * 32, d, d / "input.mp4", "ta", "en", None, 5, 1)
        self.sources = [p.Utterance(0, 1.5, "Keep 10 bags.", "0", "male"),
                        p.Utterance(1.5, 3, "Keep the bag.", "0", "male")]
        self.row = {"text": "10 பைகளை இங்கே வையுங்கள்.",
                    "steps": {"translation": {"version": "v2", "line_id": "a",
                              "short_translation": "10 பைகளை இங்கே வை."},
                              "speech": {"length_checks": []}}}
        self.job.transcript = [self.row]
        self.initial = d / "tts_0000.mp3"

    def audit(self, path, seconds, text="normal"):
        self.row["steps"]["speech"].setdefault("length_checks", []).append({
            "accepted_path": path.name, "input": text,
            "attempts": [{"seconds": seconds}]})
        return path

    def fit(self, seconds):
        self.audit(self.initial, seconds)
        return fit_line(self.job, 0, self.sources[0], self.sources,
                        self.row["text"], self.initial, "", lambda: None)

    def test_speed_cap_accepts_normal_without_any_short_generation_or_rewrite(self):
        # Window is 1.35s; 1.8s fits at 1.333x, but not at natural speed.
        with (patch("translation_v2_voice.checked_voice") as voice,
              patch("translation_v2_voice.shorter_line") as rewrite):
            path, _ = self.fit(1.8)
        self.assertEqual(path, self.initial)
        voice.assert_not_called()
        rewrite.assert_not_called()
        self.assertTrue(self.row["steps"]["translation"]["independent_fitting"]["fits_fixed_window"])

    def test_precomputed_short_fits_without_another_translation_round(self):
        def voice(text, lang, speaker, gender, path, **kwargs):
            return self.audit(path.with_suffix(".mp3"), 1.6, text)
        with (patch("translation_v2_voice.checked_voice", side_effect=voice),
              patch("translation_v2_voice.shorter_line") as rewrite):
            path, text = self.fit(3)
        self.assertEqual(path, self.initial)
        self.assertEqual(text, "10 பைகளை இங்கே வையுங்கள்.")
        self.assertFalse(self.row["steps"]["translation"].get("short_version_used", False))
        rewrite.assert_not_called()

    def test_fixed_repair_budget_does_not_depend_on_previous_placement(self):
        budgets = []
        def reject(job, i, source, text, seconds, check, **kwargs):
            budgets.append(seconds)
            raise p.TranslationError("Optional shorter text was rejected.")
        self.row["steps"]["translation"]["short_translation"] = ""
        with patch("translation_v2_voice.shorter_line", side_effect=reject):
            self.job.dub_cursor_samples = j.SR * 100
            path, text = self.fit(3)
        self.assertEqual(budgets, [])
        self.assertEqual(path, self.initial)
        self.assertEqual(text, self.row["text"])

    def test_upfront_and_later_candidates_share_two_candidate_cap(self):
        rewrites = []
        def voice(text, lang, speaker, gender, path, **kwargs):
            return self.audit(path.with_suffix(".mp3"), 2.5, text)
        def rewrite(job, i, source, text, seconds, check, **kwargs):
            rewrites.append(i)
            job.transcript[i]["steps"]["translation"]["timing_retry"] = {"attempts": 1}
            return "10 பைகளை இங்கே வையுங்கள்."
        with (patch("translation_v2_voice.checked_voice", side_effect=voice),
              patch("translation_v2_voice.shorter_line", side_effect=rewrite)):
            self.fit(3)
        self.assertEqual(rewrites, [])
        self.assertEqual(self.row["steps"]["translation"]["independent_fitting"]["candidate_attempts"], 0)

    def test_longer_optional_audio_cannot_replace_accepted_speech(self):
        def voice(text, lang, speaker, gender, path, **kwargs):
            return self.audit(path.with_suffix(".mp3"), 8, text)
        with (patch("translation_v2_voice.checked_voice", side_effect=voice),
              patch("translation_v2_voice.shorter_line", side_effect=p.TranslationError("rejected"))):
            path, _ = self.fit(3)
        self.assertEqual(path, self.initial)
        self.assertEqual(self.row["steps"]["speech"]["length_checks"][-1]["accepted_path"],
                         self.initial.name)
        self.assertFalse(self.row["steps"]["translation"].get("short_version_used", False))

    def test_placement_never_starts_another_cursor_based_rewrite(self):
        self.audit(self.initial, 3)
        self.row["steps"]["translation"]["short_translation"] = ""
        with patch("translation_v2_voice.shorter_line", side_effect=p.TranslationError("rejected")):
            self.fit(3)
        self.job.dub_cursor_samples = j.SR * 4
        with (patch.object(j, "_decode", side_effect=lambda path, tempo=1:
                            np.zeros(int(j.SR * 3 / tempo))),
              patch("translation_v2_voice.shorter_line", side_effect=AssertionError("serial rewrite"))):
            j._place_line(np.zeros(j.SR * 5), self.sources[0], self.row["text"], 0,
                          self.sources, self.job, tts_path=self.initial)
        self.assertLessEqual(self.row["timing"]["tempo"], 1.4)
        self.assertGreaterEqual(self.row["timing"]["start"], 4.15)

    def test_fixed_windows_do_not_double_book_same_speaker_or_silence(self):
        self.assertAlmostEqual(window(self.sources, 0, 5), 1.35)
        self.assertAlmostEqual(window(self.sources, 1, 5), 3.35)
        self.sources[1].start = .16
        self.assertAlmostEqual(window(self.sources, 0, 5), .01)

    def test_profiles_are_explicit_and_numbers_have_spoken_cost(self):
        self.assertIsNone(estimate("Keep this.", "en"))
        self.assertGreater(estimate("11 ஆம்.", "ta"), estimate("ஆம்.", "ta"))
        source = SourceLine("a", 0, 1, "Keep 10 bags.", "0", "male", "fixture", "punctuation")
        data = budget(source, .5, "ta", 1.4)
        self.assertEqual(data["maximum_natural_spoken_seconds"], .7)
        self.assertFalse(data["request_short_version"])
        self.assertEqual(data["duration_profile_status"], "same-clip-calibrated")
        self.assertEqual(budget(source, .5, "hi", 1.4)["duration_profile_status"], "uncalibrated")

    def test_invalid_backup_cannot_change_numbers_or_bypass_length_floor(self):
        source = SourceLine("a", 0, 1, "Keep 10 bags.", "0", "male", "fixture", "punctuation")
        base = {"line_id": "a", "source_first_words": ["Keep", "10", "bags."],
                "translation": "10 பைகளை இங்கே வையுங்கள்.", "delivery_note": ""}
        self.assertEqual(short_variant(source, {**base, "short_translation": "11 பைகளை வை."})[0], "")
        self.assertEqual(short_variant(source, {**base, "short_translation": "10"})[0], "")
        self.assertTrue(short_variant(source, {**base, "short_translation": "10 பைகளை வை."})[0])

    def test_first_request_uses_dubbing_style_and_returns_both_in_same_schema(self):
        with patch.object(client, "_request", return_value={}) as request:
            client.request_group("gpt-6.1-terra", {"target_lines": [{
                "maximum_natural_spoken_seconds": 1, "request_short_version": True}]}, lambda: None)
        system, schema = request.call_args.args[3:5]
        self.assertIn("DUBBING SCRIPT", system)
        self.assertIn("not a literal translation", system)
        self.assertIn("minimum_translation_non_whitespace_characters", system)
        self.assertIn("short_translation", schema["properties"]["translations"]["items"]["required"])


class OutputBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        d = Path(self.temp.name)
        self.job = j.Job("e" * 32, d, d / "input.mp4", "ta", "en", None, 5, 1)
        self.job.transcript = [{"text": "கதை.", "steps": {"translation": {"version": "v2"}}}]
        self.utts = [p.Utterance(0, 5, "A complete story.")]
        classifier = patch.object(p, "_assign_genders")
        classifier.start()
        self.addCleanup(classifier.stop)

    def process(self, cursor_seconds, rendered=6):
        def dub(*args, **kwargs):
            self.job.dub_cursor_samples = round(cursor_seconds * j.SR)
        with (patch.dict("os.environ", {"TRANSLATION_V2_ENABLED": "true"}),
              patch("translation_v2_streaming.enabled", return_value=False),
              patch.object(j, "_has_audio", return_value=True),
              patch.object(j, "transcribe_utterances", return_value=self.utts),
              patch("translation_v2_jobs.prepare", return_value=(self.utts, ["கதை."], [""])),
              patch.object(j, "_dub_lines", side_effect=dub),
              patch.object(j, "_write_wav"),
              patch("video_render.video_info", return_value={"codec_name": "vp9", "duration": "5", "start_time": "0"}),
              patch("translation_v2_overflow.repair_overflow") as rescue,
              patch.object(j, "_probe_duration", return_value=rendered),
              patch.object(j, "_ffmpeg") as ffmpeg):
            j._process_inner(self.job)
        self.rescue = rescue
        return ffmpeg

    def test_more_than_two_seconds_is_allowed_under_new_three_second_floor(self):
        self.process(7.01, rendered=7.01)
        self.assertFalse(self.job.dub_stats["over_length"])

    def test_allowed_drift_stretches_moving_frames_never_clones_a_tail(self):
        calls = self.process(6)
        args = [str(arg) for call in calls.call_args_list for arg in call.args]
        self.assertTrue(any("setpts=(PTS-STARTPTS)" in arg for arg in args))
        self.assertFalse(any("tpad" in arg for arg in args))

    def test_mux_duration_is_checked_independently(self):
        self.process(9, rendered=9)
        self.assertTrue(self.job.dub_stats["over_length"])
        self.assertEqual(self.job.dub_stats["output_duration_seconds"], 9)
        self.rescue.assert_called_once()


if __name__ == "__main__":
    unittest.main()
