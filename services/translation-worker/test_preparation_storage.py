"""Cold-cache preparation recovery; no live storage or paid providers."""
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from preparation_storage import PreparationStorage
from test_job_storage import MemoryObjects
from translation_previews import Preview
from translation_policy import quote
from video_jobs import _audio_filter


class PreparationDurabilityTests(unittest.TestCase):
    def test_cold_cache_restores_owner_transcript_fingerprint_and_input_lazily(self):
        objects = MemoryObjects()
        store = PreparationStorage(objects)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "before"
            source.mkdir()
            (source / "input.wav").write_bytes(b"original media")
            value = Preview("a" * 32, "owner-one", source, "note.wav", phase="ready", active=False,
                            detected="en", utterances=[{"text": "Hello", "start": 0, "end": 1}],
                            fingerprint="b" * 64, duration=10)
            store.save(value, upload=True)
            restored = store.restore(root / "after", 1800)
            self.assertEqual(len(restored), 1)
            again = restored[0]
            self.assertEqual((again.id, again.owner, again.fingerprint), (value.id, value.owner, value.fingerprint))
            self.assertEqual(again.utterances, value.utterances)
            self.assertEqual(again.phase, "ready")
            self.assertFalse((again.directory / "input.wav").exists())
            # A heartbeat can save metadata without re-downloading/re-uploading media.
            again.last_seen = time.time()
            store.save(again)
            store.ensure_file(again)
            self.assertEqual((again.directory / "input.wav").read_bytes(), b"original media")
            store.remove(again)
            self.assertEqual(store.restore(root / "third", 1800), [])
            self.assertFalse(any(key.endswith("/input.wav") for key in objects.objects))

    def test_expired_and_superseded_snapshots_never_return(self):
        objects = MemoryObjects()
        store = PreparationStorage(objects)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for index in range(3):
                cache = root / str(index)
                cache.mkdir()
                (cache / "input.wav").write_bytes(b"audio")
                value = Preview(str(index) * 32, "same-owner", cache, "note.wav", active=False,
                                created=time.time() - 100 + index, last_seen=time.time() - (1900 if index == 0 else 10))
                store.save(value, upload=True)
            restored = store.restore(root / "after", 1800)
            self.assertEqual([p.id for p in restored], ["2" * 32])

    def test_subtitle_only_is_explicit_and_mix_matches_slider(self):
        only = quote(108, "yo", "en", True, True)
        self.assertEqual((only["minutes"], only["multiplier"], only["subtitle_minutes"]), (54, 0.5, 0))
        self.assertTrue(only["subtitles_only"])
        job = SimpleNamespace(audio_mode="overlay", original_audio_percent=20, partial=False,
                              duration=10, completed_duration_sec=0, dub_cursor_samples=0)
        self.assertIn("volume=0.2", _audio_filter(job))
        job.original_audio_percent = 0
        self.assertNotIn("amix", _audio_filter(job))
        job.original_audio_percent = 50
        self.assertIn("volume=0.5", _audio_filter(job))
