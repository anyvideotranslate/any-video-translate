"""Restart/cold-cache regression checks without using paid speech providers."""
import asyncio
import hashlib
import hmac
import json
import os
import shutil
import tempfile
import threading
import time
import unittest
from collections import deque
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import video_jobs as jobs
from job_storage import JobStorage
from main import app, _billing_generation_registered


class MemoryObjects:
    """Imitates remote objects, independently of the worker's local cache."""
    def __init__(self):
        self.objects = {}
        self.fail_output_upload = False
        self.fail_delete = False

    def list(self, prefix):
        return [SimpleNamespace(name=key) for key in sorted(self.objects) if key.startswith(prefix)]

    def upload_from_text(self, key, text):
        self.objects[key] = text.encode()

    def download_as_text(self, key):
        return self.objects[key].decode()

    def upload_from_filename(self, key, filename):
        if self.fail_output_upload and key.endswith("/output.mp4"):
            raise OSError("Storage is unavailable")
        self.objects[key] = Path(filename).read_bytes()

    def download_to_filename(self, key, filename):
        Path(filename).write_bytes(self.objects[key])

    def exists(self, key):
        return key in self.objects

    def delete(self, key, ignore_not_found=False):
        if self.fail_delete:
            raise OSError("Storage is unavailable")
        self.objects.pop(key, None)


