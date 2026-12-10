"""No-provider regression tests for early voices, ordered placement and pacing."""
from pathlib import Path
import os
import tempfile
import threading
import unittest
from unittest.mock import patch

import numpy as np
import pipeline as p
import translation_v2_client as client
import translation_v2_jobs as bridge
import translation_v2_streaming as streaming
import video_jobs as j


class StreamingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        d = Path(self.temp.name)
        self.job = j.Job("b"*32, d, d/"input.mp4", "hi", "en", None, 20, 1)
        self.utterances = [
            p.Utterance(i*2, i*2+1.5, "Keep the bag.", "0", "male", True, "fixture",
                        [{"start": i*2+k*.5, "end": i*2+(k+1)*.5,
                          "word": word.lower().strip("."), "punctuated_word": word, "speaker": 0}
                         for k, word in enumerate(["Keep", "the", "bag."])])
            for i in range(7)]
        self.voice_started = threading.Event()
        self.indices = {source.id: i for i, source in enumerate(bridge.rebuild_lines(self.utterances))}
        self.placed = []
        self.voices = []
        self.environment = patch.dict(os.environ, {
            "NODE_ENV": "development", "TRANSLATION_V2_MODE": "grouped",
            "TRANSLATION_V2_MODEL": "gpt-6.1-terra", "TRANSLATION_V2_GROUP_SIZE": "3-4"})
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def request(self, model, payload, check):
        for row in payload["target_lines"]:
            self.assertGreater(row["maximum_natural_spoken_seconds"], 0)
            self.assertGreater(row["available_video_seconds"], 0)
            self.assertAlmostEqual(row["maximum_natural_spoken_seconds"],
                                   row["available_video_seconds"] * 1.4, places=4)
            import math
            self.assertEqual(row["minimum_translation_non_whitespace_characters"],
                             math.ceil(.5*len("".join(row["text"].split()))))
        self.assertTrue(all("maximum_natural_spoken_seconds" not in row
                            for row in payload["context_before"] + payload["context_after"]))
        if self.indices[payload["target_lines"][0]["id"]] >= 4:
            self.assertTrue(self.voice_started.wait(3), "later group waited but no early voice started")
        check()
        return {"translations": [
            {"line_id": row["id"], "source_first_words": row["source_first_words"],
             "translation": "बैग यहाँ रखो।", "delivery_note": "fixture note"}
            for row in payload["target_lines"]]}

    def voice(self, text, lang, speaker, gender, path, **kwargs):
        self.voices.append(path.name)
        kwargs["step_details"]["steps"]["speech"]["fixture_audit"] = "preserved"
        kwargs["step_details"]["steps"]["speech"]["length_checks"] = [
            {"accepted_path": path.with_suffix(".wav").name, "attempts": [{"seconds": 1.0}]}]
        self.voice_started.set()
        return path.with_suffix(".wav")

    def place(self, track, u, text, index, utterances, job, *args, **kwargs):
        self.placed.append(index)
        job.transcript[index]["timing"] = {"start": u.start, "end": u.end}

    def run_stream(self, request=None, history=None):
        with (patch.object(bridge, "request_group", side_effect=request or self.request),
              patch("translation_v2_voice.checked_voice", side_effect=self.voice),
              patch.object(j, "prepare_speech_voices"),
              patch.object(j, "_place_line", side_effect=self.place),
              patch.object(j, "_persist_job"),
              patch.object(j, "_schedule_history", side_effect=history)):
            return streaming.prepare_and_dub(
                self.job, self.utterances, np.zeros(j.SR*20), lambda: None)

    def test_first_voice_precedes_last_group_and_rows_keep_voice_audit(self):
        rebuilt = self.run_stream()
        self.assertEqual(len(rebuilt), 7)
        self.assertEqual(self.placed, list(range(7)))
        self.assertEqual(self.job.completed_lines, 7)
        self.assertAlmostEqual(self.job.progress, .85)
        self.assertTrue(all(row["steps"]["speech"]["fixture_audit"] == "preserved"
                            for row in self.job.transcript))
        self.assertEqual(self.job.public()["translated_chunks"], 7)
        self.assertEqual(self.job.public()["voiced_chunks"], 7)

    def test_later_ready_group_can_start_voice_while_first_group_is_pending(self):
        def out_of_order(model, payload, check):
            if self.indices[payload["target_lines"][0]["id"]] == 0:
                self.assertTrue(self.voice_started.wait(3))
            check()
            return {"translations": [
                {"line_id": row["id"], "source_first_words": row["source_first_words"],
                 "translation": "बैग यहाँ रखो।", "delivery_note": ""}
                for row in payload["target_lines"]]}
        self.run_stream(request=out_of_order)
        self.assertTrue(self.voices[0].startswith("tts_0004"))
        self.assertEqual(self.placed, list(range(7)))

    def test_rejected_first_group_recovers_and_generates_voice(self):
        def reject(model, payload, check):
            return {"translations": [
                {"line_id": row["id"], "source_first_words": ["WRONG"],
                 "translation": "बैग यहाँ रखो।", "delivery_note": ""}
                for row in payload["target_lines"]]}
        self.run_stream(request=reject)
        self.assertTrue(self.voices)
        self.assertEqual(self.job.completed_lines,7)

    def test_late_rejection_recovers_and_does_not_leave_translation_threads(self):
        def late_reject(model, payload, check):
            result = self.request(model, payload, check)
            if self.indices[payload["target_lines"][0]["id"]] >= 4:
                for row in result["translations"]:
                    row["source_first_words"] = ["WRONG"]
            return result
        self.run_stream(request=late_reject)
        self.assertTrue(self.voice_started.is_set())
        self.assertEqual(self.job.completed_lines,7)
        self.assertFalse(any(t.name.startswith("v2-translate") for t in threading.enumerate()))

    def test_stop_preserves_only_placed_prefix_and_joins_translation(self):
        def stop(job):
            if job.completed_lines == 1:
                job.stop_requested = True
        self.run_stream(history=stop)
        self.assertEqual(self.job.completed_lines, 1)
        self.assertEqual(self.placed, [0])
        self.assertFalse(any(t.name.startswith("v2-translate") for t in threading.enumerate()))

    def test_timing_repairs_overlap_but_placement_is_ordered_and_retry_is_spent_once(self):
        ready, lock = threading.Event(), threading.Lock()
        started = []
        original = self.voice

        def long_voice(*args, **kwargs):
            path = original(*args, **kwargs)
            speech = kwargs["step_details"]["steps"]["speech"]
            speech["length_checks"][-1]["attempts"][-1]["seconds"] = (
                1.0 if "_short_1" in path.name else 6.0)
            return path

        def shorten(job, specifications, check):
            check()
            self.assertEqual(len(specifications), 6)
            result = {}
            for index, source, text, budget, words in specifications:
                started.append(index)
                self.assertNotIn("timing_retry", job.transcript[index]["steps"]["translation"])
                job.transcript[index]["steps"]["translation"]["timing_retry"] = {"attempts": 1}
                result[index] = text
            return result

        with (patch("translation_v2_shortening.shorter_lines", side_effect=shorten),
              patch.object(self, "voice", side_effect=long_voice),
              patch("translation_policy.voice_provider", return_value="gemini")):
            self.run_stream()
        self.assertEqual(self.placed, list(range(7)))
        self.assertEqual(len(started), len(set(started)))
        self.assertEqual(started, [])
        self.assertTrue(all("timing_retry" not in r["steps"]["translation"]
                            for r in self.job.transcript[:6]))
        self.assertNotIn("timing_retry", self.job.transcript[-1]["steps"]["translation"])
        self.assertFalse(any(t.name.startswith("timing-repair") for t in threading.enumerate()))

    def test_invalid_parallel_repair_keeps_speech_and_joins_workers(self):
        original = self.voice

        def long_voice(*args, **kwargs):
            path = original(*args, **kwargs)
            kwargs["step_details"]["steps"]["speech"]["length_checks"][-1]["attempts"][-1]["seconds"] = 6
            return path

        def reject(job, specifications, *args, **kwargs):
            return {i: p.TranslationError("The timing rewrite needs review.") for i, *_ in specifications}

        with (patch("translation_v2_shortening.shorter_lines", side_effect=reject),
              patch.object(self, "voice", side_effect=long_voice),
              patch("translation_policy.voice_provider", return_value="gemini")):
            self.run_stream()
        self.assertEqual(self.placed, list(range(7)))
        self.assertEqual(self.job.completed_lines, 7)
        self.assertFalse(any(t.name.startswith("timing-repair") for t in threading.enumerate()))

    def test_other_voice_providers_do_not_use_old_cursor_wave_planner(self):
        with (patch("translation_v2_timing_waves.plan", side_effect=AssertionError("unexpected wave")),
              patch("translation_policy.voice_provider", return_value="spitch")):
            self.run_stream()
        self.assertEqual(self.placed, list(range(7)))

    def test_production_streams_but_subtitles_do_not(self):
        with patch.dict(os.environ, {"NODE_ENV": "production"}):
            self.assertTrue(streaming.enabled(self.job))
        self.job.subtitles_only = True
        self.assertFalse(streaming.enabled(self.job))


