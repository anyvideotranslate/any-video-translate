"""Tests for automatic post-TTS spoken-instruction leak detection and regeneration."""
import base64
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import httpx

import pipeline
from voice_leak_check import detect_extra_words


def _tts_response(payload_bytes: bytes = b"RIFF" + b"x" * 1024):
    return httpx.Response(
        200,
        json={
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/wav",
                            "data": base64.b64encode(payload_bytes).decode(),
                        }
                    }]
                }
            }]
        },
        request=httpx.Request(
            "POST",
            "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-3.8-flash-lite-tts:generateContent",
        ),
    )


class VoiceLeakCheckTests(unittest.TestCase):
    def test_detects_english_instruction_leak_phrases_and_note_words(self):
        v1 = detect_extra_words(
            "कोई भी नहीं।",
            "Emphatic, don't exaggerate, कोई भी नहीं",
            delivery_note="Emphatic.",
        )
        self.assertTrue(v1["flagged"])
        self.assertEqual(v1["reason"], "spoken_instruction_leak")

        v2 = detect_extra_words(
            "आख़िरकार बात यह है कि कोई नहीं आ रहा।",
            "द्रिड और गंफीर आखिरकार बात ये है कि कोई नहीं आ रहा",
            delivery_note="दृढ़ और गंभीर।",
        )
        # Native-script transliterated note adds 3 extra words on a 9-word line
        # and short lines flag >= 2 extra words
        v3 = detect_extra_words(
            "कोई नहीं।",
            "जोर दे कर कहा गया कोई नहीं",
            delivery_note="ज़ोर देकर कहा गया।",
        )
        self.assertTrue(v3["flagged"])

    def test_clean_hindi_speech_passes(self):
        v = detect_extra_words(
            "सीधी बात यह है कि कोई नहीं आने वाला।",
            "सीधी बात ये है कि कोई नहीं आने वाला.",
            delivery_note="Firm and direct.",
        )
        self.assertFalse(v["flagged"])

    def test_synthesize_regenerates_once_text_only_when_leak_detected(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp) / "seg0"
            details = {}
            transcripts = iter([
                "Emphatic, don't exaggerate, कोई भी नहीं",
                "कोई भी नहीं",
            ])
            with (
                patch.object(pipeline, "gemini_headers", return_value={"Authorization": "Bearer t", "X-Goog-User-Project": "p"}),
                patch.object(pipeline, "voice_provider", return_value="gemini"),
                patch.object(pipeline.HTTP, "request", side_effect=[_tts_response(b"a" * 1024), _tts_response(b"b" * 1024)]) as req,
                patch("voice_leak_check.transcribe_voice_line", side_effect=lambda *a, **kw: next(transcripts)),
            ):
                out = pipeline.synthesize_speech(
                    "कोई भी नहीं।", "hi-IN", "s0", "female", base,
                    delivery_note="Emphatic.", step_details=details,
                )
            self.assertEqual(req.call_count, 2)
            # First call had speech_metadata.style; regeneration stripped speech_metadata (text_only=True)
            self.assertIn("speech_metadata", req.call_args_list[0].kwargs["json"]["contents"][0]["parts"][0])
            self.assertNotIn("speech_metadata", req.call_args_list[1].kwargs["json"]["contents"][0]["parts"][0])
            self.assertEqual(out.suffix, ".wav")
            self.assertEqual(out.read_bytes(), b"b" * 1024)
            audit = details["steps"]["speech"]["leak_check"]
            self.assertTrue(audit["regenerated"])
            self.assertFalse(audit["flagged"])
            self.assertTrue(audit["initial_flag"]["flagged"])

    def test_synthesize_logs_and_stops_after_one_regeneration_if_still_flagged(self):
        with TemporaryDirectory() as tmp:
            base = Path(tmp) / "seg1"
            details = {}
            with (
                patch.object(pipeline, "gemini_headers", return_value={"Authorization": "Bearer t", "X-Goog-User-Project": "p"}),
                patch.object(pipeline, "voice_provider", return_value="gemini"),
                patch.object(pipeline.HTTP, "request", side_effect=[_tts_response(b"a" * 1024), _tts_response(b"b" * 1024)]) as req,
                patch("voice_leak_check.transcribe_voice_line", return_value="extra unexpected words spoken कोई नहीं"),
                self.assertLogs("pipeline", level="WARNING") as logs,
            ):
                pipeline.synthesize_speech(
                    "कोई नहीं।", "hi-IN", "s0", "female", base,
                    delivery_note="Emphatic.", step_details=details,
                )
            self.assertEqual(req.call_count, 2)
            self.assertTrue(any("persisted after regeneration" in m for m in logs.output))
            self.assertTrue(details["steps"]["speech"]["leak_check"]["flagged"])


if __name__ == "__main__":
    unittest.main()
