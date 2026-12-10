"""Mocked provider responses only: no paid requests or real backoff sleeps."""
import unittest
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import httpx
import pipeline
import speech_rate_limits as policy

URL = "https://texttospeech.googleapis.com/v1/text:synthesize"


def response(status, body=None, headers=None):
    return httpx.Response(status, json=body or {}, headers=headers,
                          request=httpx.Request("POST", URL))


class SpeechRateLimitTests(unittest.TestCase):
    def setUp(self):
        self.clock = 0.0
        self.gate = policy.SpeechRequestGate()
        self.patchers = [
            patch.object(policy.time, "monotonic", side_effect=lambda: self.clock),
            patch.object(pipeline, "GOOGLE_SPEECH_GATE", self.gate),
            patch.object(pipeline, "_sleep_with_cancellation", side_effect=self.sleep),
        ]
        for patcher in self.patchers:
            patcher.start()
            self.addCleanup(patcher.stop)

    def sleep(self, seconds, check_cancelled=None):
        if check_cancelled:
            check_cancelled()
        self.clock += seconds

    def test_google_429_waits_then_recovers_without_resending_success(self):
        with patch.object(pipeline.HTTP, "request", side_effect=[
            response(429), response(429), response(200),
        ]) as request:
            result = pipeline._request("POST", URL)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(request.call_count, 3)
        self.assertGreaterEqual(self.clock, 45)

    def test_retry_after_seconds_and_structured_retry_info_are_respected(self):
        r = response(429, {"error": {"details": [{
            "@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "80s",
        }]}}, {"Retry-After": "70"})
        with patch.object(pipeline.HTTP, "request", side_effect=[r, response(200)]):
            pipeline._request("POST", URL)
        self.assertGreaterEqual(self.clock, 80)

    def test_retry_after_http_date(self):
        with patch.object(policy.time, "time", return_value=0):
            self.assertEqual(policy.retry_delay(
                response(429, headers={"Retry-After": "Thu, 01 Jan 1970 00:01:00 GMT"}), 0,
            ), 60)

    def test_invalid_retry_after_uses_bounded_backoff(self):
        for header in ("bad", "NaN", "Infinity", "-5"):
            self.assertEqual(policy.retry_delay(
                response(429, headers={"Retry-After": header}), 0,
            ), 15)

    def test_persistent_temporary_429_queues_beyond_old_retry_budget(self):
        with patch.object(pipeline.HTTP, "request", side_effect=[response(429)]*12 + [response(200)]) as request:
            result = pipeline._request("POST", URL)
        self.assertEqual(request.call_count, 13)
        self.assertEqual(result.status_code, 200)
        self.assertGreater(self.clock, policy.GOOGLE_SPEECH_RETRY_SECONDS)

    def test_retry_after_beyond_budget_does_not_retry_early(self):
        with patch.object(pipeline.HTTP, "request", side_effect=[response(
            429, headers={"Retry-After": "600"},
        ), response(200)]) as request:
            pipeline._request("POST", URL)
        self.assertEqual(request.call_count, 2)
        self.assertGreaterEqual(self.clock, 600)
        self.assertGreaterEqual(self.gate.cooldown_until, 600)

    def test_explicit_daily_or_zero_quota_stops_without_futile_retries(self):
        for metadata in ({"quota_limit": "RequestsPerDay"},
                         {"quota_limit_value": "0"}):
            with self.subTest(metadata=metadata):
                self.gate.cooldown_until = 0
                with patch.object(pipeline.HTTP, "request", return_value=response(
                    429, {"error": {"details": [{"metadata": metadata}]}},
                )) as request:
                    with self.assertRaisesRegex(policy.SpeechServiceError, "quota"):
                        pipeline._request("POST", URL)
                self.assertEqual(request.call_count, 1)

    def test_minute_quota_is_temporary_not_a_daily_quota(self):
        r = response(429, {"error": {"details": [{
            "metadata": {"quota_limit": "RequestsPerMinute", "quota_limit_value": "10"},
        }]}})
        self.assertFalse(policy.quota_cannot_recover_by_waiting(r))

    def test_cancellation_during_cooldown_prevents_more_provider_calls(self):
        class Cancelled(Exception):
            pass

        def check():
            if self.clock >= 1:
                raise Cancelled()

        with patch.object(pipeline.HTTP, "request", return_value=response(429)) as request:
            with self.assertRaises(Cancelled):
                pipeline._request("POST", URL, check_cancelled=check)
        self.assertEqual(request.call_count, 1)

    def test_cancelled_inflight_429_does_not_schedule_retry(self):
        cancelled = False

        def send(*args, **kwargs):
            nonlocal cancelled
            cancelled = True
            return response(429)

        def check():
            if cancelled:
                raise RuntimeError("cancelled")

        with patch.object(pipeline.HTTP, "request", side_effect=send) as request:
            with self.assertRaisesRegex(RuntimeError, "cancelled"):
                pipeline._request("POST", URL, check_cancelled=check)
        self.assertEqual(request.call_count, 1)
        self.assertEqual(self.gate.cooldown_until, 0)

    def test_cooldown_is_shared_and_three_workers_are_paced(self):
        self.gate.defer(60)
        starts = []

        def send():
            self.gate.wait(lambda seconds: self.sleep(seconds), lambda: None, 300)
            starts.append(self.clock)

        with ThreadPoolExecutor(max_workers=3) as workers:
            list(workers.map(lambda _: send(), range(3)))
        starts.sort()
        self.assertEqual(starts, [60, 61, 62])

    def test_other_provider_retry_behavior_is_unchanged(self):
        with patch.object(pipeline.HTTP, "request", return_value=response(429)) as request:
            with self.assertRaises(httpx.HTTPStatusError):
                pipeline._request("POST", "https://api.openai.com/v1/chat/completions")
        self.assertEqual(request.call_count, 4)
        self.assertEqual(self.clock, 10)

    def test_paid_speech_waiter_goes_ahead_of_existing_free_waiter(self):
        self.gate.defer(1)
        free_waiting = threading.Event()
        release_free = threading.Event()
        starts = []

        def free_sleep(seconds):
            free_waiting.set()
            self.assertTrue(release_free.wait(timeout=3))
            self.sleep(seconds)

        def free():
            self.gate.wait(free_sleep, lambda: None, 300, priority="free")
            starts.append("free")

        def paid():
            self.gate.wait(lambda seconds: self.sleep(seconds), lambda: None, 300, priority="paid")
            starts.append("paid")

        with ThreadPoolExecutor(max_workers=2) as workers:
            waiter = workers.submit(free)
            try:
                self.assertTrue(free_waiting.wait(timeout=3))
                workers.submit(paid).result(timeout=3)
            finally:
                release_free.set()
            waiter.result(timeout=3)
        self.assertEqual(starts, ["paid", "free"])
        self.assertEqual(self.gate.waiters, [])

    def test_cancelled_paid_waiter_is_removed_from_speech_queue(self):
        def cancel():
            raise RuntimeError("cancelled")
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            self.gate.wait(lambda seconds: None, cancel, 300, priority="paid")
        self.assertEqual(self.gate.waiters, [])

    def test_invalid_success_and_auth_errors_are_not_rate_limit_retries(self):
        with patch.object(pipeline.HTTP, "request", return_value=response(403)) as request:
            with self.assertRaises(httpx.HTTPStatusError):
                pipeline._request("POST", URL)
        self.assertEqual(request.call_count, 1)

    def test_transport_retries_are_not_expanded(self):
        with patch.object(pipeline.HTTP, "request", side_effect=httpx.ReadTimeout(
            "test response not received",
        )) as request:
            with self.assertRaises(httpx.ReadTimeout):
                pipeline._request("POST", URL)
        self.assertEqual(request.call_count, 4)


if __name__ == "__main__":
    unittest.main()