class DurableJobTests(unittest.IsolatedAsyncioTestCase):
    def assertOnlyAnonymousHistory(self):
        # Keep the requested existence evidence, never identity, media or filenames.
        for key, payload in self.objects.objects.items():
            self.assertTrue(key.startswith("avt-object-history/restart-test/job/"), key)
            value = json.loads(payload)
            self.assertEqual(set(value), {"id", "kind"})
            self.assertEqual(value["kind"], "job")
            self.assertRegex(value["id"], r"^[a-f0-9]{32}$")
    async def asyncSetUp(self):
        self.format_probe = patch("audio_output.configure")
        self.format_probe.start()
        self.addCleanup(self.format_probe.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.objects = MemoryObjects()
        self.store = JobStorage(client=self.objects, namespace="restart-test")
        self.patches = [
            patch("main._resources_ready", True),
            patch.object(jobs, "JOBS_DIR", Path(self.temp.name)),
            patch.object(jobs, "JOBS", {}),
            patch.object(jobs, "ACTIVE_UPLOADS", {}),
            patch.object(jobs, "_pending_job_ids", deque()),
            patch.object(jobs, "_storage", self.store),
            patch.object(jobs, "_storage_ready", True),
            patch("audio_output.media_tracks", return_value={"has_video": True, "has_audio": True}),
            patch.object(jobs, "_active_job_id", None),
            patch.object(jobs, "_active_paid_job_ids", set()),
            patch.object(jobs, "_billing_request", AsyncMock(return_value={"state": "settled"})),
        ]
        for p in self.patches:
            p.start()
        self.had_generation = _billing_generation_registered.is_set()
        _billing_generation_registered.set()
        secret = os.getenv("SESSION_SECRET", "durability-test-only")
        self.secret = patch.dict(os.environ, {"SESSION_SECRET": secret})
        self.secret.start()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
            headers={"x-translation-user-id": "owner", "x-translation-proxy-auth":
                     hmac.new(secret.encode(), b"any-video-translate-internal-gateway-v1", hashlib.sha256).hexdigest()})

    async def asyncTearDown(self):
        await self.client.aclose()
        self.secret.stop()
        for task in asyncio.all_tasks():
            if task is not asyncio.current_task() and task.get_coro().__name__ == "_expire_finished_job":
                task.cancel()
        if not self.had_generation:
            _billing_generation_registered.clear()
        for p in reversed(self.patches):
            p.stop()
        self.temp.cleanup()

    def make_job(self, stage="done", suffix="a", **fields):
        job_id = suffix * 32
        directory = jobs.JOBS_DIR / job_id
        directory.mkdir()
        original = directory / "input.mp4"
        original.write_bytes(b"original video")
        output = directory / "output.mp4"
        output.write_bytes(b"0123456789translated video")
        job = jobs.Job(job_id, directory, original, "hi-IN", "auto", None, 20, 1,
                       owner_id="owner", stage=stage, finished=time.time() if stage in {"done", "settling", "failed"} else None,
                       transcript=[{"text": "hello"}], filename="my-video.mp4", **fields)
        self.store.save(job)
        self.store.upload(job, original)
        self.store.upload(job, output)
        return job

    def lose_process_and_disk(self):
        jobs.JOBS.clear()
        shutil.rmtree(jobs.JOBS_DIR)
        jobs.JOBS_DIR.mkdir()

    async def test_completed_result_and_original_survive_cold_restart_with_ranges_and_ownership(self):
        job = self.make_job(correction_used=True, detected_language="ta-IN", audio_mode="mute", priority="paid")
        old_expiry = job.public()["expires_at"]
        self.lose_process_and_disk()
        await jobs.restore_jobs()
        restored = jobs.JOBS[job.id]
        self.assertEqual(restored.public()["expires_at"], old_expiry)
        self.assertTrue(restored.correction_used)
        self.assertEqual(restored.audio_mode, "mute")
        self.assertEqual(restored.priority, "paid")
        self.assertFalse((restored.dir / "output.mp4").exists())
        result = await self.client.get(f"/jobs/{job.id}/result", headers={"Range": "bytes=0-9"})
        self.assertEqual(result.status_code, 206, result.text)
        self.assertEqual(result.content, b"0123456789")
        self.assertEqual(result.headers["content-range"], "bytes 0-9/26")
        original = await self.client.get(f"/jobs/{job.id}/original")
        self.assertEqual(original.content, b"original video")
        self.assertEqual((await self.client.get(f"/jobs/{job.id}",
            headers={"x-translation-user-id": "other"})).status_code, 404)
        self.assertEqual((await self.client.get(f"/jobs/{job.id}/result",
            headers={"x-translation-user-id": "other"})).status_code, 404)

    async def test_interrupted_queued_and_provider_jobs_fail_without_replaying_providers(self):
        for index, stage in enumerate(["queued", "transcribing", "synthesizing", "settling"]):
            self.make_job(stage=stage, suffix="abcd"[index])
        self.lose_process_and_disk()
        jobs._billing_request.return_value = {"state": "cancelled"}
        with patch.object(jobs, "_process") as process, patch.object(jobs, "_start_next_job") as start:
            await jobs.restore_jobs()
            process.assert_not_called()
            start.assert_not_called()
        self.assertEqual(len(jobs.JOBS), 4)
        for job in jobs.JOBS.values():
            self.assertEqual(job.stage, "failed")
            self.assertIn("server restart", job.error)
            self.assertIsNotNone(job.finished)
        self.assertTrue(all(s["stage"] == "failed" for s in self.store.snapshots()))

    async def test_restart_after_billing_ack_restores_settling_output_as_done(self):
        job = self.make_job(stage="settling")
        self.lose_process_and_disk()
        await jobs.restore_jobs()
        self.assertEqual(jobs.JOBS[job.id].stage, "done")
        self.assertEqual((await self.client.get(f"/jobs/{job.id}/result")).status_code, 200)

    async def test_expired_completed_jobs_are_deleted_without_extending_retention(self):
        job = self.make_job()
        job.finished = time.time() - jobs.RESULT_TTL_SEC - 1
        self.store.save(job)
        self.lose_process_and_disk()
        await jobs.restore_jobs()
        self.assertEqual(jobs.JOBS, {})
        self.assertOnlyAnonymousHistory()
        self.assertEqual((await self.client.get(f"/jobs/{job.id}/result")).status_code, 404)

    async def test_deleted_accounts_and_tombstones_do_not_resurrect_media(self):
        first = self.make_job()
        tombstone = self.make_job(suffix="b")
        self.store.save(tombstone, removed=True)
        self.assertEqual(json.loads(self.objects.download_as_text(self.store.key(tombstone.id, "state.json")))["transcript"], [])
        jobs._billing_request.return_value = {"state": "settled", "account_deleted": True}
        self.lose_process_and_disk()
        await jobs.restore_jobs()
        self.assertFalse(jobs.JOBS)
        self.assertOnlyAnonymousHistory()

    async def test_delete_failure_leaves_tombstone_for_next_startup_cleanup(self):
        job = self.make_job()
        jobs.JOBS[job.id] = job
        self.objects.fail_delete = True
        with self.assertRaises(OSError):
            jobs._remove_job(job.id)
        self.assertEqual(next(self.store.snapshots())["stage"], "removed")
        self.objects.fail_delete = False
        self.lose_process_and_disk()
        await jobs.restore_jobs()
        self.assertOnlyAnonymousHistory()

    async def test_late_stage_snapshot_cannot_recreate_cancelled_job(self):
        job = self.make_job()
        jobs.JOBS[job.id] = job
        jobs._remove_job(job.id)
        self.store.save(job)
        self.assertOnlyAnonymousHistory()

    async def test_output_storage_failure_releases_hold_and_never_settles(self):
        job = self.make_job(stage="queued")
        jobs.JOBS[job.id] = job
        self.objects.fail_output_upload = True
        jobs._billing_request.return_value = {"state": "cancelled"}
        with patch.object(jobs, "_process"):
            await jobs._run_job(job)
        actions = [call.args[0] for call in jobs._billing_request.call_args_list]
        self.assertNotIn("settle", actions)
        self.assertIn("release", actions)
        self.assertEqual(job.stage, "failed")
        self.assertEqual(next(self.store.snapshots())["stage"], "failed")

    async def test_missing_paid_output_blocks_recovery_instead_of_claiming_success(self):
        job = self.make_job()
        self.objects.delete(self.store.key(job.id, "output.mp4"))
        self.lose_process_and_disk()
        with self.assertRaisesRegex(RuntimeError, "durable output is missing"):
            await jobs.restore_jobs()

    async def test_namespace_isolates_development_production_and_prepublication(self):
        self.make_job()
        self.assertEqual(list(JobStorage(client=self.objects, namespace="production").snapshots()), [])
        with patch.dict(os.environ, {"NODE_ENV": "production", "PREPUBLISH_DB_SCHEMA": "isolated_check"}):
            self.assertEqual(JobStorage(client=self.objects).prefix, "avt-jobs/isolated_check/")

    async def test_durable_upload_yields_do_not_overfill_the_queue(self):
        async def billing(action, *args, **kwargs):
            return {"priority": "free"} if action == "reserve" else {"state": "cancelled"}
        with patch.object(jobs, "_probe_duration", return_value=12), \
             patch.object(jobs, "_billing_request", side_effect=billing), \
             patch.object(jobs, "_start_next_job"):
            responses = await asyncio.gather(*[
                self.client.post("/jobs", data={"target_lang": "en", "confirmed_minutes":"12", "confirmed_multiplier":"1"},
                                 files={"file": ("clip.mp4", b"video", "video/mp4")})
                for _ in range(jobs.MAX_FREE_QUEUED_JOBS + 4)
            ])
        self.assertEqual(sum(r.status_code == 200 for r in responses), jobs.MAX_FREE_QUEUED_JOBS)
        self.assertTrue(all(r.status_code in {200, 429} for r in responses))
        self.assertEqual(len(jobs.JOBS), jobs.MAX_FREE_QUEUED_JOBS)
        self.assertEqual(len(list(self.store.snapshots())), jobs.MAX_FREE_QUEUED_JOBS)
        for job in list(jobs.JOBS.values()):
            jobs._remove_job(job.id)

    async def test_trial_upload_does_not_lock_other_jobs_storage(self):
        trial = self.make_job(stage="queued")
        paid = self.make_job(suffix="b", priority="paid")
        entered, release = threading.Event(), threading.Event()
        original = self.objects.upload_from_filename
        def slow_upload(key, filename):
            if trial.id in key:
                entered.set()
                release.wait(5)
            original(key, filename)
        with patch.object(self.objects, "upload_from_filename", side_effect=slow_upload):
            task = asyncio.create_task(asyncio.to_thread(self.store.upload, trial, trial.input_path))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                await asyncio.wait_for(asyncio.to_thread(self.store.save, paid), timeout=1)
            finally:
                release.set()
                await task

    async def rejected_correction(self, storage_delete_fails=False):
        parent = self.make_job(detected_language="ta")
        jobs.JOBS[parent.id] = parent
        original_upload = self.store.upload
        def fill_during_child_upload(child, path):
            original_upload(child, path)
            for index in range(jobs.MAX_FREE_QUEUED_JOBS):
                filler_id = f"{index + 1:032x}"
                directory = jobs.JOBS_DIR / filler_id
                jobs.JOBS[filler_id] = jobs.Job(
                    filler_id, directory, directory / "input.mp4",
                    "en", "auto", None, 12, 1, owner_id="other",
                )
            self.objects.fail_delete = storage_delete_fails
        async def billing(action, *args, **kwargs):
            if action == "reserve-correction":
                return {"priority": "free"}
            if action == "release-correction":
                return {"state": "cancelled", "reset": True}
            return {"saved": True}
        with patch.object(self.store, "upload", side_effect=fill_during_child_upload), \
             patch.object(jobs, "_billing_request", side_effect=billing), \
             patch.object(jobs, "_start_next_job") as start:
            response = await self.client.post(f"/jobs/{parent.id}/correct",
                json={"source_lang": "hi-IN"}, headers={"x-translation-signed-in": "1"})
            start.assert_not_called()
        return parent, response

    async def test_queue_filling_during_correction_upload_cleans_remote_original_before_account_purge(self):
        parent, response = await self.rejected_correction()
        self.assertEqual(response.status_code, 429, response.text)
        self.assertEqual([state["id"] for state in self.store.snapshots()], [parent.id])
        self.assertFalse(parent.correction_used)
        self.assertFalse(jobs.ACTIVE_UPLOADS)
        jobs.purge_terminal_owner_media(parent.owner_id)
        self.assertOnlyAnonymousHistory()

    async def test_failed_correction_cleanup_blocks_account_purge_and_orphans_are_removed_on_retry(self):
        parent, response = await self.rejected_correction(storage_delete_fails=True)
        self.assertEqual(response.status_code, 503, response.text)
        snapshots = list(self.store.snapshots())
        self.assertEqual(len(snapshots), 2)
        child = next(state for state in snapshots if state["id"] != parent.id)
        self.assertEqual(child["stage"], "removed")
        self.assertEqual(child["transcript"], [])
        self.assertNotIn(child["id"], jobs.JOBS)
        with self.assertRaises(OSError):
            jobs.purge_terminal_owner_media(parent.owner_id)
        self.assertTrue(self.objects.objects)
        self.objects.fail_delete = False
        jobs.purge_terminal_owner_media(parent.owner_id)
        self.assertOnlyAnonymousHistory()
        self.assertFalse(jobs.ACTIVE_UPLOADS)

    async def test_account_purge_finds_unregistered_durable_original_without_restart(self):
        orphan = self.make_job(stage="queued")
        self.assertNotIn(orphan.id, jobs.JOBS)
        jobs.purge_terminal_owner_media(orphan.owner_id)
        self.assertOnlyAnonymousHistory()
        self.assertFalse(orphan.dir.exists())

    async def test_account_purge_waits_for_staged_correction_before_confirming_cleanup(self):
        parent = self.make_job(detected_language="ta")
        jobs.JOBS[parent.id] = parent
        entered, release = threading.Event(), threading.Event()
        original = self.store.upload
        def waiting_upload(job, path):
            entered.set()
            release.wait(5)
            original(job, path)
        async def billing(action, *args, **kwargs):
            if action == "reserve-correction":
                return {"priority": "free"}
            return {"state": "cancelled", "reset": True}
        with patch.object(self.store, "upload", side_effect=waiting_upload), \
             patch.object(jobs, "_billing_request", side_effect=billing), \
             patch.object(jobs, "_start_next_job"):
            task = asyncio.create_task(self.client.post(f"/jobs/{parent.id}/correct",
                json={"source_lang": "hi-IN"}, headers={"x-translation-signed-in": "1"}))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                with self.assertRaises(jobs.OwnerMediaCleanupBlockedError):
                    jobs.purge_terminal_owner_media(parent.owner_id)
            finally:
                release.set()
            response = await task
            self.assertEqual(response.status_code, 409, response.text)
        jobs.purge_terminal_owner_media(parent.owner_id)
        self.assertOnlyAnonymousHistory()


if __name__ == "__main__":
    unittest.main()
