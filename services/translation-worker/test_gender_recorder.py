"""Unpaid regression checks for the development verification recorder."""
import base64
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("gender_recorder", ROOT/"scripts/run-authorized-gender-pair.py")
recorder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recorder)


class GenderRecorderTests(unittest.TestCase):
    def test_mp3_is_retained_before_meter_and_meter_failure_is_nonfatal(self):
        raw = b"retained-mp3-response"
        record = {}
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            def meter(*args, **kwargs):
                files = list(directory.glob("*.mp3"))
                self.assertEqual(len(files), 1)
                self.assertEqual(files[0].read_bytes(), raw)
                raise ValueError("meter failed")
            with patch.object(recorder.subprocess, "check_output", side_effect=meter):
                recorder.retain_speech_audio(directory,
                    {"audioConfig":{"audioEncoding":"MP3"}, "input":{"text":"spoken text"}},
                    {"audioContent":base64.b64encode(raw).decode()}, record)
            self.assertEqual(record["meter_error"], "ValueError")
            self.assertNotIn("audio_seconds", record)
            self.assertEqual((directory/record["audio_file"]).read_bytes(), raw)

    def test_mp3_duration_is_recorded_without_wav_parsing(self):
        with tempfile.TemporaryDirectory() as tmp, \
             patch.object(recorder.subprocess, "check_output",
                          return_value=b'{"format":{"duration":"2.25"}}'):
            record = {}
            recorder.retain_speech_audio(Path(tmp), {"audioConfig":{"audioEncoding":"MP3"}},
                {"audioContent":base64.b64encode(b"audio").decode()}, record)
            self.assertEqual(record["audio_seconds"], 2.25)

    def test_replacement_marker_cannot_be_reused(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp)/"run-started.json"
            with marker.open("x") as stream:
                stream.write("{}")
            with self.assertRaises(FileExistsError):
                marker.open("x")


if __name__ == "__main__":
    unittest.main()
