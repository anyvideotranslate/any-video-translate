"""Regression tests for upload and processing cancellation."""
import asyncio
import hashlib
import hmac
import os
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import pipeline

import video_jobs
from main import _billing_generation_registered, app


class CancellationTests(unittest.IsolatedAsyncioTestCase):
    async def test_remeasured_seconds_require_exact_confirmation_before_reserving(self):
        for duration, charge in [(0.1,5),(5,5),(12.3,13),(108,108)]:
            with patch.object(video_jobs, "_probe_duration", return_value=duration), \
                 patch.object(video_jobs, "_start_next_job"):
                response=await self.client.post("/jobs",
                    data={"target_lang":"en","source_lang":"en","confirmed_minutes":str(charge),"confirmed_multiplier":"1"},
                    files={"file":("sample.wav",b"fixture","audio/wav")})
            self.assertEqual(response.status_code,200,response.text)
            self.assertEqual(response.json()["minutes"],charge)
            await self.client.delete("/jobs/"+response.json()["job_id"])
        self.billing_calls.clear()
        for confirmed in [None,12]:
            data={"target_lang":"en","source_lang":"en","confirmed_multiplier":"1"}
            if confirmed is not None:data["confirmed_minutes"]=str(confirmed)
            with patch.object(video_jobs,"_probe_duration",return_value=12.3):
                response=await self.client.post("/jobs",data=data,
                    files={"file":("sample.wav",b"fixture","audio/wav")})
            self.assertEqual(response.status_code,409,response.text)
        self.assertEqual(self.billing_calls,[])

    async def test_translate_request_with_timing_metadata_does_not_crash(self):
        import json
        with patch.object(video_jobs, "_probe_duration", return_value=9), \
             patch.object(video_jobs, "_start_next_job") as start:
            response = await self.client.post(
                "/jobs",
                data={"target_lang": "en", "confirmed_minutes":"9", "confirmed_multiplier":"1", "client_timing": json.dumps({
                    "ext": "mp4", "duration_sec": 9, "metadata_ms": 17,
                    "quote_visible_ms": 250, "upload_ms": 40, "preparation_ms": 50,
                    "confirmation_ms": 20,
                })},
                files={"file": ("clip.mp4", b"fixture", "video/mp4")},
            )
        self.assertEqual(response.status_code, 200, response.text)
        start.assert_called_once()
        self.assertEqual(self.billing_calls[0][0], "reserve")

    async def test_invalid_timing_extension_rejects_before_credit_reservation(self):
        with patch.object(video_jobs, "_start_next_job") as start:
            response = await self.client.post(
                "/jobs", data={"target_lang": "en", "confirmed_minutes":"5", "confirmed_multiplier":"1", "client_timing": '{"ext":"../mp4"}'},
                files={"file": ("clip.mp4", b"fixture", "video/mp4")},
            )
        self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(self.billing_calls, [])
        start.assert_not_called()

    async def test_invalid_duration_never_reserves_credits_or_starts_paid_work(self):
        for duration in [None, 0, -1, float("nan"), float("inf")]:
            with self.subTest(duration=duration), \
                 patch.object(video_jobs, "_probe_duration", return_value=duration), \
                 patch.object(video_jobs, "_billing_request") as billing, \
                 patch.object(video_jobs, "_start_next_job") as start:
                response = await self.client.post(
                    "/jobs", data={"target_lang": "en", "confirmed_minutes":"5", "confirmed_multiplier":"1"},
                    files={"file": ("video.mp4", b"fixture", "video/mp4")},
                )
                self.assertEqual(response.status_code, 400, response.text)
                billing.assert_not_called()
                start.assert_not_called()
                self.assertFalse(video_jobs.JOBS)

    async def test_unsigned_worker_requests_are_denied_even_during_billing_startup(self):
        _billing_generation_registered.clear()
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test",
            ) as unsigned:
                for path in ["/jobs", "/upload-intents", "/jobs/" + "a" * 32 + "/correct"]:
                    response = await unsigned.post(path, content=b"not valid multipart",
                                                   headers={"x-translation-user-id": "spoofed-owner"})
                    self.assertEqual(response.status_code, 403, response.text)
        finally:
            _billing_generation_registered.set()

    async def test_free_correction_is_once_and_child_cannot_correct_again(self):
        import time
        parent_id = "a" * 32
        parent_dir = Path(self.temp_dir.name) / parent_id
        parent_dir.mkdir()
        original = parent_dir / "input.mp4"
        original.write_bytes(b"original fixture")
        parent = video_jobs.Job(parent_id, parent_dir, original, "en", "auto", None, 9, 1,
                                owner_id="test-clerk-user", stage="done", finished=time.time(),
                                detected_language="ta", filename="spoken.mp4")
        video_jobs.JOBS[parent_id] = parent
        calls = []

        async def correction_billing(action, user_id, job_id, minutes=None, **extra):
            calls.append((action, job_id, minutes, extra))
            return {"reserved": True, "saved": True}

        with patch.object(video_jobs, "_billing_request", side_effect=correction_billing), \
             patch.object(video_jobs, "_start_next_job"):
            first = await self.client.post(
                f"/jobs/{parent_id}/correct", json={"source_lang": "hi-IN"},
                headers={"x-translation-signed-in": "1"},
            )
            self.assertEqual(first.status_code, 200, first.text)
            self.assertEqual(first.json()["minutes"], 0)
            child = video_jobs.JOBS[first.json()["job_id"]]
            self.assertEqual(child.correction_of, parent_id)
            self.assertEqual(child.input_path.read_bytes(), original.read_bytes())
            self.assertTrue(child.public()["correction_used"])
            duplicate = await self.client.post(
                f"/jobs/{parent_id}/correct", json={"source_lang": "hi"},
                headers={"x-translation-signed-in": "1"},
            )
            self.assertEqual(duplicate.status_code, 409)
            child.stage = "done"
            child.finished = time.time()
            chained = await self.client.post(
                f"/jobs/{child.id}/correct", json={"source_lang": "ta"},
                headers={"x-translation-signed-in": "1"},
            )
            self.assertEqual(chained.status_code, 409)
            self.assertEqual(len([c for c in calls if c[0] == "reserve-correction"]), 1)

    async def test_signed_in_duration_limit_is_30_minutes_and_guest_limit_stays_five(self):
        with patch.object(video_jobs, "_probe_duration", return_value=1800.01):
            too_long = await self.client.post(
                "/jobs", data={"target_lang": "en"},
                files={"file": ("clip.mp4", b"fixture", "video/mp4")},
                headers={"x-translation-signed-in": "1"},
            )
            self.assertEqual(too_long.status_code, 400)
            self.assertIn("30 minutes", too_long.json()["detail"])
        with patch.object(video_jobs, "_probe_duration", return_value=301):
            guest = await self.client.post(
                "/jobs", data={"target_lang": "en"},
                files={"file": ("clip.mp4", b"fixture", "video/mp4")},
            )
            self.assertEqual(guest.status_code, 400)
            self.assertIn("5 minutes", guest.json()["detail"])
            with patch.object(video_jobs, "_start_next_job"):
                signed_in = await self.client.post(
                    "/jobs", data={"target_lang": "en", "confirmed_minutes":"301", "confirmed_multiplier":"1"},
                    files={"file": ("clip.mp4", b"fixture", "video/mp4")},
                    headers={"x-translation-signed-in": "1"},
                )
                self.assertEqual(signed_in.status_code, 200, signed_in.text)
                self.assertEqual(signed_in.json()["minutes"], 301)

    async def asyncSetUp(self):
        # Admission fixtures use dummy input bytes; real format probing is tested
        # with generated audio/video in test_audio_output.
        self.format_probe = patch("audio_output.configure")
        self.format_probe.start()
        self.addCleanup(self.format_probe.stop)
        track_probe = patch("audio_output.media_tracks", return_value={"has_video": True, "has_audio": True})
        track_probe.start()
        self.addCleanup(track_probe.stop)
        # These request tests exercise already-initialized workers. Startup
        # failures and retry admission are covered separately.
        resources = patch("main._resources_ready", True)
        resources.start()
        self.addCleanup(resources.stop)
        _billing_generation_registered.set()
        self.temp_dir = tempfile.TemporaryDirectory()
        self.jobs_dir = patch.object(video_jobs, "JOBS_DIR", Path(self.temp_dir.name))
        self.jobs_dir.start()
        video_jobs.JOBS.clear()
        video_jobs.UPLOAD_INTENTS.clear()
        video_jobs.ACTIVE_UPLOADS.clear()
        video_jobs._pending_job_ids.clear()
        video_jobs._active_job_id = None
        video_jobs._active_paid_job_ids.clear()
        signature = hmac.new(
            os.environ["SESSION_SECRET"].encode(),
            b"any-video-translate-internal-gateway-v1",
            hashlib.sha256,
        ).hexdigest()
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
            headers={
                "x-translation-proxy-auth": signature,
                "x-translation-user-id": "test-clerk-user",
            },
        )
        self.billing_calls = []

        async def fake_billing(action, user_id, job_id, minutes=None, **extra):
            if action == "job-state":
                return {"saved": True}
            if action == "start":  # Lease bookkeeping; no money moves.
                return {"started": True}
            self.billing_calls.append((action, user_id, job_id, minutes))
            return {
                "reserve": {"state": "reserved"},
                "settle": {"state": "settlement_applied"},
                "settle/ack": {"state": "settled"},
                "release": {"state": "cancelled"},
            }[action]

        self.billing_patch = patch.object(video_jobs, "_billing_request", side_effect=fake_billing)
        self.billing_patch.start()

    async def asyncTearDown(self):
        await self.client.aclose()
        self.billing_patch.stop()
        expiry_tasks = [
            task for task in asyncio.all_tasks()
            if task is not asyncio.current_task()
            and task.get_coro().__qualname__.endswith("_expire_finished_job")
        ]
        for task in expiry_tasks:
            task.cancel()
        if expiry_tasks:
            await asyncio.gather(*expiry_tasks, return_exceptions=True)
        video_jobs.JOBS.clear()
        video_jobs.UPLOAD_INTENTS.clear()
        video_jobs.ACTIVE_UPLOADS.clear()
        video_jobs._pending_job_ids.clear()
        video_jobs._active_job_id = None
        video_jobs._active_paid_job_ids.clear()
        self.jobs_dir.stop()
        self.temp_dir.cleanup()

    async def test_invalid_target_dialogue_fails_and_releases_hold_without_settlement(self):
        job = video_jobs.Job("invalid-tamil", Path(self.temp_dir.name), Path("input.mp4"),
                             "ta-IN", "auto", None, 10, 1, owner_id="test-clerk-user")
        video_jobs.JOBS[job.id] = job
        with patch.object(video_jobs, "_process", side_effect=pipeline.TranslationError(
            "Translation into Tamil could not be verified. Please try again.",
        )):
            await video_jobs._run_job(job)
        self.assertEqual(job.stage, "failed")
        self.assertIn("Tamil", job.error)
        self.assertEqual([call[0] for call in self.billing_calls], ["release"])

    async def test_priority_comes_from_billing_not_a_client_header_and_positions_follow_priority(self):
        replies = iter(["free", "paid", "free"])

        async def billing(action, *args, **kwargs):
            return {"priority": next(replies)} if action == "reserve" else {"saved": True}

        with patch.object(video_jobs, "_billing_request", side_effect=billing), \
             patch.object(video_jobs, "_probe_duration", return_value=2), \
             patch.object(video_jobs, "_start_next_job"):
            results = [
                await self.client.post("/jobs", data={"target_lang": "sv-SE", "confirmed_minutes":"5", "confirmed_multiplier":"1"},
                                       headers={"x-translation-priority": "paid"},
                                       files={"file": ("clip.mp4", b"fixture", "video/mp4")})
                for _ in range(3)
            ]
        self.assertTrue(all(r.status_code == 200 for r in results))
        jobs = [video_jobs.JOBS[r.json()["job_id"]] for r in results]
        self.assertEqual([j.priority for j in jobs], ["free", "paid", "free"])
        self.assertEqual([j.public()["queue_position"] for j in jobs], [2, 1, 3])
        self.assertEqual(video_jobs._ordered_waiting_ids(), [jobs[1].id, jobs[0].id, jobs[2].id])

    async def test_full_trial_queue_releases_rejected_hold_but_accepts_paid_job(self):
        for i in range(video_jobs.MAX_FREE_QUEUED_JOBS):
            job = video_jobs.Job(f"trial-{i}", Path(self.temp_dir.name), Path("input.mp4"),
                                 "sv-SE", "auto", None, 2, 1, owner_id="test-clerk-user")
            video_jobs.JOBS[job.id] = job
            video_jobs._pending_job_ids.append(job.id)
        actions = []
        priorities = iter(["free", "paid"])

        async def billing(action, *args, **kwargs):
            actions.append(action)
            return {"priority": next(priorities)} if action == "reserve" else {"state": "cancelled"}

        with patch.object(video_jobs, "_billing_request", side_effect=billing), \
             patch.object(video_jobs, "_probe_duration", return_value=2), \
             patch.object(video_jobs, "_start_next_job") as start:
            async def upload():
                return await self.client.post("/jobs", data={"target_lang": "sv-SE", "confirmed_minutes":"5", "confirmed_multiplier":"1"},
                                              files={"file": ("clip.mp4", b"fixture", "video/mp4")})
            free = await upload()
            paid = await upload()
        self.assertEqual(free.status_code, 429)
        self.assertEqual(free.headers["retry-after"], "30")
        self.assertEqual(paid.status_code, 200)
        self.assertEqual(video_jobs.JOBS[paid.json()["job_id"]].priority, "paid")
        self.assertEqual(actions[:3], ["reserve", "release", "reserve"])
        self.assertNotIn("settle", actions)
        start.assert_called_once()

    async def test_paid_lane_moves_while_existing_trial_finishes_and_new_trials_wait(self):
        events = {key: threading.Event() for key in ("trial", "paid-1", "paid-2")}
        releases = {key: threading.Event() for key in events}
        starts = []

        def process(job):
            starts.append(job.id)
            events[job.id].set()
            releases[job.id].wait(timeout=5)

        for key, priority in [("trial", "free"), ("paid-1", "paid"), ("paid-2", "paid"), ("waiting-trial", "free")]:
            directory = Path(self.temp_dir.name) / key
            directory.mkdir()
            video_jobs.JOBS[key] = video_jobs.Job(
                key, directory, directory / "input.mp4", "sv-SE", "auto", None, 2, 1,
                owner_id="test-clerk-user", priority=priority,
            )
        with patch.object(video_jobs, "_process", side_effect=process):
            try:
                video_jobs._pending_job_ids.append("trial")
                video_jobs._start_next_job()
                self.assertTrue(await asyncio.to_thread(events["trial"].wait, 3))
                video_jobs._pending_job_ids.extend(["waiting-trial", "paid-1", "paid-2"])
                video_jobs._start_next_job()
                self.assertTrue(await asyncio.to_thread(events["paid-1"].wait, 3))
                self.assertTrue(await asyncio.to_thread(events["paid-2"].wait, 3))
                self.assertEqual(set(starts), {"trial", "paid-1", "paid-2"})
                self.assertEqual(video_jobs.JOBS["paid-1"].public()["queue_position"], 0)
                self.assertEqual(video_jobs.JOBS["trial"].public()["queue_position"], 0)
                self.assertEqual(video_jobs.JOBS["paid-2"].public()["queue_position"], 0)
                self.assertEqual(video_jobs.JOBS["waiting-trial"].public()["queue_position"], 1)
                releases["paid-1"].set()
                self.assertTrue(await asyncio.to_thread(events["paid-2"].wait, 3))
                self.assertEqual(starts, ["trial", "paid-1", "paid-2"])
                self.assertEqual((await self.client.delete("/jobs/waiting-trial")).status_code, 200)
                self.assertFalse(video_jobs.JOBS["trial"].cancelled.is_set())
            finally:
                for release in releases.values():
                    release.set()
                for _ in range(200):
                    if video_jobs._active_job_id is None and not video_jobs._active_paid_job_ids:
                        break
                    await asyncio.sleep(0.01)
        self.assertIsNone(video_jobs._active_job_id)
        self.assertFalse(video_jobs._active_paid_job_ids)
        self.assertNotIn("waiting-trial", video_jobs.JOBS)

    def test_paid_queue_capacity_is_bounded_independently_of_trial_capacity(self):
        for i in range(video_jobs.MAX_PAID_QUEUED_JOBS):
            job = video_jobs.Job(f"paid-{i}", Path(self.temp_dir.name), Path("input.mp4"),
                                 "sv-SE", "auto", None, 2, 1, priority="paid")
            video_jobs.JOBS[job.id] = job
        with self.assertRaises(video_jobs.HTTPException) as raised:
            video_jobs._check_queue_capacity("paid")
        self.assertEqual(raised.exception.status_code, 429)
        video_jobs._check_queue_capacity("free")

    def test_process_priority_context_is_reset_after_failure(self):
        job = video_jobs.Job("paid-context", Path(self.temp_dir.name), Path("input.mp4"),
                             "sv-SE", "auto", None, 2, 1, priority="paid")

        def process(_):
            self.assertEqual(video_jobs.JOB_PRIORITY.get(), "paid")
            raise RuntimeError("fixture failure")

        with patch.object(video_jobs, "_process_inner", side_effect=process):
            with self.assertRaises(RuntimeError):
                video_jobs._process(job)
        self.assertEqual(video_jobs.JOB_PRIORITY.get(), "free")

    async def test_speech_rate_limit_error_is_safe_and_releases_hold_without_settlement(self):
        job = video_jobs.Job("speech-rate-limit", Path(self.temp_dir.name), Path("input.mp4"),
                             "ta-IN", "auto", None, 10, 1, owner_id="test-clerk-user")
        video_jobs.JOBS[job.id] = job
        with patch.object(video_jobs, "_process", side_effect=video_jobs.SpeechServiceError(
            "Google speech generation is still rate-limited after waiting and retrying.",
        )):
            await video_jobs._run_job(job)
        self.assertEqual(job.stage, "failed")
        self.assertIn("rate-limited", job.error)
        self.assertEqual([call[0] for call in self.billing_calls], ["release"])

    async def test_direct_paid_post_is_rejected_before_upload(self):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as direct_client:
            response = await direct_client.post("/upload-intents")
            self.assertEqual(response.status_code, 403)
            response = await direct_client.post("/%6aobs")
            self.assertEqual(response.status_code, 403)

    async def test_audio_mode_validation_and_mix(self):
        job = video_jobs.Job("sample", Path(self.temp_dir.name), Path("input.mp4"), "sv-SE", "auto", None, 10, 1, owner_id="test-clerk-user")
        self.assertIn(f"volume={video_jobs.ORIGINAL_VOLUME}", video_jobs._audio_filter(job))
        job.audio_mode = "mute"
        muted = video_jobs._audio_filter(job)
        self.assertIn("[1:a:0]atrim=duration=10.000", muted)
        self.assertNotIn("[0:a:0]", muted)
        response = await self.client.post(
            "/jobs",
            data={"target_lang": "sv-SE", "audio_mode": "unknown"},
            files={"file": ("sample.wav", b"media bytes", "audio/wav")},
        )
        self.assertEqual(response.status_code, 422)

    async def test_finished_result_is_downloadable(self):
        job_dir = Path(self.temp_dir.name) / "ready"
        job_dir.mkdir()
        (job_dir / "output.mp4").write_bytes(b"finished mp4 bytes")
        job = video_jobs.Job("ready", job_dir, job_dir / "input.mp4", "sv-SE", "auto", None, 10, 1, owner_id="test-clerk-user")
        job.stage = "done"
        video_jobs.JOBS[job.id] = job

        response = await self.client.get("/jobs/ready/result")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "video/mp4")
        self.assertIn("attachment", response.headers["content-disposition"])
        self.assertEqual(response.content, b"finished mp4 bytes")

    async def test_owner_purge_waits_for_worker_ack_before_confirming_media_cleanup(self):
        job_dir = Path(self.temp_dir.name) / "settled-before-ack"
        job_dir.mkdir()
        media_path = job_dir / "output.mp4"
        media_path.write_bytes(b"synthetic media")
        job = video_jobs.Job(
            "settled-before-ack",
            job_dir,
            job_dir / "input.mp4",
            "sv-SE",
            "auto",
            None,
            10,
            1,
            owner_id="test-clerk-user",
        )
        # The debit is settled, but the Python worker has not completed its
        # acknowledgement handshake and therefore still owns the media.
        job.stage = "done"
        job.worker_active = True
        video_jobs.JOBS[job.id] = job

        response = await self.client.post(
            "/internal/account-media-purge",
            json={"userId": "test-clerk-user"},
        )
        self.assertEqual(response.status_code, 409)
        self.assertIn("active translation work", response.json()["detail"])
        self.assertTrue(job_dir.exists())
        self.assertTrue(media_path.exists())
        self.assertIn(job.id, video_jobs.JOBS)

        job.worker_active = False
        response = await self.client.post(
            "/internal/account-media-purge",
            json={"userId": "test-clerk-user"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"purged": 1})
        self.assertFalse(job_dir.exists())
        self.assertNotIn(job.id, video_jobs.JOBS)

    async def test_finished_result_expires_after_twenty_four_hours(self):
        self.assertEqual(video_jobs.RESULT_TTL_SEC, 24 * 60 * 60)
        job_dir = Path(self.temp_dir.name) / "expired"
        job_dir.mkdir()
        (job_dir / "output.mp4").write_bytes(b"expired media")
        job = video_jobs.Job("expired", job_dir, job_dir / "input.mp4", "sv-SE", "auto", None, 10, 1, owner_id="test-clerk-user")
        job.stage = "done"
        job.finished = video_jobs.time.time() - video_jobs.RESULT_TTL_SEC - 1
        video_jobs.JOBS[job.id] = job

        response = await self.client.get("/jobs/expired/result")
        self.assertEqual(response.status_code, 404)
        self.assertNotIn(job.id, video_jobs.JOBS)
        self.assertFalse(job_dir.exists())

    async def test_cancel_before_upload_arrives_rejects_job(self):
        response = await self.client.post("/upload-intents")
        self.assertEqual(response.status_code, 200)
        upload_id = response.json()["upload_id"]
        self.assertEqual(
            (await self.client.delete(f"/upload-intents/{upload_id}")).status_code, 200
        )
        response = await self.client.post(
            "/jobs",
            data={"target_lang": "sv-SE", "upload_id": upload_id, "confirmed_minutes":"5", "confirmed_multiplier":"1"},
            files={"file": ("sample.wav", b"media bytes", "audio/wav")},
        )
        self.assertEqual(response.status_code, 409)
        self.assertFalse(video_jobs.JOBS)
        self.assertFalse(list(Path(self.temp_dir.name).iterdir()))

    def test_cancel_during_retry_backoff_prevents_another_provider_call(self):
        cancelled = threading.Event()
        response = httpx.Response(
            503,
            request=httpx.Request("POST", "https://provider.invalid/transcribe"),
        )

        def check_cancelled():
            if cancelled.is_set():
                raise video_jobs.JobCancelled()

        with (
            patch.object(pipeline.HTTP, "request", return_value=response) as request,
            patch.object(
                pipeline.time,
                "sleep",
                side_effect=lambda _seconds: cancelled.set(),
            ) as sleep,
        ):
            with self.assertRaises(video_jobs.JobCancelled):
                pipeline._request(
                    "POST",
                    "https://provider.invalid/transcribe",
                    check_cancelled=check_cancelled,
                )

        request.assert_called_once()
        sleep.assert_called_once()
        self.assertLessEqual(sleep.call_args.args[0], 0.1)

    def test_cancelled_sarvam_batch_poll_stops_before_another_status_request(self):
        cancelled = threading.Event()
        calls = []
        speech_file = Path(self.temp_dir.name) / "speech.wav"
        speech_file.write_bytes(b"wav fixture")

        def check_cancelled():
            if cancelled.is_set():
                raise video_jobs.JobCancelled()

        def provider_request(method, url, **_kwargs):
            calls.append((method, url))
            if url.endswith("/job/v1"):
                return httpx.Response(200, json={"job_id": "job-123"}, request=httpx.Request(method, url))
            if url.endswith("/upload-files"):
                return httpx.Response(
                    200,
                    json={"upload_urls": {"audio.wav": {"file_url": "https://storage.invalid/audio?sig=private"}}},
                    request=httpx.Request(method, url),
                )
            if url.endswith("/job-123/status"):
                return httpx.Response(200, json={"job_state": "Running"}, request=httpx.Request(method, url))
            return httpx.Response(200, json={}, request=httpx.Request(method, url))

        def cancel_during_poll_sleep(_seconds, callback):
            cancelled.set()
            callback()

        with (
            patch.object(pipeline, "_audio_duration", return_value=31),
            patch.object(pipeline.HTTP, "request", side_effect=provider_request),
            patch.object(pipeline, "_sleep_with_cancellation", side_effect=cancel_during_poll_sleep),
        ):
            with self.assertRaises(video_jobs.JobCancelled):
                pipeline._sarvam(
                    speech_file,
                    "hi",
                    check_cancelled,
                )

        status_calls = [call for call in calls if call[1].endswith("/job-123/status")]
        self.assertEqual(len(status_calls), 1)

    def test_cancel_between_translation_batches_prevents_second_provider_call(self):
        cancelled = threading.Event()
        response = httpx.Response(
            200,
            json={
                "choices": [{
                    "message": {
                        "content": '{"translations":[' + ",".join(['"translated"'] * 20) + ']}',
                    },
                }],
            },
            request=httpx.Request("POST", "https://provider.invalid/translate"),
        )
        original_translate_batch = pipeline._translate_batch
        # This fixture tests cancellation between batches, not generated meaning.
        meaning = patch.object(pipeline, "_meaning_failures", return_value=[])
        meaning.start()
        self.addCleanup(meaning.stop)
        batch_count = 0

        def cancel_after_first_batch(batch, context, target_lang, check_cancelled=None):
            nonlocal batch_count
            batch_count += 1
            result = original_translate_batch(
                batch,
                context,
                target_lang,
                check_cancelled=check_cancelled,
            )
            cancelled.set()
            return result

        def check_cancelled():
            if cancelled.is_set():
                raise video_jobs.JobCancelled()

        with (
            patch.object(pipeline.HTTP, "request", return_value=response) as request,
            patch.object(pipeline, "_translate_batch", side_effect=cancel_after_first_batch),
        ):
            with self.assertRaises(video_jobs.JobCancelled):
                pipeline.translate_texts(
                    [f"line {index}" for index in range(21)],
                    "sv-SE",
                    "en",
                    check_cancelled=check_cancelled,
                )

        self.assertEqual(batch_count, 1)
        request.assert_called_once()

    async def test_cancel_during_upload_validation_prevents_job(self):
        upload_id = (await self.client.post("/upload-intents")).json()["upload_id"]
        probing = threading.Event()
        release = threading.Event()

        def probe(_path):
            probing.set()
            release.wait(timeout=5)
            return 10

        with patch.object(video_jobs, "_probe_duration", side_effect=probe):
            request = asyncio.create_task(
                self.client.post(
                    "/jobs",
                    data={"target_lang": "sv-SE", "upload_id": upload_id, "confirmed_minutes":"5", "confirmed_multiplier":"1"},
                    files={"file": ("sample.wav", b"media bytes", "audio/wav")},
                )
            )
            self.assertTrue(await asyncio.to_thread(probing.wait, 5))
            self.assertEqual(
                (await self.client.delete(f"/upload-intents/{upload_id}")).status_code, 200
            )
            release.set()
            response = await asyncio.wait_for(request, 5)

        self.assertEqual(response.status_code, 409)
        self.assertFalse(video_jobs.JOBS)
        self.assertFalse(list(Path(self.temp_dir.name).iterdir()))

    async def test_owner_purge_blocks_until_a_legacy_upload_stops_and_removes_its_media(self):
        probing = threading.Event()
        release = threading.Event()

        def probe(_path):
            probing.set()
            release.wait(timeout=5)
            return 10

        with patch.object(video_jobs, "_probe_duration", side_effect=probe):
            upload = asyncio.create_task(
                self.client.post(
                    "/jobs",
                    data={"target_lang": "sv-SE", "confirmed_minutes":"5", "confirmed_multiplier":"1"},
                    files={"file": ("sample.wav", b"media bytes", "audio/wav")},
                )
            )
            self.assertTrue(await asyncio.to_thread(probing.wait, 5))
            active_id, active_upload = next(iter(video_jobs.ACTIVE_UPLOADS.items()))
            self.assertEqual(active_upload.owner_id, "test-clerk-user")
            self.assertTrue(active_upload.directory.exists())

            blocked = await self.client.post(
                "/internal/account-media-purge",
                json={"userId": "test-clerk-user"},
            )
            self.assertEqual(blocked.status_code, 409)
            self.assertTrue(active_upload.cancelled.is_set())
            self.assertTrue(active_upload.directory.exists())

            release.set()
            upload_response = await asyncio.wait_for(upload, 5)

        self.assertEqual(upload_response.status_code, 409)
        self.assertFalse(active_upload.directory.exists())
        self.assertTrue(active_upload.finished)
        self.assertNotIn(active_id, video_jobs.ACTIVE_UPLOADS)

        retried = await self.client.post(
            "/internal/account-media-purge",
            json={"userId": "test-clerk-user"},
        )
        self.assertEqual(retried.status_code, 200)
        self.assertNotIn(active_id, video_jobs.ACTIVE_UPLOADS)

    async def test_delete_keeps_working_files_until_worker_exits(self):
        job_dir = Path(self.temp_dir.name) / "job"
        job_dir.mkdir()
        job = video_jobs.Job("job", job_dir, job_dir / "input.wav", "sv-SE", "auto", None, 10, 1, owner_id="test-clerk-user")
        video_jobs.JOBS[job.id] = job
        started = threading.Event()
        release = threading.Event()

        def process(current):
            started.set()
            release.wait(timeout=5)
            # The directory must remain valid until the worker has stopped.
            (current.dir / "worker-output").write_text("still present")
            video_jobs._check_cancelled(current)

        with patch.object(video_jobs, "_process", side_effect=process):
            worker = asyncio.create_task(video_jobs._run_job(job))
            self.assertTrue(await asyncio.to_thread(started.wait, 5))
            result = await self.client.delete("/jobs/job")
            self.assertEqual(result.json(), {"deleted": True})
            self.assertTrue(job_dir.exists())
            release.set()
            await asyncio.wait_for(worker, 5)

        self.assertFalse(job_dir.exists())
        self.assertNotIn(job.id, video_jobs.JOBS)

    async def test_late_upload_cancel_removes_created_job(self):
        upload_id = (await self.client.post("/upload-intents")).json()["upload_id"]
        job_dir = Path(self.temp_dir.name) / "job"
        job_dir.mkdir()
        job = video_jobs.Job("job", job_dir, job_dir / "input.wav", "kn-IN", "auto", None, 10, 1, owner_id="test-clerk-user")
        video_jobs.JOBS[job.id] = job
        video_jobs.UPLOAD_INTENTS[upload_id].job_id = job.id

        response = await self.client.delete(f"/upload-intents/{upload_id}")
        self.assertEqual(response.json(), {"cancelled": True})
        self.assertNotIn(job.id, video_jobs.JOBS)
        self.assertTrue(job.cancelled.is_set())
        self.assertFalse(job_dir.exists())

    async def test_one_job_per_upload_id_and_legacy_upload_still_work(self):
        upload_id = (await self.client.post("/upload-intents")).json()["upload_id"]
        with (
            patch.object(video_jobs, "_probe_duration", return_value=2),
            patch.object(video_jobs, "_process"),
        ):
            def post(upload_id=None):
                data = {"target_lang": "sv-SE", "confirmed_minutes":"5", "confirmed_multiplier":"1"}
                if upload_id:
                    data["upload_id"] = upload_id
                return self.client.post(
                    "/jobs",
                    data=data,
                    files={"file": ("sample.wav", b"media bytes", "audio/wav")},
                )

            first = await post(upload_id)
            self.assertEqual(first.status_code, 200)
            duplicate = await post(upload_id)
            self.assertEqual(duplicate.status_code, 409)
            legacy = await post()
            self.assertEqual(legacy.status_code, 200)

        self.assertEqual(len(video_jobs.JOBS), 2)

    async def test_fifo_queue_positions_and_waiting_cancellation(self):
        first_started = threading.Event()
        release_first = threading.Event()
        third_started = threading.Event()
        release_third = threading.Event()
        third_finished = threading.Event()
        started_ids = []
        started_lock = threading.Lock()

        def process(job):
            with started_lock:
                started_ids.append(job.id)
                position = len(started_ids)
            if position == 1:
                first_started.set()
                release_first.wait(timeout=5)
            elif position == 2:
                third_started.set()
                release_third.wait(timeout=5)
                job.stage = "done"
                job.finished = video_jobs.time.time()
                third_finished.set()

        with (
            patch.object(video_jobs, "_probe_duration", return_value=2),
            patch.object(video_jobs, "_process", side_effect=process),
        ):
            responses = await asyncio.gather(*(
                self.client.post(
                    "/jobs",
                    data={"target_lang": "sv-SE", "confirmed_minutes":"5", "confirmed_multiplier":"1"},
                    files={"file": (f"user-{index}.wav", b"media bytes", "audio/wav")},
                )
                for index in range(3)
            ))
            self.assertTrue(all(response.status_code == 200 for response in responses))
            self.assertTrue(await asyncio.to_thread(first_started.wait, 5))

            # Dict insertion order is the synchronous registration order, even
            # when the uploads reached their acceptance point concurrently.
            registration_order = list(video_jobs.JOBS)
            self.assertEqual(started_ids, registration_order[:1])
            statuses = [
                (await self.client.get(f"/jobs/{job_id}")).json()
                for job_id in registration_order
            ]
            self.assertEqual([status["queue_position"] for status in statuses], [0, 1, 2])

            cancelled_id = registration_order[1]
            deleted = await self.client.delete(f"/jobs/{cancelled_id}")
            self.assertEqual(deleted.json(), {"deleted": True})
            updated = (await self.client.get(f"/jobs/{registration_order[2]}")).json()
            self.assertEqual(updated["stage"], "queued")
            self.assertEqual(updated["queue_position"], 1)

            # Removing a waiter must not start it, and the third job cannot
            # begin until the first worker has actually exited.
            self.assertEqual(started_ids, registration_order[:1])
            release_first.set()
            self.assertTrue(await asyncio.to_thread(third_started.wait, 5))
            self.assertEqual(started_ids, [registration_order[0], registration_order[2]])
            self.assertEqual(
                (await self.client.get(f"/jobs/{registration_order[2]}")).json()["queue_position"],
                0,
            )
            release_third.set()
            self.assertTrue(await asyncio.to_thread(third_finished.wait, 5))

        self.assertNotIn(cancelled_id, video_jobs.JOBS)
        self.assertIsNone(
            (await self.client.get(f"/jobs/{registration_order[2]}")).json()["queue_position"]
        )

    async def test_sweep_preserves_old_live_jobs_until_queued_work_runs(self):
        active_started = threading.Event()
        release_active = threading.Event()
        queued_started = threading.Event()
        release_queued = threading.Event()
        queued_finished = threading.Event()
        started_ids = []
        old_created = video_jobs.time.time() - video_jobs.STALE_JOB_SEC - 10

        def process(job):
            started_ids.append(job.id)
            if job.id == "old-active":
                active_started.set()
                release_active.wait(timeout=5)
            else:
                queued_started.set()
                release_queued.wait(timeout=5)
                queued_finished.set()
            job.stage = "done"
            job.finished = video_jobs.time.time()

        jobs = []
        for job_id in ("old-active", "old-queued"):
            job_dir = Path(self.temp_dir.name) / job_id
            job_dir.mkdir()
            job = video_jobs.Job(
                job_id, job_dir, job_dir / "input.wav", "sv-SE", "auto", None, 10, 1,
                owner_id="test-clerk-user",
            )
            job.created = old_created
            video_jobs.JOBS[job_id] = job
            jobs.append(job)
        video_jobs._pending_job_ids.extend(job.id for job in jobs)
        video_jobs._start_next_job()

        with patch.object(video_jobs, "_process", side_effect=process):
            self.assertTrue(await asyncio.to_thread(active_started.wait, 5))
            # Status invokes _sweep: despite exceeding STALE_JOB_SEC, both the
            # active worker and its waiting successor must remain registered.
            active_status = (await self.client.get("/jobs/old-active")).json()
            queued_status = (await self.client.get("/jobs/old-queued")).json()
            self.assertEqual(active_status["queue_position"], 0)
            self.assertEqual(queued_status["stage"], "queued")
            self.assertEqual(queued_status["queue_position"], 1)
            self.assertTrue(all(job.id in video_jobs.JOBS for job in jobs))

            release_active.set()
            self.assertTrue(await asyncio.to_thread(queued_started.wait, 5))
            self.assertEqual(started_ids, ["old-active", "old-queued"])
            release_queued.set()
            self.assertTrue(await asyncio.to_thread(queued_finished.wait, 5))

    async def test_cancel_during_settlement_compensates_before_return_and_never_acknowledges(self):
        job_dir = Path(self.temp_dir.name) / "cancel-settling"
        job_dir.mkdir()
        job = video_jobs.Job(
            "cancel-settling", job_dir, job_dir / "input.wav",
            "sv-SE", "auto", None, 10, 1, owner_id="test-clerk-user",
        )
        video_jobs.JOBS[job.id] = job
        settle_started = asyncio.Event()
        cancellation_compensated = asyncio.Event()
        calls = []

        async def billing(action, user_id, job_id, minutes=None):
            calls.append(action)
            if action == "settle":
                settle_started.set()
                await cancellation_compensated.wait()
                # Simulate the debit having applied although settlement is
                # concurrently being cancelled; the internal API only returns
                # cancelled after its deterministic refund is confirmed.
                return {"state": "settlement_applied"}
            if action == "release":
                cancellation_compensated.set()
                return {"state": "cancelled"}
            if action == "settle/ack":
                raise AssertionError("A cancelled settlement must never be acknowledged.")
            return {"state": "reserved"}

        with (
            patch.object(video_jobs, "_process"),
            patch.object(video_jobs, "_billing_request", side_effect=billing),
        ):
            worker = asyncio.create_task(video_jobs._run_job(job))
            await asyncio.wait_for(settle_started.wait(), 2)
            response = await self.client.delete(f"/jobs/{job.id}")
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json()["deleted"])
            await asyncio.wait_for(worker, 2)

        self.assertNotIn("settle/ack", calls)
        self.assertGreaterEqual(calls.count("release"), 1)
        self.assertNotIn(job.id, video_jobs.JOBS)
        self.assertFalse(job_dir.exists())

    async def test_applied_but_lost_settlement_response_retries_idempotently_without_release(self):
        job_dir = Path(self.temp_dir.name) / "lost-settlement-response"
        job_dir.mkdir()
        job = video_jobs.Job(
            "lost-settlement-response", job_dir, job_dir / "input.wav",
            "sv-SE", "auto", None, 10, 1, owner_id="test-clerk-user",
        )
        calls = []
        external_transactions = {}
        lost_response = True

        async def billing(action, user_id, job_id, minutes=None):
            nonlocal lost_response
            calls.append((action, job_id))
            if action == "settle":
                key = f"translation-minutes:{job_id}"
                external_transactions.setdefault(key, -minutes if minutes is not None else -1)
                if lost_response:
                    lost_response = False
                    raise httpx.ReadTimeout("response lost after provider applied debit")
                return {"state": "settlement_applied"}
            if action == "settle/ack":
                return {"state": "settled"}
            if action == "release":
                return {"state": "cancelled"}
            return {"state": "reserved"}

        with (
            patch.object(video_jobs, "_process"),
            patch.object(video_jobs, "_billing_request", side_effect=billing),
        ):
            await asyncio.wait_for(video_jobs._run_job(job), 3)

        self.assertEqual(job.stage, "done")
        self.assertEqual(external_transactions, {f"translation-minutes:{job.id}": -1})
        settles = [call for call in calls if call[0] == "settle"]
        self.assertEqual(settles, [("settle", job.id), ("settle", job.id)])
        self.assertIn(("settle/ack", job.id), calls)
        self.assertNotIn(("release", job.id), calls)

    @unittest.skipUnless(shutil.which("ffmpeg"), "FFmpeg is required")
    async def test_cancel_interrupts_running_ffmpeg(self):
        job_dir = Path(self.temp_dir.name) / "job"
        job_dir.mkdir()
        job = video_jobs.Job("job", job_dir, job_dir / "input.wav", "sv-SE", "auto", None, 5, 1, owner_id="test-clerk-user")
        worker = asyncio.create_task(
            asyncio.to_thread(
                video_jobs._ffmpeg,
                "-re", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono",
                "-t", "5", "-f", "null", "-",
                job=job,
            )
        )
        await asyncio.sleep(0.2)
        job.cancelled.set()
        with self.assertRaises(video_jobs.JobCancelled):
            await asyncio.wait_for(worker, 3)


if __name__ == "__main__":
    unittest.main()