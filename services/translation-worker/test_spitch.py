import io
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
import httpx
import african_languages as languages
import pipeline as p
import spitch_api as api
from speech_rate_limits import SpeechServiceError


def wav_bytes():
    output = io.BytesIO()
    with wave.open(output, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(16000)
        f.writeframes(b"\x00\x00" * 1600)
    return output.getvalue()


class SpitchTests(unittest.TestCase):
    def setUp(self):
        self.access = p.AFRICAN_ACCESS.set(True)
        self.price = p.AFRICAN_PRICE.set(4)

    def tearDown(self):
        p.AFRICAN_ACCESS.reset(self.access)
        p.AFRICAN_PRICE.reset(self.price)

    def test_pricing_is_max_not_sum(self):
        self.assertEqual(languages.credit_rate("en-US", "fr-FR"), 1)
        self.assertEqual(languages.credit_rate("yo", "en-US"), 2)
        self.assertEqual(languages.credit_rate("en-US", "yo"), 4)
        self.assertEqual(languages.credit_rate("yo", "ha"), 4)
        self.assertEqual(languages.credit_rate("en-US", "sw"), 1)

    def test_independent_voice_switch_leaves_recognition_enabled(self):
        config = languages.language_config("yo").copy()
        config["voice_enabled"] = False
        with patch.object(languages, "language_config", return_value=config):
            self.assertEqual(languages.credit_rate("yo", "en"), 2)
            with self.assertRaisesRegex(ValueError, "switched off"):
                languages.credit_rate("en", "yo")
        self.assertTrue(languages.language_config("ha")["voice_enabled"])
        self.assertIsNone(languages.language_config("ha")["tone"])
        self.assertIsNone(languages.language_config("ig")["tone"])
        self.assertIsNone(languages.language_config("am")["tone"])

    def test_429_retries_without_a_limit(self):
        responses = [httpx.Response(429, headers={"Retry-After": "7"}) for _ in range(35)]
        responses.append(httpx.Response(200, json={"text": "ok"}))
        waits = []
        with patch.dict(api.os.environ, {"SPITCH_API_KEY": "test-only"}), \
             patch.object(api, "gateway", return_value={"granted": True}) as gate, \
             patch.object(api.CLIENT, "post", side_effect=responses):
            result = api.request("translate", sleep=waits.append, check=lambda: None)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(len(waits), 35)
        self.assertTrue(all(wait >= 7 for wait in waits))
        self.assertEqual(sum(call.args[0] == "release" for call in gate.call_args_list), 36)

    def test_wait_can_be_cancelled(self):
        class Cancelled(Exception): pass
        def cancel(_seconds): raise Cancelled()
        with patch.dict(api.os.environ, {"SPITCH_API_KEY": "test-only"}), \
             patch.object(api, "gateway", return_value={"granted": False}), \
             patch.object(api.CLIENT, "post") as provider:
            with self.assertRaises(Cancelled):
                api.request("speech", sleep=cancel, check=lambda: None)
            provider.assert_not_called()

    def test_streaming_wav_length_is_not_a_real_duration(self):
        content = bytearray(wav_bytes())
        content[4:8] = b"\xff\xff\xff\xff"
        content[40:44] = b"\xff\xff\xff\xff"
        with patch.object(api, "request", return_value=httpx.Response(200, content=bytes(content))):
            output = api.synthesize("sample", "yo", "femi", sleep=lambda _: None, check=lambda: None)
        with wave.open(io.BytesIO(output), "rb") as audio:
            self.assertAlmostEqual(audio.getnframes() / audio.getframerate(), 0.1, places=3)

    def test_invalid_speech_is_not_silently_accepted(self):
        with patch.object(api, "request", return_value=httpx.Response(200, content=b"not WAV")):
            with self.assertRaises(SpeechServiceError):
                api.synthesize("sample", "yo", "femi", sleep=lambda _: None, check=lambda: None)

    def test_detected_african_source_stops_before_an_unconfirmed_upcharge(self):
        price = p.AFRICAN_PRICE.set(1)
        access = p.AFRICAN_ACCESS.set(False)
        try:
            with patch.object(p, "detect_language", return_value="yo"), patch.object(p, "_spitch_transcribe") as stt:
                with self.assertRaisesRegex(SpeechServiceError, "confirm"):
                    p.transcribe_utterances(Path("none.wav"), "auto")
                stt.assert_not_called()
        finally:
            p.AFRICAN_PRICE.reset(price)
            p.AFRICAN_ACCESS.reset(access)

    def test_stt_falls_back_to_whisper(self):
        with patch.object(p, "_spitch_transcribe", side_effect=SpeechServiceError("HTTP 503")), \
             patch.object(p, "_whisper", return_value=[p.Utterance(0, 1, "hello")]), \
             patch.object(p, "_assign_genders"):
            result = p.transcribe_utterances(Path("none.wav"), "yo")
        self.assertIn("Spitch fallback", result[0].stt_provider)

    def test_bridge_and_provider_details(self):
        steps = []
        with patch.object(p, "_translate_batch", return_value=[p.TranslatedLine("Good morning")]) as bridge, \
             patch.object(p, "_spitch_text", return_value="Ẹ káàrọ̀") as spitch:
            self.assertEqual(p.translate_texts(["Bonjour"], "yo", "fr", step_details=steps), ["Ẹ káàrọ̀"])
        self.assertEqual(bridge.call_args.args[2], "en")
        self.assertEqual(spitch.call_args.args[1], {"text": "Good morning", "source": "en", "target": "yo"})
        self.assertEqual(steps[0]["bridge"]["provider"], "openai/gpt-6-luna")

    def test_voice_gender_is_stable_and_tones_are_yoruba_only(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(p, "_spitch_text", return_value="Ẹ káàrọ̀") as tone, \
             patch.object(api, "synthesize", return_value=wav_bytes()) as speech:
            first = p._spitch_voice_for(directory, "yo", "male", "A")
            self.assertEqual(first, p._spitch_voice_for(directory, "yo", "male", "A"))
            self.assertIn(first, languages.language_config("yo")["voices"]["male"])
            details = {}
            p.synthesize_speech("E kaaro", "yo", "A", "male", Path(directory) / "line", step_details=details)
            self.assertEqual(tone.call_args.args[0], "diacritics")
            self.assertEqual(details["steps"]["speech"]["voice"], first)
            tone.reset_mock()
            p.synthesize_speech("hello", "ha", "B", "female", Path(directory) / "ha")
            tone.assert_not_called()
            self.assertIn(speech.call_args.args[2], languages.language_config("ha")["voices"]["female"])


if __name__ == "__main__":
    unittest.main()
