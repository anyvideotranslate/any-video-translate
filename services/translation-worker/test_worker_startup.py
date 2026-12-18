import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import main
import voice_gender


class WorkerStartupTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.previous_ready = main._resources_ready
        self.previous_billing = main._billing_generation_registered
        self.previous_task = main._generation_registration_task
        main._resources_ready = False
        main._billing_generation_registered = asyncio.Event()

    async def asyncTearDown(self):
        task = main._generation_registration_task
        if task and task is not self.previous_task:
            await task
        main._resources_ready = self.previous_ready
        main._billing_generation_registered = self.previous_billing
        main._generation_registration_task = self.previous_task

    async def test_failed_model_is_loud_and_retried_without_becoming_ready(self):
        pauses = []

        async def sleep(seconds):
            self.assertFalse(main._resources_ready)
            self.assertFalse(main._billing_generation_registered.is_set())
            pauses.append(seconds)

        with patch.object(voice_gender, "initialize", side_effect=[RuntimeError("fixture model integrity failure"), None]) as initialize, \
             patch.object(voice_gender, "is_initialized", return_value=True), \
             patch("progressive_language.warm"), \
             patch("translation_previews.initialize_preparations"), \
             patch("translation_previews.PREVIEWS", {}), \
             patch.object(main, "initialize_storage") as storage, \
             patch.object(main, "storage_ready", return_value=True), \
             patch.object(main.shutil, "rmtree"), \
             patch.object(main, "_register_worker_generation", new=AsyncMock()), \
             patch.object(main.asyncio, "sleep", side_effect=sleep), \
             self.assertLogs(main.log, level="INFO") as logs:
            await main._initialize_worker_resources()
        self.assertEqual(initialize.call_count, 2)
        storage.assert_called_once()
        self.assertEqual(pauses, [2])
        self.assertTrue(main._resources_ready)
        self.assertIn("fixture model integrity failure", "\n".join(logs.output))
        self.assertIn("Traceback", "\n".join(logs.output))
        self.assertNotIn("previous pitch method", "\n".join(logs.output))
        self.assertFalse(main._billing_generation_registered.is_set())

    async def test_storage_failure_keeps_resources_closed_until_retry_succeeds(self):
        async def sleep(_seconds):
            self.assertFalse(main._resources_ready)

        with patch.object(voice_gender, "initialize"), \
             patch.object(voice_gender, "is_initialized", return_value=True), \
             patch("progressive_language.warm"), \
             patch("translation_previews.initialize_preparations"), \
             patch("translation_previews.PREVIEWS", {}), \
             patch.object(main, "initialize_storage", side_effect=[RuntimeError("fixture storage unavailable"), None]), \
             patch.object(main, "storage_ready", return_value=True), \
             patch.object(main.shutil, "rmtree"), \
             patch.object(main, "_register_worker_generation", new=AsyncMock()), \
             patch.object(main.asyncio, "sleep", side_effect=sleep), \
             self.assertLogs(main.log, level="ERROR") as logs:
            await main._initialize_worker_resources()
        self.assertTrue(main._resources_ready)
        self.assertIn("fixture storage unavailable", "\n".join(logs.output))

    async def test_health_does_not_claim_readiness_before_billing_recovery(self):
        with patch.object(voice_gender, "is_initialized", return_value=True):
            main._resources_ready = True
            self.assertEqual(main.health()["status"], "starting")
            self.assertFalse(main.health()["billing_ready"])
            main._billing_generation_registered.set()
            self.assertEqual(main.health()["status"], "ok")


if __name__ == "__main__":
    unittest.main()
