import asyncio
import unittest
from pathlib import Path
from unittest import mock

import httpx

import video_jobs as jobs


class LeaseHeartbeatTests(unittest.IsolatedAsyncioTestCase):
    def _make_job(self) -> jobs.Job:
        return jobs.Job(
            id="a" * 32,
            dir=Path("/tmp/test-lease-job"),
            input_path=Path("/tmp/test-lease-job/input.mp4"),
            target_lang="es",
            source_lang="en",
            email="",
            duration=10.0,
            minutes=10,
            owner_id="guest:test-lease",
        )

    async def test_heartbeat_renews_independently_and_stops_on_event(self) -> None:
        job = self._make_job()
        stop_event = asyncio.Event()
        calls: list[tuple[str, str, str]] = []

        async def fake_billing(action: str, user_id: str, job_id: str, *_args, **_kwargs):
            calls.append((action, user_id, job_id))
            if len(calls) >= 2:
                stop_event.set()
            return {"renewed": True}

        with mock.patch.object(jobs, "LEASE_HEARTBEAT_INTERVAL_SEC", 0.01), \
             mock.patch.object(jobs, "_billing_request", side_effect=fake_billing):
            await jobs._lease_heartbeat_loop(job, stop_event)

        self.assertGreaterEqual(len(calls), 2)
        self.assertTrue(all(c[0] == "heartbeat" for c in calls))
        self.assertFalse(job.cancelled.is_set())

    async def test_heartbeat_cancels_job_on_409_rejected_lease(self) -> None:
        job = self._make_job()
        stop_event = asyncio.Event()
        req = httpx.Request("POST", "http://example.test/api/internal/billing/heartbeat")
        resp = httpx.Response(409, json={"error": "Lease expired"}, request=req)

        async def fake_billing(*_args, **_kwargs):
            raise httpx.HTTPStatusError("conflict", request=req, response=resp)

        with mock.patch.object(jobs, "LEASE_HEARTBEAT_INTERVAL_SEC", 0.01), \
             mock.patch.object(jobs, "_billing_request", side_effect=fake_billing):
            await jobs._lease_heartbeat_loop(job, stop_event)

        self.assertTrue(job.lease_lost.is_set())
        self.assertFalse(job.cancelled.is_set())

    async def test_start_refusals_distinguish_duplicate_from_lapsed(self) -> None:
        job = self._make_job()
        req = httpx.Request("POST", "http://example.test/api/internal/billing/start")
        for reason, expected in (("already_started", "duplicate"), ("lease_expired", "lapsed")):
            resp = httpx.Response(409, json={"reason": reason}, request=req)
            with mock.patch.object(jobs, "_billing_request",
                                   side_effect=httpx.HTTPStatusError("conflict", request=req, response=resp)):
                self.assertEqual(await jobs._start_reservation(job), expected)

    async def test_late_settle_409_returns_false_without_retrying(self) -> None:
        job = self._make_job()
        req = httpx.Request("POST", "http://example.test/api/internal/billing/settle")
        resp = httpx.Response(409, json={"state": "cancelled", "error": "Lease expired"}, request=req)
        attempts = 0

        async def fake_billing(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            raise httpx.HTTPStatusError("conflict", request=req, response=resp)

        with mock.patch.object(jobs, "_billing_request", side_effect=fake_billing):
            settled = await jobs._settle_and_acknowledge(job)

        self.assertFalse(settled)
        self.assertEqual(attempts, 1)


if __name__ == "__main__":
    unittest.main()
