import asyncio
import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
import httpx
from fastapi import FastAPI
import video_jobs as jobs
from audio_output import output_name


class FailureRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_retention_is_24_hours_and_expiry_is_distinct_from_missing_or_wrong_owner(self):
        self.parent.stage = "done"
        self.parent.billing_checked = True
        self.parent.finished = time.time() - 24 * 3600 + 60
        (self.parent.dir / output_name(self.parent)).write_bytes(b"complete fixture media")
        response = await self.client.get(f"/jobs/{self.parent.id}/result")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, b"complete fixture media")
        self.parent.finished = time.time() - 24 * 3600 - 1
        # Keep this expired object inspectable; normal cleanup can already have
        # removed it, in which case a generic missing-file 404 is correct.
        with patch.object(jobs, "_sweep"):
            response = await self.client.get(f"/jobs/{self.parent.id}/result")
        self.assertEqual(response.status_code, 410)
        self.assertEqual(response.json()["detail"]["code"], "translation_expired")
        response = await self.client.get(f"/jobs/{self.parent.id}/result",
            headers={"x-translation-user-id": "different-owner"})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["detail"]["code"], "translation_not_found")
    async def asyncSetUp(self):
        self.format_probe = patch("audio_output.configure")
        self.format_probe.start()
        self.addCleanup(self.format_probe.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        directory = self.root / ("a" * 32)
        directory.mkdir()
        self.parent = jobs.Job("a" * 32, directory, directory / "input.m4a", "yo", "en",
            None, 5.183917, 24, owner_id="fixture-owner", confirmed_multiplier=4,
            filename="English.m4a", audio_mode="mute", stage="failed", billing_released=True,
            error="Spitch returned HTTP 402: insufficient_credit")
        self.parent.input_path.write_bytes(b"fixture-original-no-real-media")
        self.saved = dict(jobs.JOBS)
        jobs.JOBS.clear()
        jobs.JOBS[self.parent.id] = self.parent
        app = FastAPI()
        app.include_router(jobs.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture",
            headers={"x-translation-user-id": self.parent.owner_id})

    async def asyncTearDown(self):
        await self.client.aclose()
        jobs.JOBS.clear()
        jobs.JOBS.update(self.saved)
        pending = [i for i in jobs._pending_job_ids if i in self.saved]
        jobs._pending_job_ids.clear()
        jobs._pending_job_ids.extend(pending)
        self.temp.cleanup()

    async def test_retry_reuses_original_settings_and_is_idempotent(self):
        with patch.object(jobs, "JOBS_DIR", self.root), patch.object(jobs, "_storage", None), \
                patch.object(jobs, "_persist_job"), patch.object(jobs, "_save_history", new_callable=AsyncMock), \
                patch.object(jobs, "_check_queue_capacity"), patch.object(jobs, "_start_next_job"), \
                patch.object(jobs, "_billing_request", new_callable=AsyncMock) as billing:
            billing.return_value = {"priority": "free", "africanAccess": True}
            first, second = await asyncio.gather(*[
                self.client.post(f"/jobs/{self.parent.id}/retry") for _ in range(2)])
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(first.json()["job_id"], second.json()["job_id"])
        self.assertEqual(billing.await_count, 1)
        child = jobs.JOBS[first.json()["job_id"]]
        self.assertEqual(child.input_path.read_bytes(), self.parent.input_path.read_bytes())
        self.assertEqual((child.target_lang, child.source_lang, child.audio_mode, child.add_subtitles),
                         ("yo", "en", "mute", False))
        self.assertEqual(child.minutes, 24)

    async def test_retry_denies_other_users(self):
        response = await self.client.post(f"/jobs/{self.parent.id}/retry",
            headers={"x-translation-user-id": "someone-else"})
        self.assertEqual(response.status_code, 404)

    async def test_public_failure_is_safe_private_admin_has_detail(self):
        public = self.parent.public()
        self.assertEqual(public["error"], "Something went wrong on our side. You weren’t charged.")
        self.assertEqual(public["support_reference"], "AVT-AAAAAAAA")
        self.assertIn("Spitch", self.parent.public(private=True)["error"])
        self.parent.billing_released = False
        self.assertNotIn("weren’t charged", self.parent.public()["error"])

    async def test_fail_keeps_original_for_retry(self):
        extra = self.parent.dir / "broken.wav"
        extra.write_bytes(b"partial")
        with patch.object(jobs, "_persist_job"):
            jobs._fail(self.parent, "fixture failure")
        self.assertTrue(self.parent.input_path.exists())
        self.assertFalse(extra.exists())

    async def test_twenty_four_hour_retention_is_not_preempted_by_created_time(self):
        now = jobs.time.time()
        self.parent.created = now - 28 * 3600
        self.parent.finished = now - 2 * 3600
        self.assertEqual(jobs.RESULT_TTL_SEC, 86400)
        self.assertEqual(self.parent.public()["expires_at"], self.parent.finished + 86400)
        with patch.object(jobs, "_remove_job") as remove:
            jobs._sweep()
            remove.assert_not_called()
            self.parent.finished = now - 86401
            jobs._sweep()
            remove.assert_called_once_with(self.parent.id)

    async def test_deleted_failed_media_keeps_failure_history_without_transcript(self):
        self.parent.transcript = [{"text": "private fixture speech"}]
        with patch.object(jobs, "_billing_request", new_callable=AsyncMock) as billing:
            await jobs._save_history(self.parent, removed=True)
        metadata = billing.call_args.kwargs["metadata"]
        self.assertEqual(metadata["stage"], "failed")
        self.assertEqual(metadata["transcript"], [])
        self.assertFalse(metadata["media_available"])

    async def test_release_uses_ledger_refund_evidence_not_status_alone(self):
        self.parent.billing_released = False
        with patch.object(jobs, "_billing_request", new_callable=AsyncMock) as billing:
            billing.return_value = {"state": "cancelled", "billing_released": False,
                                   "billing_refunded": True, "charged_seconds": 9}
            self.assertEqual(await jobs._release_credit_hold(self.parent), "cancelled")
        self.assertTrue(self.parent.billing_checked)
        self.assertTrue(self.parent.billing_refunded)
        self.assertFalse(self.parent.billing_released)
        self.assertEqual(self.parent.consumed_minutes, 9)

    async def test_explicit_delete_still_removes_a_failed_job(self):
        with patch.object(jobs, "_storage", None), patch.object(jobs, "_schedule_history") as history:
            response = await self.client.delete(f"/jobs/{self.parent.id}")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["deleted"])
        self.assertNotIn(self.parent.id, jobs.JOBS)
        removed = history.call_args.args[0]
        self.assertEqual(removed.stage, "removed")
        self.assertIsNone(removed.error)

    async def test_failure_confirms_release_before_no_charge_claim(self):
        self.parent.stage = "queued"
        self.parent.billing_released = False
        started, finish = asyncio.Event(), asyncio.Event()
        async def release(_job):
            started.set()
            await finish.wait()
            return "released"
        with patch.object(jobs, "_storage", None), patch.object(jobs, "_persist_job"), \
                patch.object(jobs, "_process", side_effect=jobs.PipelineError("Spitch returned HTTP 402")), \
                patch.object(jobs, "_save_history", new_callable=AsyncMock), \
                patch.object(jobs, "_start_next_job"), \
                patch.object(jobs, "_expire_finished_job", new_callable=AsyncMock), \
                patch.object(jobs, "_release_credit_hold", side_effect=release):
            task = asyncio.create_task(jobs._run_job(self.parent))
            await asyncio.wait_for(started.wait(), 5)
            self.assertFalse(self.parent.public()["billing_checked"])
            self.assertNotIn("weren’t charged", self.parent.public()["error"])
            finish.set()
            await asyncio.wait_for(task, 5)
        state = self.parent.public()
        self.assertTrue(state["billing_checked"])
        self.assertTrue(state["billing_released"])
        self.assertEqual(state["consumed_minutes"], 0)
        self.assertEqual(state["released_minutes"], 24)
