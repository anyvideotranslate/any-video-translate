"""Preparation regressions with real audio extraction and no provider spending."""
import io
import asyncio
import threading
import tempfile
import time
import unittest
import wave
import subprocess
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from pipeline import Utterance
import translation_previews as previews
import video_jobs
import progressive_language
from translation_policy import quote


class PreviewTests(unittest.IsolatedAsyncioTestCase):
    async def test_owner_heartbeat_renews_last_seen_without_providers_or_charges(self):
        key = (await self.upload(stage_only="true")).json()["preview_id"]
        value = previews.PREVIEWS[key]
        value.created -= 7200
        value.last_seen -= 1000
        response = await self.client.post(f"/previews/{key}/heartbeat",
            headers={"x-translation-user-id":"preview-test-owner"})
        self.assertEqual(response.status_code,200,response.text)
        self.assertGreater(value.last_seen,time.time()-2)
        other = await self.client.post(f"/previews/{key}/heartbeat",
            headers={"x-translation-user-id":"someone-else"})
        self.assertEqual(other.status_code,404)
        self.assertEqual(self.calls,[])
    async def test_new_file_replaces_unused_preparation_not_a_claimed_job(self):
        first = (await self.upload(stage_only="true")).json()["preview_id"]
        previous = previews.PREVIEWS[first]
        second = (await self.upload(stage_only="true")).json()["preview_id"]
        self.assertNotIn(first, previews.PREVIEWS)
        self.assertFalse(previous.directory.exists())
        self.assertEqual(list(previews.PREVIEWS), [second])
        previews.PREVIEWS[second].claimed = True
        third = await self.upload(stage_only="true")
        self.assertEqual(third.status_code, 200, third.text)
        self.assertTrue(previews.PREVIEWS[second].directory.exists())

    async def test_expired_pending_file_stops_counting_and_is_removed(self):
        key = (await self.upload(stage_only="true")).json()["preview_id"]
        value = previews.PREVIEWS[key]
        value.last_seen -= 1801
        result = await self.client.get("/previews", headers={"x-translation-user-id":"preview-test-owner"})
        self.assertEqual(result.json(), {"preparations":[]})
        self.assertNotIn(key, previews.PREVIEWS)
        self.assertFalse(value.directory.exists())

    async def test_cancel_all_is_owner_scoped_and_preserves_claimed_files(self):
        key = (await self.upload(stage_only="true")).json()["preview_id"]
        response = await self.client.delete("/previews", headers={"x-translation-user-id":"other"})
        self.assertEqual(response.json(), {"cancelled":[]})
        response = await self.client.get("/previews", headers={"x-translation-user-id":"preview-test-owner"})
        self.assertEqual(response.json()["preparations"][0]["filename"], "clip.wav")
        response = await self.client.delete("/previews", headers={"x-translation-user-id":"preview-test-owner"})
        self.assertEqual(response.json(), {"cancelled":[key]})
        self.assertFalse(previews.PREVIEWS)

    async def test_safety_cap_rejects_before_recognition_with_exact_message(self):
        response = await self.upload(stage_only="true")
        key = response.json()["preview_id"]
        original = video_jobs._billing_request.side_effect
        async def denied(action, owner, job_id, **kwargs):
            if action == "trial-budget":
                request = httpx.Request("POST", "http://internal/trial-budget")
                response = httpx.Response(429, request=request, json={"error":
                    "Free translations are temporarily paused because today’s service limit has been reached. Buy minutes to keep going, or come back tomorrow."})
                raise httpx.HTTPStatusError("denied", request=request, response=response)
            return await original(action, owner, job_id, **kwargs)
        with patch.object(video_jobs, "_billing_request", side_effect=denied), \
             patch.object(previews, "transcribe_utterances") as stt:
            result = await self.client.post(f"/previews/{key}/prepare",
                headers={"x-translation-user-id":"preview-test-owner"},
                json={"target_lang":"ml","source_lang":"auto","add_subtitles":True})
        self.assertEqual(result.status_code,429,result.text)
        self.assertIn("Free translations are temporarily paused",result.json()["detail"])
        stt.assert_not_called()
    async def test_cleanup_cannot_delete_a_preview_claimed_by_a_job(self):
        response = await self.upload(stage_only="true")
        key = response.json()["preview_id"]
        value = previews.PREVIEWS[key]
        value.claimed = True
        deleted = await self.client.delete(
            f"/previews/{key}", headers={"x-translation-user-id": "preview-test-owner"},
        )
        self.assertEqual(deleted.status_code, 409)
        self.assertFalse(value.cancelled.is_set())
        self.assertTrue(next(value.directory.glob("input.*")).exists())

    async def test_concurrent_prepare_cannot_duplicate_provider_work(self):
        response = await self.upload(stage_only="true")
        key = response.json()["preview_id"]
        entered, finish = threading.Event(), threading.Event()
        def recognize(*args):
            entered.set()
            finish.wait(5)
            return {"language": "en", "confidence": .95, "sample_count": 1, "requires_source_confirmation": False}
        with patch.object(progressive_language, "detect", side_effect=recognize) as stt:
            first = asyncio.create_task(self.client.post(
                f"/previews/{key}/prepare",
                headers={"x-translation-user-id": "preview-test-owner"},
                json={"target_lang": "en"},
            ))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 4))
                second = await self.client.post(
                    f"/previews/{key}/prepare",
                    headers={"x-translation-user-id": "preview-test-owner"},
                    json={"target_lang": "en"},
                )
                self.assertEqual(second.status_code, 409, second.text)
            finally:
                finish.set()
            self.assertEqual((await first).status_code, 200)
            stt.assert_called_once()

    async def test_background_upload_does_not_transcribe_or_bill(self):
        with patch.object(previews, "transcribe_utterances") as stt:
            response = await self.upload(stage_only="true")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["stage"], "uploaded")
        self.assertEqual(self.calls, [])
        stt.assert_not_called()
        value = previews.PREVIEWS[response.json()["preview_id"]]
        self.assertFalse(value.active)
        self.assertEqual(value.utterances, [])
        self.assertTrue(next(value.directory.glob("input.*")).exists())

    async def test_translate_prepares_staged_file_only_once_without_charging(self):
        response = await self.upload(stage_only="true")
        key = response.json()["preview_id"]
        def recognize(*args):
            return {"language": "en", "confidence": .95, "sample_count": 1, "requires_source_confirmation": False}
        with patch.object(progressive_language, "detect", side_effect=recognize) as stt:
            for _ in range(2):
                result = await self.client.post(
                    f"/previews/{key}/prepare",
                    headers={"x-translation-user-id": "preview-test-owner"},
                    json={"target_lang": "ml", "source_lang": "auto", "add_subtitles": True},
                )
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(result.json()["preview_id"], key)
                self.assertEqual(result.json()["detected_language"], "en")
            stt.assert_called_once()
        self.assertTrue(all(action in {"quote", "african-access", "trial-budget", "preparation-admission"} for action in self.calls))
        self.assertEqual(self.calls.count("trial-budget"), 1, "reusing preparation must not reserve STT twice")

    async def test_staged_file_cannot_bypass_language_check_to_reserve_credits(self):
        response = await self.upload(stage_only="true")
        self.app.include_router(video_jobs.router)
        with patch.object(video_jobs, "_start_next_job") as start:
            result = await self.client.post(
                "/jobs", headers={"x-translation-user-id": "preview-test-owner"},
                data={"target_lang": "ml", "preview_id": response.json()["preview_id"]},
            )
        self.assertEqual(result.status_code, 409, result.text)
        self.assertEqual(self.calls, [])
        start.assert_not_called()

    async def test_staged_file_is_private_and_cancelled_before_provider_work(self):
        response = await self.upload(stage_only="true")
        key = response.json()["preview_id"]
        with patch.object(previews, "transcribe_utterances") as stt:
            denied = await self.client.post(
                f"/previews/{key}/prepare", headers={"x-translation-user-id": "another-owner"},
                json={"target_lang": "en"},
            )
            self.assertEqual(denied.status_code, 404)
            cancelled = await self.client.delete(
                f"/previews/{key}", headers={"x-translation-user-id": "preview-test-owner"},
            )
            self.assertEqual(cancelled.status_code, 200)
            retry = await self.client.post(
                f"/previews/{key}/prepare", headers={"x-translation-user-id": "preview-test-owner"},
                json={"target_lang": "en"},
            )
            self.assertEqual(retry.status_code, 404)
            stt.assert_not_called()

    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = patch.object(video_jobs, "JOBS_DIR", Path(self.tmp.name))
        self.root.start()
        self.app = FastAPI()
        self.app.include_router(previews.router)
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app), base_url="http://test")
        self.calls = []
        async def billing(action, owner, job_id, **kwargs):
            self.calls.append(action)
            if action == "african-access":
                return {"allowed": False}
            if action == "preparation-admission":
                self.assertIn(kwargs["preparationAction"], {"reserve", "cancel", "consume"})
                return {"admitted": True}
            if action == "trial-budget":
                self.assertEqual(kwargs["operation"], f"prep:{job_id}")
                self.assertGreaterEqual(kwargs["seconds"], 5)
                return {"admitted": True}
            self.assertEqual(action, "quote")
            return {**quote(kwargs["durationSec"], kwargs["sourceLang"],
                            kwargs["targetLang"], kwargs["addSubtitles"]),
                    "available": 50, "unlimited": False, "can_translate": True}
        self.billing = patch.object(video_jobs, "_billing_request", side_effect=billing)
        self.billing.start()
        self.audio = io.BytesIO()
        with wave.open(self.audio, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(16000)
            wav.writeframes(b"\0\0" * 16000)
        # Subtitle tests require actual moving video, not an audio-only WAV.
        # Keep the misleading filename to exercise content-based classification.
        media = Path(self.tmp.name) / "fixture.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=32x32:d=1",
                        "-f", "lavfi", "-i", "sine=duration=1", "-c:v", "libx264",
                        "-c:a", "aac", "-shortest", str(media)], check=True)
        self.audio = io.BytesIO(media.read_bytes())

    async def asyncTearDown(self):
        await self.client.aclose()
        previews.PREVIEWS.clear()
        self.billing.stop()
        self.root.stop()
        self.tmp.cleanup()

    async def upload(self, **data):
        return await self.client.post(
            "/previews", headers={"x-translation-user-id": "preview-test-owner"},
            data={"target_lang": "ml", "source_lang": "auto", "add_subtitles": "true", **data},
            files={"file": ("clip.wav", self.audio.getvalue(), "audio/wav")})

    async def test_detection_returns_quote_and_retains_input_without_full_transcription(self):
        def recognize(path, duration, folder, check):
            self.assertTrue(path.exists())
            self.assertGreater(duration, 0)
            check()
            return {"language": "en", "confidence": .95, "sample_count": 1, "requires_source_confirmation": False}
        with patch.object(progressive_language, "detect", side_effect=recognize) as stt, \
                patch.object(previews, "transcribe_utterances", side_effect=AssertionError("No preparation STT")):
            response = await self.upload()
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["detected_language"], "en")
        self.assertEqual(result["voice_provider"], "gemini")
        self.assertEqual(result["minutes"], 7)
        self.assertTrue(result["add_subtitles"])
        saved = previews.PREVIEWS[result["preview_id"]]
        self.assertTrue((saved.directory / "input.wav").exists())
        self.assertEqual(saved.utterances, [])
        self.assertTrue(result["preparation_complete"])
        self.assertNotIn("confidence", response.text)
        self.assertNotIn("sample_count", response.text)
        self.assertFalse(saved.active)
        stt.assert_called_once()
        self.assertEqual(self.calls, ["quote", "preparation-admission", "trial-budget", "quote"])

    async def test_empty_balance_preserves_quote_and_upload_then_prepares_after_topup(self):
        original = video_jobs._billing_request.side_effect
        funded = False
        async def balance(action, *args, **kwargs):
            result = await original(action, *args, **kwargs)
            if action == "quote":
                return {**result, "available": 50 if funded else 0, "can_translate": funded}
            return result
        def recognize(*args):
            return {"language": "en", "confidence": .95, "sample_count": 1, "requires_source_confirmation": False}
        headers = {"x-translation-user-id": "preview-test-owner"}
        options = {"target_lang": "ml", "source_lang": "auto"}
        with patch.object(video_jobs, "_billing_request", side_effect=balance), \
                patch.object(progressive_language, "detect", side_effect=recognize) as stt:
            staged = await self.upload(stage_only="true")
            key = staged.json()["preview_id"]
            blocked = await self.client.post(f"/previews/{key}/prepare", headers=headers, json=options)
            self.assertEqual(blocked.status_code, 200, blocked.text)
            self.assertFalse(blocked.json()["can_translate"])
            self.assertFalse(blocked.json()["preparation_complete"])
            self.assertEqual(blocked.json()["available"], 0)
            self.assertGreater(blocked.json()["minutes"], 0)
            self.assertEqual(previews.PREVIEWS[key].phase, "uploaded")
            self.assertTrue((previews.PREVIEWS[key].directory / "input.wav").exists())
            stt.assert_not_called()
            self.assertNotIn("trial-budget", self.calls)
            funded = True
            ready = await self.client.post(f"/previews/{key}/prepare", headers=headers, json=options)
            self.assertEqual(ready.status_code, 200, ready.text)
            self.assertTrue(ready.json()["can_translate"])
            self.assertTrue(ready.json()["preparation_complete"])
            self.assertEqual(previews.PREVIEWS[key].phase, "ready")
            stt.assert_called_once()

    async def test_extraction_receives_cancellation_owner(self):
        def cancel_before_extract(path, duration, directory, check):
            next(iter(previews.PREVIEWS.values())).cancelled.set()
            check()
        with patch.object(progressive_language, "detect", side_effect=cancel_before_extract), \
             patch.object(previews, "transcribe_utterances") as stt:
            response = await self.upload()
        self.assertEqual(response.status_code, 503)
        stt.assert_not_called()
        self.assertFalse(previews.PREVIEWS)

    async def test_failure_logging_omits_exception_text(self):
        with patch.object(progressive_language, "detect",
                          side_effect=RuntimeError("private-provider-details")), \
             self.assertLogs("translation_previews", level="ERROR") as logs:
            response = await self.upload()
        self.assertEqual(response.status_code, 503)
        self.assertIn("exception=RuntimeError", logs.output[0])
        self.assertNotIn("private-provider-details", logs.output[0])
        self.assertNotIn("private-provider-details", response.text)
        self.assertFalse(previews.PREVIEWS)

    async def test_uncertain_detection_is_private_and_requires_manual_source_before_job(self):
        with patch.object(progressive_language, "detect", return_value={
            "language": None, "confidence": .72, "sample_count": 3,
            "requires_source_confirmation": True}):
            response = await self.upload()
        data = response.json()
        self.assertTrue(data["requires_source_confirmation"])
        self.assertFalse(data["can_translate"])
        self.assertTrue(data["preparation_complete"])
        self.assertIsNone(data["detected_language"])
        self.assertNotIn("confidence", response.text)
        self.assertNotIn("sample_count", response.text)
        self.app.include_router(video_jobs.router)
        blocked = await self.client.post("/jobs",
            headers={"x-translation-user-id": "preview-test-owner"},
            data={"target_lang": "ml", "source_lang": "auto", "preview_id": data["preview_id"]})
        self.assertEqual(blocked.status_code, 409, blocked.text)
        manual = await self.client.post(f"/previews/{data['preview_id']}/quote",
            headers={"x-translation-user-id": "preview-test-owner"},
            json={"target_lang": "ml", "source_lang": "en", "add_subtitles": True})
        self.assertEqual(manual.status_code, 200, manual.text)
        self.assertFalse(manual.json()["requires_source_confirmation"])
        self.assertTrue(manual.json()["can_translate"])

    async def test_african_detection_changes_quote_before_readiness(self):
        with patch.object(progressive_language, "detect", return_value={
            "language": "yo", "confidence": .94, "sample_count": 1,
            "requires_source_confirmation": False}):
            response = await self.upload(add_subtitles="false")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["source_lang"], "yo")
        self.assertEqual(response.json()["multiplier"], 2)
