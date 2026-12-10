"""Offline resume checks: saved paid work and per-voice limits must be retained."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location(
    "comparison_batch", Path(__file__).resolve().parents[2] / "scripts/intron-ab-batch.py")
batch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(batch)


class ContinuationTests(unittest.TestCase):
    def test_saved_case_does_not_retranslate_or_remark_and_shares_exact_text(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp) / "case"
            directory.mkdir()
            record = {"clip": "fixture", "code": "yo", "language": "Yorùbá",
                      "source_seconds": 10, "common_text": "Ẹ káàbọ̀.",
                      "shared_timing_rewrite": False, "voices": {}, "outputs": {},
                      "source_lines": [{"start": 0, "end": 1, "original": "Welcome.",
                                        "speaker": "0", "gender": "female",
                                        "steps": {"translation": {"output": "Ẹ káàbọ̀."}}}]}
            batch.save(directory / "evidence.json", record)
            client = Mock()
            client.stt.return_value = "Ẹ káàbọ̀."
            client.usage.return_value = {"minutes": .1}
            with (patch.object(batch, "OUT", Path(temp)),
                  patch.object(batch.bridge, "prepare") as translate,
                  patch.object(batch, "marked") as tone,
                  patch.object(batch, "voice", return_value=(directory / "fixture.wav", {})) as voice,
                  patch.object(batch, "fit", return_value=(None, {"flagged": False})),
                  patch.object(batch, "render", return_value=(directory / "wav", {}, 10)),
                  patch.object(batch.j, "_probe_duration", return_value=10),
                  patch.object(batch, "review", return_value={"reviews": []})):
                batch.case(client, "fixture", Path("source"), 10, [], "yo",
                           {"A": "intron", "B": "spitch"}, directory)
            translate.assert_not_called()
            tone.assert_not_called()
            self.assertEqual([c.args[2] for c in voice.call_args_list], ["Ẹ káàbọ̀.", "Ẹ káàbọ̀."])

    def test_failed_original_generation_uses_one_remaining_attempt(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            client = Mock()
            audit = {"attempts": [{"attempt": 1, "status": "generated_download_failed",
                                    "seconds": 7, "path": None}]}
            with patch.object(batch.j, "_probe_duration", return_value=1):
                path, _ = batch.voice(client, "intron", "Welcome.", "yo", "female",
                                      directory, "initial", audit, lambda: None)
            self.assertEqual(client.tts.call_count, 1)
            self.assertEqual(path.name, "intron-initial-2.wav")
            self.assertEqual(len(audit["attempts"]), 2)

    def test_exhausted_attempts_never_make_another_paid_call(self):
        client = Mock()
        audit = {"attempts": [{"path": None, "status": "submitted"}] * 2}
        with self.assertRaisesRegex(RuntimeError, "budget exhausted"):
            batch.voice(client, "intron", "Welcome.", "yo", "female",
                        Path("fixture"), "initial", audit, lambda: None)
        client.tts.assert_not_called()


if __name__ == "__main__":
    unittest.main()
