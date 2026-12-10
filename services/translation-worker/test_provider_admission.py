"""Provider-free proofs of rolling budgets, fairness and cancellation."""
import asyncio
from collections import deque
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch, MagicMock
import provider_admission as a
import video_jobs as jobs


class AdmissionTests(unittest.TestCase):
    def test_exact_eighty_percent_limits(self):
        self.assertEqual(a.OPENAI_BUDGET.tpm, int(450000*.8))
        self.assertEqual(a.OPENAI_BUDGET.rpm, int(5000*.8))

    def test_burst_then_wait_for_rolling_request_window(self):
        clock = [0.]
        gate = a.OpenAIBudget(tpm=100, rpm=3, clock=lambda:clock[0],
                              sleep=lambda delay:clock.__setitem__(0, clock[0]+delay))
        first = [gate.admit(20, lambda:None) for _ in range(3)]
        self.assertEqual([e[0] for e in first], [0.,0.,0.])
        fourth = gate.admit(20, lambda:None)
        self.assertGreaterEqual(fourth[0], 60.)

    def test_tokens_not_inflight_count_limit_admission(self):
        clock = [0.]
        gate = a.OpenAIBudget(tpm=100, rpm=500, clock=lambda:clock[0],
                              sleep=lambda delay:clock.__setitem__(0, clock[0]+delay))
        first = gate.admit(90, lambda:None)
        gate.reconcile(first, 10)
        self.assertEqual(gate.admit(90, lambda:None)[0], 0.)
        self.assertGreaterEqual(gate.admit(1, lambda:None)[0], 60.)

    def test_cancel_removes_waiter_and_queue_notice(self):
        gate = a.OpenAIBudget(tpm=100, rpm=1)
        gate.admit(50, lambda:None)
        def cancel():
            raise RuntimeError("cancelled")
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            gate.admit(1, cancel)
        self.assertFalse(gate.waiters)
        self.assertFalse(a.WAITING)

    def test_round_robin_cannot_be_bypassed_by_one_jobs_large_queue(self):
        clock = [0.]
        gate = a.OpenAIBudget(tpm=100, rpm=10, clock=lambda:clock[0])
        other = object()
        gate.waiters.append((other, "other"))
        gate.turns.append("other")
        gate.sleep = lambda delay: (_ for _ in ()).throw(RuntimeError("waiting fairly"))
        token = a.JOB_KEY.set("large-job")
        try:
            with self.assertRaisesRegex(RuntimeError, "waiting fairly"):
                gate.admit(1, lambda:None)
            self.assertEqual(gate.waiters, [(other, "other")])
        finally:
            a.JOB_KEY.reset(token)


class PaidSlotsTests(unittest.TestCase):
    def test_three_paid_jobs_start_and_fourth_waits(self):
        pending = deque(["paid1","paid2","paid3","paid4"])
        book = {key:MagicMock(priority="paid") for key in pending}
        for job in book.values():
            job.cancelled.is_set.return_value = False
        def scheduled(coroutine):
            coroutine.close()
        with patch.object(jobs,"JOBS",book), patch.object(jobs,"_pending_job_ids",pending), \
             patch.object(jobs,"_active_paid_job_ids",set()), patch.object(jobs,"_active_job_id",None), \
             patch.object(asyncio,"create_task",side_effect=scheduled) as start:
            jobs._start_next_job()
            self.assertEqual(start.call_count,3)
            self.assertEqual(jobs._active_paid_job_ids, {"paid1","paid2","paid3"})
            self.assertEqual(list(pending),["paid4"])
            jobs._start_next_job()
            self.assertEqual(start.call_count,3)

    def test_queue_notice_only_after_ten_seconds(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            job = jobs.Job("notice",directory,directory/"input.mp4","hi","en",None,20.,1)
            job.stage = "queued"
            job.stage_started = 100.
            with patch.object(jobs.time,"monotonic",return_value=109.99):
                self.assertIsNone(job.public()["queue_notice"])
            with patch.object(jobs.time,"monotonic",return_value=110.):
                self.assertEqual(job.public()["queue_notice"],"Your video is in line")


if __name__ == "__main__":
    unittest.main()
