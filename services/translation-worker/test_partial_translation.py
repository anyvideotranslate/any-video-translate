"""Graceful stop preserves a real playable prefix; providers remain mocked."""
import asyncio
import dataclasses
import json
import os
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import numpy as np
from fastapi import FastAPI
import pipeline
import video_jobs as jobs


class PartialTranslationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # These fixtures mock legacy translate_texts, not the ID-joined v2 bridge.
        self.legacy = patch.dict(os.environ, {"TRANSLATION_V2_ENABLED": "false"})
        self.legacy.start()
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.job = jobs.Job("f" * 32, self.root, self.root / "input.mp4",
                            "ml", "en", None, 180, 4, audio_mode="mute",
                            owner_id="isolated-stop-test", add_subtitles=True)
        self.app = FastAPI()
        self.app.include_router(jobs.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),
            base_url="http://test", headers={"x-translation-user-id": self.job.owner_id})
        jobs.JOBS[self.job.id] = self.job
        self.storage = patch.object(jobs, "_storage", None)
        self.storage.start()

    async def asyncTearDown(self):
        await self.client.aclose()
        jobs.JOBS.pop(self.job.id, None)
        self.storage.stop()
        self.legacy.stop()
        self.tmp.cleanup()

    async def test_stop_is_owned_idempotent_and_does_not_delete_or_bill(self):
        with patch.object(jobs, "_save_history", new_callable=unittest.mock.AsyncMock), \
             patch.object(jobs, "_billing_request") as billing:
            unauthorized = await self.client.post(f"/jobs/{self.job.id}/stop",
                headers={"x-translation-user-id": "someone-else"})
            self.assertEqual(unauthorized.status_code, 404)
            for _ in range(2):
                response = await self.client.post(f"/jobs/{self.job.id}/stop")
                self.assertEqual(response.status_code, 200)
                self.assertTrue(response.json()["accepted"])
            self.assertEqual(self.job.stop_completed_duration_sec, 0)
            self.assertEqual(self.job.stop_completed_lines, 0)
            self.assertIsNotNone(self.job.stop_requested_at)
            self.assertTrue(self.job.stop_requested)
            self.assertFalse(self.job.cancelled.is_set())
            billing.assert_not_called()
            self.assertIn(self.job.id, jobs.JOBS)

    async def test_stop_quote_is_owned_readonly_and_uses_completed_source_duration(self):
        self.job.completed_duration_sec = 61
        self.job.progress = .99  # This percentage must not determine the price.
        result = {"completedDurationSec": 61, "consumedMinutes": 2,
                  "releasedMinutes": 2, "billingExempt": False}
        with patch.object(jobs, "_billing_request", new_callable=unittest.mock.AsyncMock,
                          return_value=result) as billing:
            other = await self.client.get(f"/jobs/{self.job.id}/stop-quote",
                headers={"x-translation-user-id": "someone-else"})
            self.assertEqual(other.status_code, 404)
            billing.assert_not_called()
            response = await self.client.get(f"/jobs/{self.job.id}/stop-quote")
            self.assertEqual(response.json(), result)
            self.assertEqual(billing.call_args.args[0], "stop-preview")
            self.assertEqual(billing.call_args.kwargs["completedDurationSec"], 61)
        self.assertFalse(self.job.stop_requested)
        self.assertFalse(self.job.cancelled.is_set())

    async def test_stop_before_output_releases_all_and_retains_summary(self):
        self.job.stop_requested = True
        async def billing(action, *args, **kwargs):
            if action == "settle/partial":
                self.assertEqual(kwargs["completedDurationSec"], 0)
                return {"state": "cancelled", "consumedMinutes": 0, "releasedMinutes": 4}
            return {"state": "cancelled"}
        with patch.object(jobs, "_billing_request", side_effect=billing), \
             patch.object(jobs, "_save_history", new_callable=unittest.mock.AsyncMock), \
             patch.object(jobs, "_start_next_job"), patch.object(jobs, "_schedule_history"), \
             patch.object(jobs, "synthesize_speech") as voice:
            await jobs._run_job(self.job)
        self.assertEqual(self.job.stage, "failed")
        self.assertTrue(self.job.partial)
        self.assertEqual(self.job.consumed_minutes, 0)
        self.assertEqual(self.job.released_minutes, 4)
        self.assertFalse(self.job.cancelled.is_set())
        voice.assert_not_called()

    async def test_real_prefix_video_subtitles_and_no_new_voice_batch(self):
        self.job.minutes = 225  # 180 seconds at 1.25x, rounded once.
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
            "color=c=blue:s=64x64:r=1:d=180", "-f", "lavfi", "-i",
            "anullsrc=r=16000:cl=mono", "-t", "180", "-c:v", "libx264",
            "-c:a", "aac", str(self.job.input_path)], check=True)
        utts = [pipeline.Utterance(start=i*30, end=i*30+1, text=f"Line {i}", speaker="one")
                for i in range(6)]
        self.job.prepared_utterances = [dataclasses.asdict(u) for u in utts]
        voice_file = self.root / "fixture-voice.wav"
        jobs._write_wav(voice_file, np.full(jobs.SR // 2, .1, dtype=np.float32))
        barrier = threading.Barrier(3)
        voice_calls = []
        def voice(*args, **kwargs):
            voice_calls.append(args[0])
            barrier.wait(timeout=10)
            return voice_file
        def history(job):
            if job.completed_lines == 2:
                jobs._freeze_stop(job)
        def words(texts, *args, **kwargs):
            kwargs["delivery_notes"][:] = [""] * len(texts)
            return [f"Translated {i}" for i in range(len(texts))]
        with patch.object(jobs, "prepare_speech_voices"), \
             patch.object(jobs, "translate_texts", side_effect=words), \
             patch.object(jobs, "synthesize_speech", side_effect=voice), \
              patch.object(jobs, "_schedule_history", side_effect=history):
            await asyncio.to_thread(jobs._process, self.job)
        self.assertEqual(len(voice_calls), 3)
        self.assertEqual(self.job.completed_lines, 2)
        self.assertEqual(self.job.completed_duration_sec, 31)
        self.assertTrue(self.job.partial)
        self.assertEqual(len(self.job.transcript), 2)
        for name in ["output.mp4", "download.mp4"]:
            report = json.loads(subprocess.check_output(["ffprobe", "-v", "error",
                "-show_entries", "format=duration", "-of", "json", str(self.root / name)]))
            self.assertAlmostEqual(float(report["format"]["duration"]), 31, delta=.2)
            subprocess.run(["ffmpeg", "-v", "error", "-i", str(self.root / name),
                            "-f", "null", "-"], check=True)
        self.assertTrue((self.root / "captions.vtt").exists())
        self.assertNotIn("Translated 2", (self.root / "subtitles.srt").read_text())
        # The prefix is quoted once with the same rate and subtitle surcharge.
        from translation_policy import quote
        self.assertEqual(quote(31, "en", "ml", True)["minutes"], 39)

    async def test_partial_settlement_uses_completed_duration_and_acknowledges(self):
        self.job.partial = True
        self.job.completed_duration_sec = 61
        actions = []
        async def billing(action, *args, **kwargs):
            actions.append(action)
            if action == "settle/partial":
                self.assertEqual(kwargs["completedDurationSec"], 61)
                return {"state": "settlement_applied", "consumedMinutes": 2, "releasedMinutes": 2}
            return {"state": "settled"}
        with patch.object(jobs, "_billing_request", side_effect=billing):
            self.assertTrue(await jobs._settle_and_acknowledge(self.job))
        self.assertEqual(actions, ["settle/partial", "settle/ack"])
        self.assertEqual((self.job.consumed_minutes, self.job.released_minutes), (2, 2))

    async def test_failed_inflight_segment_preserves_only_contiguous_completed_prefix(self):
        self.job.stage = "dubbing"
        utts = [pipeline.Utterance(i, i+.5, str(i), "one") for i in range(6)]
        barrier = threading.Barrier(3)
        calls = []
        def voice(text, *args, **kwargs):
            calls.append(text)
            barrier.wait(timeout=10)
            if text == "1":
                raise jobs.SpeechServiceError("Fixture speech failure")
            return self.root / "fixture.wav"
        with patch.object(jobs, "prepare_speech_voices"), \
             patch.object(jobs, "synthesize_speech", side_effect=voice), \
              patch.object(jobs, "_place_line"), \
              patch.object(jobs, "_schedule_history", side_effect=lambda job: jobs._freeze_stop(job)):
            await asyncio.to_thread(jobs._dub_lines, np.zeros(1), utts,
                [u.text for u in utts], [""]*6, self.job, lambda: jobs._check_cancelled(self.job))
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.job.completed_lines, 1)
        self.assertEqual(self.job.completed_duration_sec, .5)

    async def test_placement_finishing_after_stop_cannot_extend_cutoff(self):
        self.job.stage = "dubbing"
        self.job.completed_lines = 1
        self.job.completed_duration_sec = 1
        self.job.dub_cursor_samples = jobs.SR
        entered, finish = threading.Event(), threading.Event()
        utts = [pipeline.Utterance(0, 1, "one"), pipeline.Utterance(2, 3, "two")]
        def decode(*args, **kwargs):
            entered.set()
            if not finish.wait(10):
                raise AssertionError("Decode fixture timeout")
            return np.ones(jobs.SR // 2, dtype=np.float32)
        track = np.zeros(4 * jobs.SR)
        with patch.object(jobs, "_decode", side_effect=decode):
            work = asyncio.create_task(asyncio.to_thread(jobs._place_line, track,
                utts[1], "translated two", 1, utts, self.job, tts_path=self.root / "fixture.wav"))
            self.assertTrue(await asyncio.to_thread(entered.wait, 10))
            with patch.object(jobs, "_save_history", new_callable=unittest.mock.AsyncMock):
                first = await self.client.post(f"/jobs/{self.job.id}/stop")
                await self.client.post(f"/jobs/{self.job.id}/stop")
            self.assertEqual(first.json()["job"]["stop_completed_duration_sec"], 1)
            finish.set()
            await work
        self.assertEqual(self.job.completed_lines, 1)
        self.assertEqual(self.job.dub_cursor_samples, jobs.SR)
        self.assertEqual(np.count_nonzero(track), 0)

    async def test_stop_racing_full_settlement_reports_full_consumption_without_redebit(self):
        actions = []
        async def billing(action, *args, **kwargs):
            actions.append(action)
            if action == "settle":
                self.job.stop_requested = True
                return {"state": "settlement_applied"}
            if action == "settle/partial":
                self.assertEqual(kwargs["completedDurationSec"], 180)
                return {"state": "settled", "consumedMinutes": 4, "releasedMinutes": 0}
            return {"state": "settled"}
        with patch.object(jobs, "_process"), \
             patch.object(jobs, "_billing_request", side_effect=billing), \
             patch.object(jobs, "_save_history", new_callable=unittest.mock.AsyncMock), \
             patch.object(jobs, "_start_next_job"), patch.object(jobs, "_schedule_history"):
            await jobs._run_job(self.job)
        self.assertEqual(self.job.stage, "done")
        self.assertTrue(self.job.partial)
        self.assertEqual((self.job.consumed_minutes, self.job.released_minutes), (4, 0))
        self.assertEqual(actions.count("settle"), 1)
        self.assertEqual(actions.count("settle/partial"), 1)

    async def test_subtitles_only_completed_source_is_counted_before_render(self):
        self.job.duration = 4
        self.job.minutes = 5
        self.job.target_lang = "kk"  # A supported subtitles-only target, without a voice.
        self.job.subtitles_only = True
        self.job.add_subtitles = False
        utts = [pipeline.Utterance(0, 1, "one"), pipeline.Utterance(2, 3, "two")]
        self.job.prepared_utterances = [dataclasses.asdict(u) for u in utts]
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
            "color=c=blue:s=64x64:r=1:d=4", "-f", "lavfi", "-i",
            "anullsrc=r=16000:cl=mono", "-t", "4", "-c:v", "libx264",
            "-c:a", "aac", str(self.job.input_path)], check=True)
        def words(texts, *args, **kwargs):
            kwargs["delivery_notes"][:] = [""] * len(texts)
            return texts
        with patch.object(jobs, "translate_texts", side_effect=words), \
             patch.object(jobs, "_schedule_history"), patch.object(jobs, "synthesize_speech") as voice:
            await asyncio.to_thread(jobs._process, self.job)
        voice.assert_not_called()
        self.assertEqual(self.job.completed_duration_sec, 4)
        self.assertEqual(self.job.completed_lines, 2)
        jobs._freeze_stop(self.job)
        self.assertEqual(self.job.stop_completed_duration_sec, 4)

    async def test_finished_job_cannot_be_stopped_during_endpoint_thread_handoff(self):
        original = jobs._freeze_stop
        def finish_before_freeze(job):
            job.stage = "done"
            return original(job)
        with patch.object(jobs, "_freeze_stop", side_effect=finish_before_freeze), \
             patch.object(jobs, "_persist_job") as persist:
            response = await self.client.post(f"/jobs/{self.job.id}/stop")
        self.assertFalse(response.json()["accepted"])
        self.assertTrue(response.json()["completed"])
        self.assertFalse(self.job.stop_requested)
        persist.assert_not_called()
