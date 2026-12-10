from concurrent.futures import ThreadPoolExecutor
import os
import threading
import time
import unittest
from unittest.mock import Mock, patch
import httpx
import pipeline as p
import speech_rate_limits as limits


class DevelopmentGeminiLimitsTests(unittest.TestCase):
    def test_development_gate_has_800_rpm_and_forty_shared_slots(self):
        self.assertAlmostEqual(limits.DEVELOPMENT_GEMINI_GATE.interval, 60/800)
        lock, release, full = threading.Lock(), threading.Event(), threading.Event()
        active, peak = [0], [0]

        def call():
            with limits.development_gemini_slot(lambda: None, time.monotonic()+5):
                with lock:
                    active[0] += 1
                    peak[0] = max(peak[0], active[0])
                    if active[0] == 40:
                        full.set()
                release.wait(3)
                with lock:
                    active[0] -= 1
        with ThreadPoolExecutor(max_workers=42) as pool:
            futures = [pool.submit(call) for _ in range(42)]
            try:
                self.assertTrue(full.wait(2))
                self.assertEqual(peak[0], 40)
            finally:
                release.set()
            for f in futures:
                f.result()
        self.assertEqual(peak[0], 40)

    def test_production_and_development_flash_share_settings_and_real_429_handling(self):
        url = "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-3.8-flash-lite-tts:generateContent"
        for environment in ("development", "production"):
            development, production = Mock(), Mock()
            replies = [httpx.Response(429, json={}, request=httpx.Request("POST", url)),
                       httpx.Response(200, json={}, request=httpx.Request("POST", url))]
            with (patch.dict(os.environ, {"NODE_ENV": environment}),
                  patch.object(limits, "DEVELOPMENT_GEMINI_GATE", development),
                  patch.object(p, "GOOGLE_SPEECH_GATE", production),
                  patch.object(p.HTTP, "request", side_effect=replies)):
                p._request("POST", url, json={"generationConfig": {"responseModalities": ["AUDIO"]}})
            selected, unused = development, production
            self.assertEqual(selected.wait.call_count, 2)
            selected.defer.assert_called_once_with(15)
            unused.wait.assert_not_called()


if __name__ == "__main__":
    unittest.main()
