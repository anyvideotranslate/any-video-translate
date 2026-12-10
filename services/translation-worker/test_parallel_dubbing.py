"""No paid calls: verify bounded speech concurrency, ordering and cancellation."""
import threading
import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import video_jobs as jobs
from pipeline import Utterance


class ParallelDubbingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.job = jobs.Job("fixture", root, root / "input.mp4", "en-US", "auto",
                            None, 8, 1)
        self.utts = [Utterance(i, i + 0.9, f"line {i}", str(i % 2)) for i in range(7)]
        self.lines = [u.text for u in self.utts]
        self.notes = [f"delivery {i}" for i in range(7)]
        self.track = np.zeros(10)

    def test_three_requests_in_flight_and_ordered_single_thread_merge(self):
        lock = threading.Lock()
        active = peak = 0
        barrier = threading.Barrier(3)
        calls, merged = [], []
        caller_thread = threading.get_ident()

        def synth(text, lang, speaker, gender, out, **kwargs):
            nonlocal active, peak
            i = int(out.name.split("_")[1])
            with lock:
                active += 1
                peak = max(peak, active)
                calls.append((i, text, speaker, kwargs["delivery_note"]))
            if i < 3:
                barrier.wait(timeout=2)
            time.sleep(0.01)
            with lock:
                active -= 1
            return out.with_suffix(".mp3")

        def place(track, u, text, i, utts, job, cancel, **kwargs):
            self.assertEqual(threading.get_ident(), caller_thread)
            self.assertEqual(kwargs["tts_path"], self.job.dir / f"tts_{i:04d}.mp3")
            merged.append(i)

        with patch.object(jobs, "prepare_speech_voices") as voices, \
             patch.object(jobs, "synthesize_speech", side_effect=synth), \
             patch.object(jobs, "_place_line", side_effect=place):
            jobs._dub_lines(self.track, self.utts, self.lines, self.notes,
                            self.job, lambda: jobs._check_cancelled(self.job))
        voices.assert_called_once()
        self.assertEqual(peak, 3)
        self.assertEqual(merged, list(range(7)))
        self.assertEqual(sorted(calls), [(i, self.lines[i], str(i % 2), self.notes[i])
                                         for i in range(7)])
        self.assertAlmostEqual(self.job.progress, 0.85)

    def test_cancellation_starts_no_second_batch_and_drains_active_calls(self):
        barrier = threading.Barrier(3)
        calls, finished = [], []
        lock = threading.Lock()

        def synth(*args, **kwargs):
            with lock:
                calls.append(args[4].name)
            barrier.wait(timeout=2)
            self.job.cancelled.set()
            time.sleep(0.01)
            with lock:
                finished.append(args[4].name)
            kwargs["check_cancelled"]()

        with patch.object(jobs, "prepare_speech_voices"), \
             patch.object(jobs, "synthesize_speech", side_effect=synth), \
             patch.object(jobs, "_place_line") as merge:
            with self.assertRaises(jobs.JobCancelled):
                jobs._dub_lines(self.track, self.utts, self.lines, self.notes,
                                self.job, lambda: jobs._check_cancelled(self.job))
            merge.assert_not_called()
        self.assertEqual(len(calls), 3)
        self.assertEqual(len(finished), 3)

    def test_failure_does_not_start_later_batches(self):
        calls = []
        def synth(*args, **kwargs):
            calls.append(args[4].name)
            raise RuntimeError("fixture provider failure")
        with patch.object(jobs, "prepare_speech_voices"), \
             patch.object(jobs, "synthesize_speech", side_effect=synth):
            with self.assertRaisesRegex(RuntimeError, "fixture provider failure"):
                jobs._dub_lines(self.track, self.utts, self.lines, self.notes,
                                self.job, lambda: None)
        self.assertLessEqual(len(calls), 3)

    def test_blank_lines_make_no_speech_requests(self):
        with patch.object(jobs, "prepare_speech_voices") as voices, \
             patch.object(jobs, "synthesize_speech") as synth:
            jobs._dub_lines(self.track, self.utts, [""] * 7, self.notes,
                            self.job, lambda: None)
        synth.assert_not_called()
        self.assertEqual(voices.call_args.args[2], [])


if __name__ == "__main__":
    unittest.main()