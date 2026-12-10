import unittest
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from unittest.mock import patch
from pathlib import Path
import tempfile
import numpy as np
import os

from translation_metrics import CURRENT, Metrics, measure
import pipeline as p
import video_jobs as j


class MetricsTests(unittest.TestCase):
    def test_copied_contexts_keep_all_parallel_requests(self):
        metrics = Metrics()
        token = CURRENT.set(metrics)
        try:
            def observe():
                with measure("voice_generation", "voice_generations"):
                    pass
            with ThreadPoolExecutor(max_workers=10) as pool:
                futures = [pool.submit(copy_context().run, observe) for _ in range(64)]
                for future in futures:
                    future.result()
            self.assertEqual(metrics.snapshot()["counts"]["voice_generations"], 64)
            self.assertEqual(metrics.snapshot()["phases"]["voice_generation"]["calls"], 64)
        finally:
            CURRENT.reset(token)

    def test_failure_is_still_measured_and_context_is_optional(self):
        metrics = Metrics()
        token = CURRENT.set(metrics)
        try:
            with self.assertRaises(ValueError):
                with measure("translation", "translation_requests"):
                    raise ValueError("fixture")
            self.assertEqual(metrics.snapshot()["counts"]["translation_requests"], 1)
        finally:
            CURRENT.reset(token)
        with measure("ignored"):
            pass

    def test_late_but_fitting_accepted_audio_is_not_rewritten(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            job = j.Job("a"*32, root, root/"input.mp4", "ta", "en", None, 10, 1)
            job.transcript = [{"line_id": "fixture", "text": "accepted", "steps": {"translation": {}, "speech": {}}}]
            job.dub_cursor_samples = 3*j.SR
            u = p.Utterance(0, 5, "Accepted dialogue", "0", "male", True, "fixture")
            following = p.Utterance(5, 10, "Following dialogue", "0", "male", True, "fixture")
            track = np.zeros(12*j.SR, dtype=np.float32)
            with (patch.dict(os.environ, {"TRANSLATION_V2_ENABLED": "true", "TRANSLATION_V2_MAX_TEMPO": "1.4"}),
                  patch("translation_v2_jobs.uses_v2", return_value=True),
                  patch.object(j, "_decode", return_value=np.zeros(j.SR, dtype=np.float32)),
                  patch("translation_v2_voice.shorter_line", side_effect=AssertionError("audio already fits")),
                  patch.object(j, "synthesize_speech", side_effect=AssertionError("accepted audio must be reused"))):
                j._place_line(track, u, "accepted", 0, [u, following], job, tts_path=root/"accepted.mp3")
            self.assertEqual(job.transcript[0]["timing"]["shortening_attempts"], 0)
            self.assertLessEqual(job.transcript[0]["timing"]["tempo"], 1.4)
            self.assertTrue(job.transcript[0]["timing"]["flagged"])


if __name__ == "__main__":
    unittest.main()
