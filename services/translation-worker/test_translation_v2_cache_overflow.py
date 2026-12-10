from copy import deepcopy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import numpy as np
import pipeline as p
import video_jobs as j
import translation_v2_client as client
from translation_v2_overflow import allowance, repair_overflow
from translation_v2_voice import checked_voice


class CacheTests(unittest.TestCase):
    def test_smaller_prompts_are_used_without_inflating_for_cache(self):
        response = Mock()
        response.raise_for_status = lambda: None
        response.json.return_value = {"choices": [{
            "finish_reason": "stop", "message": {"content": json.dumps(
                {"translations": [{"line_id": "a", "translation": "கதை."}]})}}]}
        target = {"id": "a", "text": "A story.", "source_first_words": ["A", "story."]}
        bodies = []
        def request(*args, **kwargs):
            bodies.append(kwargs["json"])
            return response
        with (patch.object(p.HTTP, "request", side_effect=request),
              patch.object(client, "_pace_openai")):
            for operation in ("group_translation", "single_line_translation", "timing_shortening"):
                payload = {"target_lines": [target]} if operation == "group_translation" else {"target_line": target}
                result = client._request_impl("gpt-6.1-terra", payload, lambda: None,
                                              "old operation instructions", client.SCHEMA, operation)
                self.assertNotIn("_error", result)
        self.assertTrue(all(b["messages"][0]["content"] == "old operation instructions" for b in bodies))
        self.assertEqual([b["response_format"]["json_schema"]["name"] for b in bodies],
                         ["group_translation", "single_line_translation", "timing_shortening"])
        self.assertTrue(all("operation" not in json.loads(b["messages"][1]["content"]) for b in bodies))

    def test_exact_checked_text_reuses_audio_without_another_provider_call(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "voice.mp3"
            path.touch()
            row, cache = {"steps": {"speech": {}}}, {}
            with (patch.object(p, "synthesize_speech", return_value=path) as synth,
                  patch.object(j, "_probe_duration", return_value=.7)):
                a = checked_voice("ஆம்.", "ta", "0", "male", path, step_details=row, cache=cache)
                b = checked_voice("ஆம்.", "ta", "0", "male", path, step_details=row, cache=cache)
            self.assertEqual(a, b)
            self.assertEqual(synth.call_count, 1)
            self.assertTrue(row["steps"]["speech"]["length_checks"][-1]["reused"])

    def test_suspicious_audio_does_not_bypass_quality_retry_or_enter_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "voice.mp3"
            path.touch()
            row, cache = {"steps": {"speech": {}}}, {}
            with (patch.object(p, "synthesize_speech", return_value=path) as synth,
                  patch.object(j, "_probe_duration", return_value=10)):
                for _ in range(2):
                    checked_voice("ஆம்.", "ta", "0", "male", path, step_details=row, cache=cache)
            self.assertEqual(synth.call_count, 4)
            self.assertEqual(cache, {})

    def test_speaker_and_gender_changes_never_share_a_take(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "voice.mp3"
            path.touch()
            cache = {}
            with (patch.object(p, "synthesize_speech", return_value=path) as synth,
                  patch.object(j, "_probe_duration", return_value=.7)):
                for speaker, gender in (("0", "male"), ("1", "male"), ("0", "female")):
                    checked_voice("ஆம்.", "ta", speaker, gender, path,
                                  step_details={"steps": {}}, cache=cache)
            self.assertEqual(synth.call_count, 3)


class OverflowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        path = Path(self.temp.name)
        self.job = j.Job("f" * 32, path, path / "source.mp4", "en", "en", None, 5, 0)
        self.sources = [p.Utterance(0, 2, "I just keep 10 bags.", "0", "male"),
                        p.Utterance(2, 3, "I just keep 11 bags.", "0", "male"),
                        p.Utterance(3, 5, "I just keep 12 bags.", "1", "female")]
        self.durations = [1., 3., 6.]
        for i, (start, end) in enumerate(((0, 1), (2, 5), (6, 12))):
            voice = path / f"tts_{i:04d}.mp3"
            voice.touch()
            self.job.transcript.append({
                "line_id": str(i), "original": self.sources[i].text, "text": self.sources[i].text,
                "timing": {"start": start, "end": end},
                "steps": {"translation": {"version": "v2", "independent_fitting_complete": True},
                          "speech": {"length_checks": [{"accepted_path": voice.name,
                                      "attempts": [{"seconds": self.durations[i]}]}]}}})
        self.job.dub_cursor_samples = j.SR * 12
        self.job.completed_lines = 3
        self.track = np.zeros(j.SR * 12, dtype=np.float32)

    def test_allowance_floor_and_percentage(self):
        self.assertEqual(allowance(10), 3)
        self.assertAlmostEqual(allowance(133.974422), 10.71795376)

    def test_one_suffix_pass_and_global_replacement_never_overlaps(self):
        calls = []
        def rewrite(job, specifications, check):
            for i, *_ in specifications:
                calls.append(i)
                job.transcript[i]["steps"]["translation"]["timing_retry"] = {"attempts": 1}
            return {i: f"keep {10+i} bags." for i, *_ in specifications}
        def voice(text, lang, speaker, gender, path, **kwargs):
            path = path.with_suffix(".mp3")
            path.touch()
            kwargs["step_details"]["steps"]["speech"]["length_checks"].append({
                "accepted_path": path.name, "attempts": [{"seconds": 1.}]})
            return path
        def decode(path, tempo=1):
            seconds = 1 if "safe_filler" in path.name else self.durations[int(path.stem.split("_")[1])]
            return np.zeros(round(j.SR * seconds / tempo))
        with (patch("translation_v2_shortening.shorter_lines", side_effect=rewrite),
              patch("translation_v2_shortening_review._request", side_effect=lambda model, payload, *args: {
                  "reviews": [{"line_id": e["line_id"], "loses_meaning": "no", "reason": "Only filler deleted."}
                              for e in payload["entries"]]}),
              patch("translation_v2_voice.checked_voice", side_effect=voice),
              patch.object(j, "_decode", side_effect=decode)):
            repair_overflow(self.job, self.sources, self.track, lambda: None)
            repair_overflow(self.job, self.sources, self.track, lambda: None)
        self.assertEqual(calls, [1, 2])
        self.assertLess(self.job.dub_cursor_samples / j.SR, 12)
        self.assertEqual(len(self.track), max(j.SR * 5, self.job.dub_cursor_samples))
        timings = [r["timing"] for r in self.job.transcript]
        self.assertTrue(all(a["end"]+.15 <= b["start"]+1/j.SR for a,b in zip(timings,timings[1:])))
        self.assertTrue(all(t["tempo"] <= 1.4 for t in timings))

    def test_optional_failure_keeps_entire_accepted_track_and_does_not_retry(self):
        before = deepcopy(self.job.transcript)
        with patch("translation_v2_shortening.shorter_lines", return_value={2: p.TranslationError("invalid")}) as request:
            repair_overflow(self.job, self.sources, self.track, lambda: None)
            repair_overflow(self.job, self.sources, self.track, lambda: None)
        self.assertEqual(request.call_count, 1)
        self.assertEqual(self.job.dub_cursor_samples, j.SR * 12)
        self.assertEqual(self.job.transcript, before)

    def test_within_allowance_does_not_make_extra_calls(self):
        self.job.dub_cursor_samples = j.SR * 8
        with patch("translation_v2_voice.shorter_line") as request:
            repair_overflow(self.job, self.sources, self.track, lambda: None)
        request.assert_not_called()

    def test_cancellation_is_not_swallowed_as_optional_failure(self):
        self.job.cancelled.set()
        with self.assertRaises(j.JobCancelled):
            repair_overflow(self.job, self.sources, self.track, lambda: j._check_cancelled(self.job))