class AdaptivePacingTests(unittest.TestCase):
    def setUp(self):
        self.values = {name: getattr(client, name) for name in (
            "_OPENAI_NEXT", "_OPENAI_COOLDOWN_UNTIL")}
        self.addCleanup(lambda: [setattr(client, name, value) for name, value in self.values.items()])
        client._OPENAI_NEXT = 13
        client._OPENAI_COOLDOWN_UNTIL = 0
        self.environment = patch.dict(os.environ, {"NODE_ENV": "development"})
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def observe(self, headers):
        from types import SimpleNamespace
        with patch.object(client.time, "monotonic", return_value=10):
            client._observe_openai_limits(SimpleNamespace(headers=headers), "gpt-6.1-terra")

    def test_observed_limit_replaces_fixed_three_second_interval(self):
        self.observe({"x-ratelimit-limit-requests": "100"})
        with (patch.object(client.time, "monotonic", return_value=10),
              patch.object(client.time, "sleep", side_effect=AssertionError("unexpected spacing"))):
            for _ in range(5):
                client._pace_openai(lambda: None, "gpt-6.1-terra")
        self.assertEqual(client._OPENAI_COOLDOWN_UNTIL, 0)

    def test_missing_headers_keep_conservative_interval(self):
        self.observe({})
        with (patch.object(client.time, "monotonic", return_value=10),
              patch.object(client.time, "sleep", side_effect=AssertionError("unexpected spacing"))):
            client._pace_openai(lambda: None, "gpt-6.1-terra")

    def test_low_token_headroom_respects_reset_and_never_clears_cooldown(self):
        from types import SimpleNamespace
        self.observe({"x-ratelimit-limit-requests": "100",
                      "x-ratelimit-remaining-tokens": "20", "x-ratelimit-reset-tokens": "1m500ms"})
        self.assertEqual(client._OPENAI_COOLDOWN_UNTIL, 0)
        with patch.object(client.time, "monotonic", return_value=10):
            client._cooldown_openai(SimpleNamespace(headers={
                "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "1m500ms"}))
        self.assertEqual(client._OPENAI_COOLDOWN_UNTIL, 70.5)
        self.observe({"x-ratelimit-limit-requests": "100"})
        self.assertEqual(client._OPENAI_COOLDOWN_UNTIL, 70.5)

    def test_production_observation_does_not_impose_spacing(self):
        before = client._OPENAI_NEXT
        with patch.dict(os.environ, {"NODE_ENV": "production"}):
            self.observe({"x-ratelimit-limit-requests": "100"})
        self.assertEqual(client._OPENAI_NEXT, before)

    def test_production_has_no_three_second_spacing(self):
        client._OPENAI_NEXT = 0
        with (patch.dict(os.environ, {"NODE_ENV": "production"}),
              patch.object(client.time, "monotonic", return_value=10)):
            client._pace_openai(lambda: None, "gpt-6.1-terra")
        self.assertEqual(client._OPENAI_NEXT, 0)

    def test_initial_and_timing_requests_burst_inside_shared_token_budget(self):
        import httpx
        from concurrent.futures import ThreadPoolExecutor
        import pipeline as pipeline
        lock, release, full = threading.Lock(), threading.Event(), threading.Event()
        active, peak = [0], [0]

        def post(*args, **kwargs):
            with lock:
                active[0] += 1
                peak[0] = max(peak[0], active[0])
                if active[0] == 7:
                    full.set()
            release.wait(2)
            with lock:
                active[0] -= 1
            return httpx.Response(200, json={
                "choices": [{"finish_reason": "stop", "message": {"content": "{}"}}]},
                request=httpx.Request("POST", "https://api.openai.com/v1/chat/completions"))

        with (patch.object(pipeline.HTTP, "request", side_effect=post),
              ThreadPoolExecutor(max_workers=7) as pool):
            futures = [pool.submit(client._request, "gpt-6.1-terra", {}, lambda: None,
                                   client.SYSTEM, client.SCHEMA, "timing_shortening") for _ in range(7)]
            try:
                self.assertTrue(full.wait(1))
                self.assertEqual(peak[0], 7)
            finally:
                release.set()
            for future in futures:
                self.assertEqual(future.result(), {})
        self.assertEqual(peak[0], 7)

    def test_reset_parser_rejects_unknown_format(self):
        self.assertEqual(client._reset_seconds("1m2.5s"), 62.5)
        self.assertIsNone(client._reset_seconds("tomorrow"))


if __name__ == "__main__":
    unittest.main()
