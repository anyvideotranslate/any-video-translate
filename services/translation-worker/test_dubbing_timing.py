"""Offline timing regressions; real-provider clip verification is separate."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pipeline as p
import video_jobs as j


class DubbingTimingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.job = j.Job("timing", self.root, self.root / "input.mp4", "sv-SE", "en", None, 8, 1, audio_mode="mute")

    def test_fast_alternating_speakers_never_overlap_and_pause_recovers_drift(self):
        utts = [p.Utterance(0, .4, "First", "a"), p.Utterance(.5, .9, "Second", "b"),
                p.Utterance(1, 1.4, "Third", "a"), p.Utterance(5, 5.4, "Fourth", "b")]
        self.job.transcript = [{"steps": {"speech": {}}, "text": u.text} for u in utts]
        track = np.zeros(9 * j.SR, dtype=np.float32)
        def decode(path, tempo=1):
            return np.full(round(j.SR / tempo), .25, dtype=np.float32)
        def translate(*args, **kwargs):
            kwargs["delivery_notes"][:] = [""]
            return ["short"]
        with patch.object(j, "_decode", side_effect=decode), \
             patch.object(j, "translate_texts", side_effect=translate), \
             patch.object(j, "synthesize_speech", return_value=self.root / "voice.wav"):
            for i, u in enumerate(utts):
                j._place_line(track, u, u.text, i, utts, self.job, tts_path=self.root / "voice.wav")
        timings = [x["timing"] for x in self.job.transcript]
        for prev, current in zip(timings, timings[1:]):
            self.assertGreaterEqual(current["start"] - prev["end"], .15 - 1 / j.SR)
        self.assertEqual(timings[-1]["start"], 5)
        self.assertEqual(self.job.dub_stats["shifted_lines"], 2)
        self.assertEqual(self.job.dub_stats["shortened_lines"], 2)
        self.assertGreater(self.job.dub_stats["max_drift_seconds"], 0)
        self.assertLessEqual(float(track.max()), .25)  # never add two voices

    def test_shortening_is_line_local_and_stops_when_it_fits(self):
        u = p.Utterance(0, .5, "The full original meaning", "a")
        self.job.duration = 1
        self.job.transcript = [{"text": "long", "steps": {"speech": {}}}]
        calls = []
        def decode(path, tempo=1):
            seconds = 3 if "short" not in path.name else .6
            return np.zeros(round(seconds * j.SR / tempo), dtype=np.float32)
        def translate(texts, *args, **kwargs):
            calls.append((texts, kwargs))
            kwargs["delivery_notes"][:] = ["urgent"]
            return ["concise"]
        with patch.object(j, "_decode", side_effect=decode), \
             patch.object(j, "translate_texts", side_effect=translate), \
             patch.object(j, "synthesize_speech", side_effect=lambda *args, **kw: args[4].with_suffix(".wav")) as synth:
            j._place_line(np.zeros(j.SR), u, "long", 0, [u], self.job, tts_path=self.root / "initial.wav")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], [u.text])
        self.assertEqual(calls[0][1]["previous_translations"], ["long"])
        self.assertAlmostEqual(calls[0][1]["available_seconds"][0], .85)
        self.assertEqual(synth.call_args.kwargs["delivery_note"], "urgent")
        self.assertEqual(self.job.transcript[0]["text"], "concise")
        self.assertEqual(self.job.transcript[0]["steps"]["speech"]["input"], "concise")

    def test_rejected_optional_shortening_keeps_full_accepted_audio_and_words(self):
        u = p.Utterance(0, .5, "Keep all these facts", "a")
        self.job.duration = 1
        self.job.transcript = [{"text": "complete accepted text", "steps": {"speech": {}}}]
        def decode(path, tempo=1):
            return np.ones(round(3 * j.SR / tempo), dtype=np.float32)
        with patch.object(j, "_decode", side_effect=decode), \
             patch.object(j, "translate_texts", side_effect=p.TranslationError("Meaning would be lost")), \
             patch.object(j, "synthesize_speech") as synth:
            j._place_line(np.zeros(j.SR), u, "complete accepted text", 0, [u], self.job,
                          tts_path=self.root / "accepted.wav", delivery_note="sad, voice breaking")
        synth.assert_not_called()
        self.assertEqual(self.job.transcript[0]["text"], "complete accepted text")
        self.assertEqual(self.job.transcript[0]["timing"]["end"], 2)
        self.assertTrue(self.job.transcript[0]["timing"]["shortening_rejected"])
        self.assertEqual(self.job.dub_stats["shortened_lines"], 0)
        self.assertEqual(self.job.completed_lines, 1)

    def test_shortening_does_not_replace_the_original_delivery_note(self):
        u = p.Utterance(0, .5, "Meaning", "a")
        self.job.duration = 1
        self.job.transcript = [{"text": "long", "steps": {"speech": {}}}]
        def decode(path, tempo=1):
            return np.zeros(round((.6 if "short" in path.name else 3) * j.SR / tempo), dtype=np.float32)
        def translate(*args, **kwargs):
            kwargs["delivery_notes"][:] = ["calm"]
            return ["short"]
        with patch.object(j, "_decode", side_effect=decode), \
             patch.object(j, "translate_texts", side_effect=translate), \
             patch.object(j, "synthesize_speech", side_effect=lambda *args, **kw: args[4].with_suffix(".wav")) as synth:
            j._place_line(np.zeros(j.SR), u, "long", 0, [u], self.job,
                          tts_path=self.root / "initial.wav", delivery_note="sad, voice breaking")
        self.assertEqual(synth.call_args.kwargs["delivery_note"], "sad, voice breaking")

    def test_two_attempt_cap_and_tail_are_not_truncated(self):
        u = p.Utterance(0, .3, "Meaning must remain", "a")
        self.job.duration = .5
        def translate(*args, **kw):
            kw["delivery_notes"][:] = [""]
            return ["still long"]
        track = np.zeros(int(.5 * j.SR), dtype=np.float32)
        with patch.object(j, "_decode", side_effect=lambda path, tempo=1: np.ones(round(3 * j.SR / tempo), dtype=np.float32)), \
             patch.object(j, "translate_texts", side_effect=translate) as short, \
             patch.object(j, "synthesize_speech", return_value=self.root / "voice.wav"):
            j._place_line(track, u, "long", 0, [u], self.job, tts_path=self.root / "initial.wav")
        self.assertEqual(short.call_count, 2)
        self.assertEqual(len(track), 2 * j.SR)
        self.assertIn("duration=2.000", j._audio_filter(self.job))

    def test_at_most_fifteen_percent_over_max_speed_does_not_shorten(self):
        self.job.duration = 1.15  # actual speech budget: one second plus the gap
        u = p.Utterance(0, .8, "Original")
        with patch.object(j, "_decode", side_effect=lambda path, tempo=1: np.zeros(round(1.7 * j.SR / tempo))), \
             patch.object(j, "translate_texts") as shorten:
            j._place_line(np.zeros(2 * j.SR), u, "text", 0, [u], self.job, tts_path=self.root / "voice.wav")
        shorten.assert_not_called()
        self.assertEqual(self.job.dub_stats["sped_up_lines"], 1)

    def test_cancellation_during_shortening_never_places_audio(self):
        self.job.duration = 1
        track = np.zeros(j.SR, dtype=np.float32)
        def translate(*args, **kw):
            self.job.cancelled.set()
            raise j.JobCancelled()
        with patch.object(j, "_decode", return_value=np.ones(3 * j.SR)), \
             patch.object(j, "translate_texts", side_effect=translate), \
             patch.object(j, "synthesize_speech") as synth:
            with self.assertRaises(j.JobCancelled):
                j._place_line(track, p.Utterance(0, .5, "Original"), "text", 0, [p.Utterance(0, .5, "Original")],
                              self.job, tts_path=self.root / "voice.wav")
        self.assertEqual(np.count_nonzero(track), 0)
        synth.assert_not_called()

    def test_merge_requires_same_speaker_nonoverlapping_real_time(self):
        safe = [p.Utterance(0, .5, "one", "a"), p.Utterance(.6, 1, "two", "a"), p.Utterance(1.5, 2, "three", "b")]
        self.assertEqual(p._merge_short(safe)[0].text, "one two")
        for unsafe in [
            [p.Utterance(0, 1, "one", "a"), p.Utterance(.5, 1.5, "two", "a")],
            [p.Utterance(0, .5, "one", "a"), p.Utterance(.6, 1.2, "two", "a"), p.Utterance(1, 2, "three", "b")],
            [p.Utterance(0, .5, "one", "a"), p.Utterance(.6, 1, "two", "b")],
        ]:
            self.assertEqual(len(p._merge_short(unsafe)), len(unsafe))

    def test_translation_sends_duration_and_previous_text_with_matching_keys(self):
        class Response:
            def json(self):
                return {"choices": [{"message": {"content": json.dumps({"translations": {
                    "line_0": {"text": "Kort svar", "delivery_note": "calm"}}})}}]}
        with patch.object(p, "_meaning_failures", return_value=[]), \
             patch.object(p, "_request", return_value=Response()) as request:
            self.assertEqual(p.translate_texts(["A long original"], "sv-SE", "en",
                available_seconds=[.75], previous_translations=["A longer previous translation"]), ["Kort svar"])
        messages = request.call_args.kwargs["json"]["messages"]
        payload = json.loads(messages[1]["content"])
        self.assertEqual(payload["available_seconds"], {"line_0": .75})
        self.assertEqual(payload["previous_translations"], {"line_0": "A longer previous translation"})
        self.assertIn("typical natural", messages[0]["content"])
        self.assertIn("25%", messages[0]["content"])

    def test_merged_speech_obeys_the_same_global_gap(self):
        utterances = p._merge_short([
            p.Utterance(0, .2, "one", "a"), p.Utterance(.25, .45, "two", "a"),
            p.Utterance(.5, .8, "three", "b"),
        ])
        self.assertEqual(utterances[0].text, "one two")
        self.job.transcript = [{"text": u.text, "steps": {"speech": {}}} for u in utterances]
        def translate(*args, **kw):
            kw["delivery_notes"][:] = [""]
            return ["short"]
        with patch.object(j, "_decode", side_effect=lambda path, tempo=1: np.zeros(round(2 * j.SR / tempo))), \
             patch.object(j, "translate_texts", side_effect=translate), \
             patch.object(j, "synthesize_speech", return_value=self.root / "voice.wav"):
            for i, u in enumerate(utterances):
                j._place_line(np.zeros(10 * j.SR), u, u.text, i, utterances, self.job, tts_path=self.root / "voice.wav")
        first, second = [line["timing"] for line in self.job.transcript]
        self.assertGreaterEqual(second["start"] - first["end"], .15 - 1 / j.SR)

    def test_african_timing_uses_concise_bridge_and_keeps_spitch_translation(self):
        token = p.AFRICAN_ACCESS.set(True)
        self.addCleanup(p.AFRICAN_ACCESS.reset, token)
        with patch.object(p, "_translate_batch", return_value=[p.TranslatedLine("Short English")]) as bridge, \
             patch.object(p, "_spitch_text", return_value="Ẹ káàrọ̀") as spitch:
            self.assertEqual(p.translate_texts(["Long English original"], "yo", "en", available_seconds=[1]), ["Ẹ káàrọ̀"])
        self.assertEqual(bridge.call_args.kwargs["available_seconds"], [1])
        self.assertEqual(bridge.call_args.kwargs["timing_target_lang"], "yo")
        self.assertEqual(spitch.call_args.args[1]["text"], "Short English")


if __name__ == "__main__":
    unittest.main()
