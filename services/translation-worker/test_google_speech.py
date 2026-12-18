"""Provider contract tests: no paid requests or real credentials."""

import base64
import json
import os
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import numpy as np
import pipeline
import video_jobs
from google_speech import GEMINI_TTS_MODEL, delivery_prompt, delivery_style, gemini_locale, gemini_tts_url


def response(body, status=200, url=None):
    return httpx.Response(
        status, json=body,
        request=httpx.Request("POST", url or "https://texttospeech.googleapis.com/v1/text:synthesize"),
    )


def vertex_audio_response(raw_bytes=b"RIFF\x24\x00\x00\x00WAVEtest", status=200):
    return response(
        {
            "candidates": [{
                "content": {
                    "parts": [{
                        "inlineData": {
                            "mimeType": "audio/wav",
                            "data": base64.b64encode(raw_bytes).decode(),
                        }
                    }]
                }
            }]
        },
        status=status,
        url=gemini_tts_url("test-project", GEMINI_TTS_MODEL),
    )


def translation_response(lines):
    return response({"choices": [{"message": {"content": json.dumps({"translations": lines})}}]})


class GoogleSpeechTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name) / "line"
        self.key = patch.object(pipeline, "GOOGLE_KEY", "test-key-not-a-secret")
        self.key.start()
        self.auth = patch.object(pipeline, "gemini_headers", return_value={
            "Authorization": "Bearer test-access-token", "X-Goog-User-Project": "test-project",
        })
        self.auth.start()
        # Contract tests deliberately select Gemini, independently of default
        # routing. Default routing is covered by test_translation_policy.
        self.route = patch.object(pipeline, "voice_provider", return_value="gemini")
        self.route.start()
        # These wire-format fixtures deliberately use synthetic translations.
        # Meaning rejection/repair is exercised separately with reviewer fixtures.
        self.meaning = patch.object(pipeline, "_meaning_failures", return_value=[])
        self.meaning.start()
        pipeline._gemini_assignments.clear()
        pipeline._assignments.clear()
        pipeline._voices_cache.clear()

    def tearDown(self):
        self.meaning.stop()
        self.route.stop()
        self.auth.stop()
        self.key.stop()
        self.tmp.cleanup()

    def test_gemini_wire_format_and_line_style(self):
        raw_wav = b"RIFF\x24\x00\x00\x00WAVEfmt test wav"
        audio = vertex_audio_response(raw_wav)
        with patch.object(pipeline.HTTP, "request", return_value=audio) as request:
            out = pipeline.synthesize_speech(
                "I miss you.", "en-US", "speaker1", "female", self.base,
                delivery_note="sad, voice breaking",
            )
        self.assertEqual(out.suffix, ".wav")
        self.assertEqual(out.read_bytes(), raw_wav)
        args, kwargs = request.call_args
        self.assertEqual(
            args,
            ("POST", "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-3.8-flash-lite-tts:generateContent"),
        )
        self.assertEqual(kwargs["headers"], {
            "Authorization": "Bearer test-access-token", "X-Goog-User-Project": "test-project",
        })
        self.assertNotIn("params", kwargs)
        self.assertEqual(kwargs["json"], {
            "contents": [{
                "role": "user",
                "parts": [{
                    "text": "I miss you.",
                    "speech_metadata": {"style": "sad, voice breaking"},
                }],
            }],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "languageCode": "en-US",
                    "voiceConfig": {"voice": "Kore"},
                },
            },
        })

    def test_neutral_delivery_and_locale_aliases(self):
        for note in ("", "  ", "neutral", "no clear emotion", "unknown", "दृढ़ और गंभीर।"):
            self.assertEqual(delivery_style(note), "")
            self.assertEqual(delivery_prompt(note), "Speak naturally and conversationally.")
        self.assertEqual(delivery_style("cheerful"), "cheerful")
        self.assertEqual(delivery_prompt("cheerful"), "Speak naturally in a cheerful tone.")
        self.assertNotIn(":", delivery_style("Firm: motivational!"))
        self.assertNotIn("exaggerate", delivery_prompt("Firm and direct.").lower())
        self.assertEqual(gemini_locale("bn-IN"), "bn-BD")
        self.assertEqual(gemini_locale("ur-IN"), "ur-PK")
        self.assertEqual(gemini_locale("cmn-TW"), "cmn-TW")
        self.assertEqual(gemini_locale("sv-SE"), "sv-SE")
        self.assertIsNone(gemini_locale("as-IN"))

    def test_real_default_routing_keeps_emotion_prompt_and_voice_preparation(self):
        from translation_policy import voice_provider
        with patch.object(pipeline, "voice_provider", wraps=voice_provider), \
             patch.object(pipeline, "_voice_for", side_effect=AssertionError("Legacy voice selected")), \
             patch.object(pipeline.HTTP, "request", return_value=vertex_audio_response(b"RIFFWAVEexpressive")) as request:
            for locale, text in (("en-US", "Test"), ("fr-FR", "Test"),
                                 ("de-DE", "Test"), ("ta-IN", "நான் உன்னை காதலிக்கிறேன்.")):
                with self.subTest(locale=locale):
                    pipeline.prepare_speech_voices(str(self.base.parent), locale, [
                        SimpleNamespace(gender="female", speaker="speaker1"),
                    ])
                    pipeline.synthesize_speech(
                        text, locale, "speaker1", "female", self.base,
                        delivery_note="sad, voice breaking",
                    )
                    url = request.call_args.args[1]
                    body = request.call_args.kwargs["json"]
                    self.assertIn("gemini-3.8-flash-lite-tts:generateContent", url)
                    self.assertEqual(body["generationConfig"]["speechConfig"]["voiceConfig"]["voice"], "Kore")
                    self.assertEqual(body["contents"][0]["parts"][0]["speech_metadata"]["style"], "sad, voice breaking")

    def test_new_indian_output_languages_have_named_translation_and_gemini_voice(self):
        for locale, name in {
            "or-IN": "Odia", "ne-NP": "Nepali", "kok-IN": "Konkani",
            "sd-IN": "Sindhi", "mai-IN": "Maithili",
        }.items():
            with self.subTest(locale=locale):
                self.assertEqual(pipeline.TARGET_NAMES[locale.split("-")[0]], name)
                self.assertEqual(gemini_locale(locale), locale)
                with patch.object(pipeline.HTTP, "request", return_value=vertex_audio_response(b"RIFFWAVEtest")) as request:
                    text = {"or-IN": "ନମସ୍କାର", "ne-NP": "नमस्ते", "kok-IN": "नमस्कार",
                            "sd-IN": "سلام", "mai-IN": "नमस्कार"}[locale]
                    pipeline.synthesize_speech(text, locale, "speaker", "female", self.base)
                self.assertEqual(request.call_args.kwargs["json"]["generationConfig"]["speechConfig"], {
                    "languageCode": locale, "voiceConfig": {"voice": "Kore"},
                })
                self.assertIn("gemini-3.8-flash-lite-tts:generateContent", request.call_args.args[1])
                self.assertIn("Authorization", request.call_args.kwargs["headers"])

    def test_bundled_picker_preserves_indian_voice_and_subtitle_capabilities(self):
        # The picker now uses the shared server catalog, bundled for offline
        # display. Subtitle-only outputs are valid, not recognition-only voices.
        bundled = Path(__file__).resolve().parents[2] / "artifacts/blank-expo-app/lib/bundled-languages.json"
        catalog = json.loads(bundled.read_text())
        codes = [entry["code"] for entry in catalog]
        self.assertEqual(len(codes), len(set(codes)))
        voiced = {entry["code"].split("-")[0] for entry in catalog if entry["voiceAvailable"]}
        for code in ("or", "ne", "kok", "sd", "mai"):
            self.assertIn(code, voiced)
        self.assertEqual(set(pipeline.SARVAM_LANGS) - voiced, {
            "as", "ks", "sa", "sat", "mni", "brx", "doi",
        })
        self.assertTrue(next(entry for entry in catalog if entry["code"] == "sa")["translationAvailable"])

    def test_gender_rotation_consistent_across_lines_and_isolated_between_videos(self):
        assign = pipeline._gemini_voice_for
        self.assertEqual(assign("video1", "female", "s1"), "Kore")
        self.assertEqual(assign("video1", "female", "s2"), "Aoede")
        self.assertEqual(assign("video1", "female", "s3"), "Kore")
        self.assertEqual(assign("video1", "male", "s1"), "Charon")
        self.assertEqual(assign("video1", "male", "s2"), "Fenrir")
        self.assertEqual(assign("video1", "female", "s1"), "Kore")
        self.assertEqual(assign("video2", "female", "s2"), "Kore")
        self.assertFalse(pipeline._assignments)

    def test_legacy_tier_ranking_and_unsupported_language_request(self):
        names = [
            "en-US-Standard-A", "en-US-Wavenet-A",
            "en-US-Neural2-A", "en-US-Chirp3-HD-Aoede",
        ]
        voices = [{"name": n, "ssmlGender": "FEMALE", "languageCodes": ["en-US"]} for n in names]
        self.assertEqual(pipeline._ranked(voices, "female"), [names[1], names[0]])
        for count in range(4, 0, -1):
            with self.subTest(available_tiers=count):
                pipeline._assignments.clear()
                pipeline._voices_cache.clear()
                with patch.object(pipeline, "voice_provider", return_value="google"), patch.object(pipeline.HTTP, "request", side_effect=[
                    response({"voices": voices[:count]}),
                    response({"audioContent": base64.b64encode(b"audio").decode()}),
                ]) as request:
                    pipeline.synthesize_speech("Hello", "en-US", "s1", "female", self.base, delivery_note="angry")
                payload = request.call_args.kwargs["json"]
                self.assertEqual(payload["voice"]["name"], names[1] if count > 1 else names[0])
                self.assertNotIn("modelName", payload["voice"])
                self.assertNotIn("prompt", payload["input"])

    def test_rate_limit_retries_keep_voice_and_style(self):
        from speech_rate_limits import SpeechRequestGate
        clock = [0.0]

        def advance(seconds, check_cancelled=None):
            clock[0] += seconds

        audio = vertex_audio_response(b"RIFFWAVEaudio")
        with (
            patch.object(pipeline.HTTP, "request", side_effect=[response({}, 429, url=gemini_tts_url("test-project")), audio]) as request,
            patch.object(pipeline, "GOOGLE_SPEECH_GATE", SpeechRequestGate()),
            patch("speech_rate_limits.DEVELOPMENT_GEMINI_GATE", SpeechRequestGate(interval=60/180)),
            patch.object(pipeline.time, "monotonic", side_effect=lambda: clock[0]),
            patch.object(pipeline, "_sleep_with_cancellation", side_effect=advance),
        ):
            pipeline.synthesize_speech("Hello", "en-IN", "s1", "male", self.base, delivery_note="cheerful")
        self.assertEqual(request.call_count, 2)
        self.assertEqual(request.call_args_list[0], request.call_args_list[1])
        self.assertGreaterEqual(clock[0], 15)

    def test_config_error_is_actionable_no_key_exposure_and_no_silent_voice_fallback(self):
        denied = response({"error": {"message": "aiplatform.googleapis.com disabled; test-key-not-a-secret; test-access-token"}}, 403, url=gemini_tts_url("test-project"))
        with patch.object(pipeline.HTTP, "request", return_value=denied) as request:
            with self.assertRaises(RuntimeError) as raised:
                pipeline.synthesize_speech("Hello", "en-US", "s1", "male", self.base)
        self.assertIn("aiplatform.googleapis.com", str(raised.exception))
        self.assertIn("billing", str(raised.exception))
        self.assertNotIn("test-key-not-a-secret", str(raised.exception))
        self.assertNotIn("test-access-token", str(raised.exception))
        self.assertEqual(request.call_count, 1)
        self.assertFalse(self.base.with_suffix(".wav").exists())

    def test_cancellation_discards_provider_audio(self):
        cancelled = False

        def check():
            if cancelled:
                raise video_jobs.JobCancelled()

        def finish(*args, **kwargs):
            nonlocal cancelled
            cancelled = True
            return vertex_audio_response(b"RIFFWAVEaudio")

        with patch.object(pipeline.HTTP, "request", side_effect=finish):
            with self.assertRaises(video_jobs.JobCancelled):
                pipeline.synthesize_speech("Hello", "en-US", "s1", "female", self.base, check_cancelled=check)
        self.assertFalse(self.base.with_suffix(".wav").exists())

    def test_empty_audio_fails_instead_of_writing_silent_file(self):
        with patch.object(pipeline.HTTP, "request", return_value=response({"candidates": []}, url=gemini_tts_url("test-project"))):
            with self.assertRaisesRegex(RuntimeError, "no audio"):
                pipeline.synthesize_speech("Hello", "en-US", "s1", "female", self.base)
        self.assertFalse(self.base.with_suffix(".wav").exists())

    def test_one_diarized_speaker_keeps_one_gender(self):
        utterances = [
            pipeline.Utterance(0, 1, "first", "speaker0", diarized=True),
            pipeline.Utterance(1, 2, "second", "speaker0", diarized=True),
        ]
        with (
            patch.dict(os.environ, {"TRANSLATION_V2_ENABLED": "true"}),
            patch("fast_line_gender.decode_once", return_value=(np.ones(4000), 2000)),
            patch.object(pipeline, "_median_pitch", return_value=140) as pitch,
            patch("voice_gender._session", None),
        ):
            pipeline._assign_genders(self.base, utterances)
        pitch.assert_called_once()
        self.assertEqual([u.speaker for u in utterances], ["speaker0"])
        self.assertEqual([u.gender for u in utterances], ["male"])
        self.assertIn("first", utterances[0].text)
        self.assertIn("second", utterances[0].text)
        self.assertTrue(pipeline._merge_short(utterances)[0].diarized)

    def test_translation_notes_alignment_context_and_plain_string_contract(self):
        notes = []
        replies = [
            translation_response([{"text": f"t{i}", "delivery_note": "sad" if i == 0 else ""} for i in range(20)]),
            translation_response([{"text": "t20", "delivery_note": "cheerful"}]),
        ]
        with patch.object(pipeline.HTTP, "request", side_effect=replies) as request:
            output = pipeline.translate_texts(
                [f"line{i}" for i in range(21)], "sv-SE", "en", delivery_notes=notes,
            )
        self.assertEqual(output, [f"t{i}" for i in range(21)])
        self.assertTrue(all(type(line) is str for line in output))
        self.assertEqual(notes, ["sad"] + [""] * 19 + ["cheerful"])
        payload = request.call_args.kwargs["json"]["messages"]
        self.assertIn("EACH line", payload[0]["content"])
        self.assertIn("surrounding dialogue", payload[0]["content"])
        self.assertEqual(json.loads(payload[1]["content"])["earlier_lines_for_context"], ["line17", "line18", "line19"])

    def test_translation_legacy_response_and_invalid_note_repair(self):
        with patch.object(pipeline.HTTP, "request", side_effect=[
            translation_response([{"text": "wrong", "delivery_note": ["not", "a", "string"]}]),
            translation_response(["translated"]),
        ]) as request:
            notes = []
            output = pipeline.translate_texts(["source"], "sv-SE", "en", delivery_notes=notes)
        self.assertEqual(output, ["translated"])
        self.assertEqual(notes, [""])
        self.assertEqual(request.call_count, 2)

    def test_translation_bad_singleton_fails_instead_of_dubbing_source(self):
        with patch.object(pipeline.HTTP, "request", return_value=translation_response([42])):
            notes = []
            with self.assertRaises(pipeline.TranslationError):
                pipeline.translate_texts(["original"], "en-US", "hi", delivery_notes=notes)
            self.assertEqual(notes, [])

    def test_tamil_retries_english_response_and_accepts_native_script(self):
        with patch.object(pipeline.HTTP, "request", side_effect=[
            translation_response(["Hello, how are you?"]),
            translation_response([{"text": "வணக்கம், எப்படி இருக்கிறீர்கள்?", "delivery_note": "cheerful"}]),
        ]) as request:
            notes = []
            self.assertEqual(pipeline.translate_texts(["Hello, how are you?"], "ta-IN", "en", delivery_notes=notes),
                             ["வணக்கம், எப்படி இருக்கிறீர்கள்?"])
            self.assertEqual(notes, ["cheerful"])
            self.assertEqual(request.call_count, 2)
            self.assertIn("Tamil script", request.call_args.kwargs["json"]["messages"][0]["content"])

    def test_paragraphs_keep_fixed_keys_and_input_order_for_all_languages(self):
        # STT can return a whole monologue as one utterance. Do not let its
        # sentences become separate translation entries with no timing match.
        source = ["Hello. There are four steps. First, wait.", "Thank you. Share this."]
        for target, translated in [
            ("ta-IN", ["வணக்கம். நான்கு படிகள் உள்ளன. முதலில் காத்திருங்கள்.", "நன்றி. இதைப் பகிருங்கள்."]),
            ("sv-SE", ["Hej. Det finns fyra steg. Vänta först.", "Tack. Dela detta."]),
        ]:
            with self.subTest(target=target), patch.object(pipeline.HTTP, "request", return_value=translation_response({
                "line_1": {"text": translated[1], "delivery_note": "cheerful"},
                "line_0": {"text": translated[0], "delivery_note": ""},
            })) as request:
                notes = []
                self.assertEqual(pipeline.translate_texts(source, target, "en", delivery_notes=notes), translated)
                self.assertEqual(notes, ["", "cheerful"])
                request.assert_called_once()
                payload = request.call_args.kwargs["json"]
                self.assertEqual(
                    json.loads(payload["messages"][1]["content"])["lines"],
                    {"line_0": source[0], "line_1": source[1]},
                )
                self.assertEqual(payload["response_format"]["type"], "json_schema")
                self.assertTrue(payload["response_format"]["json_schema"]["strict"])
                schema = payload["response_format"]["json_schema"]["schema"]
                mapping = schema["properties"]["translations"]
                self.assertEqual(mapping["required"], ["line_0", "line_1"])
                self.assertFalse(mapping["additionalProperties"])
                self.assertIn("never split", payload["messages"][0]["content"])

    def test_sentence_splitting_is_retried_with_alignment_feedback(self):
        with patch.object(pipeline.HTTP, "request", side_effect=[
            translation_response(["வணக்கம்.", "நன்றி."]),
            translation_response({"line_0": {"text": "வணக்கம். நன்றி.", "delivery_note": ""}}),
        ]) as request, self.assertLogs("pipeline", level="WARNING") as logs:
            self.assertEqual(pipeline.translate_texts(["Hello. Thank you."], "ta-IN", "en"), ["வணக்கம். நன்றி."])
            self.assertIn("alignment_mismatch", logs.output[0])
            self.assertNotIn("Hello", logs.output[0])
            self.assertIn("alignment_mismatch", request.call_args.kwargs["json"]["messages"][0]["content"])

    def test_missing_or_extra_line_keys_fail_without_source_substitution(self):
        for mapping in ({}, {
            "line_0": {"text": "வணக்கம்", "delivery_note": ""},
            "line_1": {"text": "நன்றி", "delivery_note": ""},
        }):
            with self.subTest(mapping=mapping), patch.object(pipeline.HTTP, "request", return_value=translation_response(mapping)):
                with self.assertRaises(pipeline.TranslationError):
                    pipeline.translate_texts(["Hello"], "ta-IN", "en")

    def test_keyed_response_still_requires_tamil_script(self):
        with patch.object(pipeline.HTTP, "request", return_value=translation_response({
            "line_0": {"text": "Hello", "delivery_note": ""},
        })):
            with self.assertRaises(pipeline.TranslationError):
                pipeline.translate_texts(["Hello"], "ta-IN", "en")

    def test_tamil_invalid_and_romanized_outputs_never_fall_back_to_english(self):
        for translated in ("Hello, how are you?", "Vanakkam", "", "   "):
            with self.subTest(translated=translated), patch.object(
                pipeline.HTTP, "request", return_value=translation_response([translated]),
            ):
                with self.assertRaises(pipeline.TranslationError):
                    pipeline.translate_texts(["Hello"], "ta-IN", "en")

    def test_tamil_voice_rejects_english_before_provider_call_and_preserves_tamil(self):
        with patch.object(pipeline.HTTP, "request", return_value=vertex_audio_response(b"RIFFWAVEtest")) as request:
            with self.assertRaises(pipeline.TranslationError):
                pipeline.synthesize_speech("Hello", "ta-IN", "s1", "female", self.base)
            request.assert_not_called()
            pipeline.synthesize_speech("வணக்கம்", "ta-IN", "s1", "female", self.base)
            payload = request.call_args.kwargs["json"]
            self.assertEqual(payload["contents"][0]["parts"][0]["text"], "வணக்கம்")
            self.assertEqual(payload["generationConfig"]["speechConfig"]["languageCode"], "ta-IN")
            self.assertNotIn("speech_metadata", payload["contents"][0]["parts"][0])

    def test_video_placement_forwards_emotion_and_speaker_without_route_changes(self):
        u = pipeline.Utterance(0, 1, "original", "speaker0", "male")
        job = video_jobs.Job("placement", Path(self.tmp.name), Path(self.tmp.name) / "input.mp4", "en-US", "en", None, 2, 1)
        with (
            patch.object(video_jobs, "_check_cancelled"),
            patch.object(video_jobs, "synthesize_speech", return_value=self.base) as synthesize,
            patch.object(video_jobs, "_decode", return_value=np.zeros(100)),
        ):
            video_jobs._place_line(np.zeros(2 * video_jobs.SR), u, "translated", 0, [u], job, delivery_note="calm")
        self.assertEqual(synthesize.call_args.args[:4], ("translated", "en-US", "speaker0", "male"))
        self.assertEqual(synthesize.call_args.kwargs["delivery_note"], "calm")


if __name__ == "__main__":
    unittest.main()