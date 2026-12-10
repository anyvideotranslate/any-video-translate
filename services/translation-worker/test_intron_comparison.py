"""No-provider checks for private comparisons and no resubmission recovery."""
import importlib.util
import json
import base64
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx
import numpy as np

import comparison_media as media
from intron_comparison_provider import IntronComparison, intron_enabled_for_live, audio_url, inline_audio


def response(code, data):
    return httpx.Response(code, json={"data": data},
                          request=httpx.Request("POST", "https://infer.voice.intron.io/test"))


class ComparisonTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        with patch.dict(os.environ, {"INTRON_API_KEY": "unit-only-not-a-real-key"}):
            self.client = IntronComparison(self.directory / "usage.sqlite")
        self.addCleanup(self.client.client.close)

    def test_live_stays_off_and_usage_accumulates_across_clients(self):
        self.assertFalse(intron_enabled_for_live)
        self.client.record("first", "tts", 60, "completed")
        self.client.record("second", "stt", 120, "completed")
        self.assertEqual(self.client.usage()["minutes"], 3)
        with patch.dict(os.environ, {"INTRON_API_KEY": "unit-only-not-a-real-key"}):
            other = IntronComparison(self.directory / "usage.sqlite")
        self.addCleanup(other.client.close)
        self.assertEqual(other.usage()["minutes"], 3)

    def test_timeout_polls_same_id_without_another_paid_submission(self):
        with (patch.object(self.client, "request", side_effect=[
            response(503, {"text_id": "same", "processing_status": "TTS_TEXT_AUDIO_PROCESSING"}),
            response(200, {"audio_duration_in_seconds": 4,
                           "processing_status": "TTS_TEXT_AUDIO_GENERATED"})]) as call,
              patch("intron_comparison_provider.time.sleep")):
            identifier, _ = self.client.submit("/tts/v1/generate", "tts", json={"text": "test"})
        self.assertEqual([c.args[0] for c in call.call_args_list], ["POST", "GET"])
        self.assertEqual(call.call_args_list[1].args[1], "/tts/v1/status/same")
        self.assertAlmostEqual(self.client.usage()["minutes"], 4 / 60)
        self.assertEqual(json.loads((self.client.receipts / f"{identifier}.json").read_text())["text_id"], "same")

    def test_permission_denial_stops_without_retry(self):
        with patch.object(self.client, "request", return_value=response(403, {})) as call:
            with self.assertRaisesRegex(RuntimeError, "HTTP 403"):
                self.client.submit("/tts/v1/generate", "tts")
        call.assert_called_once()

    def test_unsafe_storage_url_never_receives_a_download(self):
        with (patch.object(self.client, "submit", return_value=("id", {"audio_path": "ftp://127.0.0.1/x"})),
              patch("intron_comparison_provider.httpx.get") as download):
            with self.assertRaisesRegex(RuntimeError, "unsafe"):
                self.client.tts("test", "yo", "female", self.directory / "voice.wav")
        download.assert_not_called()

    def test_documented_http_and_relative_locations_resolve_to_https(self):
        self.assertEqual(audio_url("http://storage.example.com/voice.wav"),
                         "https://storage.example.com/voice.wav")
        self.assertEqual(audio_url("/voice.wav"), "https://infer.voice.intron.io/voice.wav")
        with self.assertRaisesRegex(RuntimeError, "usable"):
            audio_url(None)

    def test_inline_audio_needs_no_download(self):
        payload = b"RIFF" + b"\x00" * 4 + b"WAVEfixture"
        encoded = base64.b64encode(payload).decode()
        self.assertEqual(inline_audio(encoded), payload)
        self.assertEqual(inline_audio("data:audio/wav;base64," + encoded), payload)
        self.assertIsNone(inline_audio("https://storage.example.com/voice.wav"))
        self.assertIsNone(inline_audio("data:text/html;base64," + encoded))

    def test_fitting_caps_speed_and_flags_overflow_without_truncating(self):
        samples = np.zeros(media.j.SR * 30)
        with patch.object(media.j, "_decode", return_value=samples):
            audio, timing = media.fit("fixture", 10, 0)
        self.assertEqual(timing["tempo"], 1.4)
        self.assertTrue(timing["flagged"])
        self.assertEqual(len(audio), len(samples))

    def test_review_rejects_missing_lines(self):
        with patch.object(media, "_request", return_value={"reviews": []}):
            with self.assertRaisesRegex(RuntimeError, "every line"):
                media.review("Source.", "Target.", "Yoruba", {"A": "a", "B": "b"})

    def test_offline_review_covers_all_lines_and_flags_missing_extras_english_and_repeats(self):
        result = media.alignment_review("Hello goodbye.", "Ẹ káàbọ̀.\nÓ dá.",
                                        "Yoruba", {"A": "E kaabo. O da.", "B": "Hello Hello. O da."})
        self.assertEqual(len(result["reviews"]), 4)
        a = [r for r in result["reviews"] if r["label"] == "A"]
        b = [r for r in result["reviews"] if r["label"] == "B"]
        self.assertFalse(any(r["missing_words"] or r["extra_words"] for r in a))
        self.assertTrue(any(r["missing_words"] for r in b))
        self.assertTrue(any(r["english_words"] for r in b))
        self.assertTrue(any(r["repeats"] for r in b))

    def test_45_minute_warning(self):
        self.client.record("usage", "tts", 45 * 60, "completed")
        self.assertTrue(self.client.usage()["warning_at_45"])


if __name__ == "__main__":
    unittest.main()
