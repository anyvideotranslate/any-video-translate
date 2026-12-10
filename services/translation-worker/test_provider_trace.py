import unittest
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from unittest.mock import patch
import httpx
import pipeline


class ProviderTraceTests(unittest.TestCase):
    def test_successful_requests_record_provider_not_credentials_or_urls(self):
        trace = set()
        token = pipeline.PROVIDER_TRACE.set(trace)
        try:
            response = httpx.Response(200, request=httpx.Request("POST", "https://api.openai.com/v1/chat/completions"))
            with patch.object(pipeline.HTTP, "request", return_value=response):
                pipeline._request("POST", "https://api.openai.com/v1/chat/completions")
            self.assertEqual(pipeline.provider_snapshot(trace), ["openai"])
        finally:
            pipeline.PROVIDER_TRACE.reset(token)

    def test_job_trace_propagates_to_parallel_speech_threads_without_cross_job_leakage(self):
        first, second = set(), set()
        token = pipeline.PROVIDER_TRACE.set(first)
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [pool.submit(copy_context().run, pipeline.record_provider, name)
                           for name in ("google", "openai")]
                for future in futures:
                    future.result()
        finally:
            pipeline.PROVIDER_TRACE.reset(token)
        token = pipeline.PROVIDER_TRACE.set(second)
        try:
            pipeline.record_provider("sarvam")
        finally:
            pipeline.PROVIDER_TRACE.reset(token)
        self.assertEqual(pipeline.provider_snapshot(first), ["google", "openai"])
        self.assertEqual(pipeline.provider_snapshot(second), ["sarvam"])


if __name__ == "__main__":
    unittest.main()
