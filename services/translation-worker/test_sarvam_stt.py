"""Mocked contract and routing tests for Sarvam REST and Batch transcription."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import pipeline
import sarvam_batch


def response(method, url, *, payload=None, body=None, status=200):
    request = httpx.Request(method, url)
    if body is not None:
        return httpx.Response(status, content=body, request=request)
    return httpx.Response(status, json=payload or {}, request=request)


class SarvamSTTTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.audio = Path(self.temp_dir.name) / "speech.wav"
        self.audio.write_bytes(b"mocked wav audio")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_model_default_is_pinned_to_saaras_v3(self):
        self.assertEqual(pipeline.SARVAM_MODEL, os.getenv("SARVAM_MODEL", "saaras:v3"))

    def test_all_22_indian_language_codes_are_sent_to_rest(self):
        expected = {
            "hi": "hi-IN", "bn": "bn-IN", "kn": "kn-IN", "ml": "ml-IN", "mr": "mr-IN",
            "or": "od-IN", "pa": "pa-IN", "ta": "ta-IN", "te": "te-IN", "gu": "gu-IN",
            "as": "as-IN", "ur": "ur-IN", "ne": "ne-IN", "kok": "kok-IN", "ks": "ks-IN",
            "sd": "sd-IN", "sa": "sa-IN", "sat": "sat-IN", "mni": "mni-IN", "brx": "brx-IN",
            "mai": "mai-IN", "doi": "doi-IN",
        }
        self.assertEqual(pipeline.SARVAM_LANGS, expected)
        with (
            patch.object(pipeline, "_audio_duration", return_value=1),
            patch.object(pipeline.HTTP, "request", return_value=response(
                "POST", "https://api.sarvam.ai/speech-to-text",
                payload={"transcript": "text"},
            )) as request,
        ):
            for language, sarvam_code in expected.items():
                pipeline._sarvam(self.audio, language)
                self.assertEqual(request.call_args.kwargs["data"]["language_code"], sarvam_code)
        self.assertEqual(request.call_count, 22)

    def test_rest_wire_format_includes_saaras_mode_and_chunk_timestamps(self):
        rest_response = response(
            "POST",
            "https://api.sarvam.ai/speech-to-text",
            payload={
                "transcript": "first second",
                "timestamps": {
                    "words": ["second", "first"],
                    "start_time_seconds": [2.0, 0.2],
                    "end_time_seconds": [2.5, 1.0],
                },
            },
        )
        with (
            patch.object(pipeline, "_audio_duration", return_value=3),
            patch.object(pipeline, "SARVAM_MODEL", "saaras:v3"),
            patch.object(pipeline, "SARVAM_KEY", "test-key"),
            patch.object(pipeline.HTTP, "request", return_value=rest_response) as request,
        ):
            utterances = pipeline._sarvam(self.audio, "hi")

        method, url = request.call_args.args
        kwargs = request.call_args.kwargs
        self.assertEqual((method, url), ("POST", "https://api.sarvam.ai/speech-to-text"))
        self.assertEqual(kwargs["headers"], {"api-subscription-key": "test-key"})
        self.assertEqual(
            kwargs["data"],
            {
                "model": "saaras:v3",
                "mode": "transcribe",
                "language_code": "hi-IN",
                "with_timestamps": "true",
            },
        )
        self.assertEqual([(u.start, u.end, u.text, u.speaker) for u in utterances], [
            (0.2, 1.0, "first", "0"),
            (2.0, 2.5, "second", "0"),
        ])
        self.assertTrue(all(not u.diarized for u in utterances))

    def test_exact_30_seconds_uses_rest_and_longer_audio_uses_one_batch_job(self):
        rest_response = response(
            "POST", "https://api.sarvam.ai/speech-to-text", payload={"transcript": "short"}
        )
        with (
            patch.object(pipeline, "_audio_duration", return_value=30),
            patch.object(pipeline.HTTP, "request", return_value=rest_response) as request,
        ):
            pipeline._sarvam(self.audio, "ta")
        self.assertEqual(request.call_args.args[1], "https://api.sarvam.ai/speech-to-text")

        with (
            patch.object(pipeline, "_audio_duration", return_value=30.001),
            patch.object(sarvam_batch, "transcribe_batch", return_value=[]) as batch,
            patch.object(pipeline.HTTP, "request") as request,
        ):
            pipeline._sarvam(self.audio, "ta")
        batch.assert_called_once()
        request.assert_not_called()

    def test_audio_longer_than_two_hours_is_rejected_before_provider_calls(self):
        with (
            patch.object(pipeline, "_audio_duration", return_value=7200.01),
            patch.object(pipeline.HTTP, "request") as request,
        ):
            with self.assertRaisesRegex(ValueError, "up to 2 hours"):
                pipeline._sarvam(self.audio, "hi")
        request.assert_not_called()

    def test_unknown_and_unrecognized_language_values_normalize_to_unknown(self):
        for language in (None, "", "unknown", "und", "Klingon", "???"):
            self.assertEqual(pipeline._normalize_stt_language(language), "unknown")
        self.assertEqual(pipeline._normalize_stt_language("auto"), "auto")
        self.assertEqual(pipeline._normalize_stt_language("English"), "en")
        self.assertEqual(pipeline._normalize_stt_language("Kashmiri"), "ks")
        self.assertEqual(pipeline._normalize_stt_language("Assamese"), "as")
        self.assertEqual(pipeline._normalize_stt_language("brx-IN"), "brx")

    def test_whisper_unrecognized_name_and_empty_name_return_unknown(self):
        for name in ("Martian", "", "auto"):
            clip = self.audio.with_name("detect.mp3")

            def make_clip(*args):
                Path(args[-1]).write_bytes(b"x" * 3000)

            with (
                patch.object(pipeline, "_ffmpeg", side_effect=make_clip),
                patch.object(pipeline.HTTP, "request", return_value=response(
                    "POST",
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    payload={"language": name},
                )),
            ):
                self.assertEqual(pipeline.detect_language(self.audio), "unknown")
            self.assertFalse(clip.exists())

    def test_failed_language_detection_routes_to_sarvam_auto_detection(self):
        with (
            patch.object(pipeline, "SARVAM_KEY", "test-key"),
            patch.object(pipeline, "_ffmpeg", side_effect=subprocess.CalledProcessError(1, "ffmpeg")),
            patch.object(pipeline, "_sarvam", return_value=[]) as sarvam,
            patch.object(pipeline, "_deepgram") as deepgram,
            patch.object(pipeline, "_whisper") as whisper,
            patch.object(pipeline, "_assign_genders"),
        ):
            pipeline.transcribe_utterances(self.audio, "auto")
        sarvam.assert_called_once_with(self.audio, "unknown", None)
        deepgram.assert_not_called()
        whisper.assert_not_called()

    def test_unknown_source_routes_to_sarvam_and_clear_non_indian_stays_on_deepgram(self):
        with (
            patch.object(pipeline, "SARVAM_KEY", "test-key"),
            patch.object(pipeline, "DEEPGRAM_KEY", "deepgram-key"),
            patch.object(pipeline, "_sarvam", return_value=[]) as sarvam,
            patch.object(pipeline, "_deepgram", return_value=[]) as deepgram,
            patch.object(pipeline, "_whisper", return_value=[]),
            patch.object(pipeline, "_assign_genders"),
        ):
            pipeline.transcribe_utterances(self.audio, "Not a known language")
            pipeline.transcribe_utterances(self.audio, "fr-FR")
        sarvam.assert_called_once_with(self.audio, "unknown", None)
        deepgram.assert_called_once_with(self.audio, "fr", None)

    def test_diarized_batch_entries_keep_speaker_ids_and_are_sorted(self):
        parsed = pipeline._sarvam_utterances(
            {
                "diarized_transcript": {
                    "entries": [
                        {
                            "transcript": "later",
                            "start_time_seconds": 4,
                            "end_time_seconds": 5,
                            "speaker_id": "SPEAKER_01",
                        },
                        {
                            "transcript": "earlier",
                            "start_time_seconds": 1,
                            "end_time_seconds": 2,
                            "speaker_id": "SPEAKER_00",
                        },
                    ],
                },
            },
            10,
        )
        self.assertEqual(
            [(u.start, u.end, u.text, u.speaker) for u in parsed],
            [(1.0, 2.0, "earlier", "SPEAKER_00"), (4.0, 5.0, "later", "SPEAKER_01")],
        )
        self.assertTrue(all(u.diarized for u in parsed))

    def test_batch_uses_documented_init_upload_start_status_and_download_requests(self):
        transcript = {
            "transcript": "opening closing",
            "timestamps": {
                "chunks": ["closing", "opening"],
                "start_time_seconds": [3.0, 0.1],
                "end_time_seconds": [4.0, 2.0],
            },
            "diarized_transcript": {
                "entries": [
                    {
                        "transcript": "closing",
                        "start_time_seconds": 3.0,
                        "end_time_seconds": 4.0,
                        "speaker_id": "1",
                    },
                    {
                        "transcript": "opening",
                        "start_time_seconds": 0.1,
                        "end_time_seconds": 2.0,
                        "speaker_id": "0",
                    },
                ],
            },
        }
        signed_upload = "https://storage.invalid/upload.wav?sig=private-upload"
        signed_download = "https://storage.invalid/result.json?sig=private-download"
        calls = []

        def provider(method, url, **kwargs):
            calls.append((method, url, kwargs))
            if url.endswith("/job/v1") and method == "POST":
                return response(method, url, payload={"job_id": "batch-1", "job_state": "Accepted"})
            if url.endswith("/upload-files"):
                return response(method, url, payload={
                    "upload_urls": {"audio.wav": {"file_url": signed_upload}},
                })
            if url == signed_upload:
                self.assertEqual(b"".join(kwargs["content"]), b"mocked wav audio")
                return response(method, url)
            if url.endswith("/batch-1/start"):
                return response(method, url, payload={"job_state": "Running"})
            if url.endswith("/batch-1/status"):
                return response(method, url, payload={
                    "job_state": "Completed",
                    "job_details": [{
                        "state": "Success",
                        "outputs": [{"file_name": "0.json"}],
                    }],
                })
            if url.endswith("/download-files"):
                return response(method, url, payload={
                    "download_urls": {"0.json": {"file_url": signed_download}},
                })
            if url == signed_download:
                return response(method, url, body=json.dumps(transcript).encode())
            raise AssertionError(f"Unexpected mocked endpoint: {method} {url}")

        with (
            patch.object(pipeline, "_audio_duration", return_value=45),
            patch.object(pipeline, "SARVAM_MODEL", "saaras:v3"),
            patch.object(pipeline, "SARVAM_KEY", "test-key"),
            patch.object(pipeline.HTTP, "request", side_effect=provider),
        ):
            utterances = pipeline._sarvam(self.audio, "unknown")

        endpoints = [(method, url) for method, url, _kwargs in calls]
        self.assertEqual(endpoints, [
            ("POST", "https://api.sarvam.ai/speech-to-text/job/v1"),
            ("POST", "https://api.sarvam.ai/speech-to-text/job/v1/upload-files"),
            ("PUT", signed_upload),
            ("POST", "https://api.sarvam.ai/speech-to-text/job/v1/batch-1/start"),
            ("GET", "https://api.sarvam.ai/speech-to-text/job/v1/batch-1/status"),
            ("POST", "https://api.sarvam.ai/speech-to-text/job/v1/download-files"),
            ("GET", signed_download),
        ])
        init_request = calls[0][2]
        self.assertEqual(init_request["headers"], {"api-subscription-key": "test-key"})
        self.assertEqual(init_request["json"], {
            "job_parameters": {
                "model": "saaras:v3",
                "mode": "transcribe",
                "language_code": "unknown",
                "with_timestamps": True,
                "with_diarization": True,
            },
        })
        self.assertEqual(calls[1][2]["json"], {"job_id": "batch-1", "files": ["audio.wav"]})
        self.assertEqual(calls[2][2]["headers"]["Content-Type"], "audio/wav")
        self.assertEqual(calls[4][2]["headers"], {"api-subscription-key": "test-key"})
        self.assertEqual(calls[5][2]["json"], {"job_id": "batch-1", "files": ["0.json"]})
        self.assertNotIn("api-subscription-key", calls[2][2]["headers"])
        self.assertNotIn("api-subscription-key", calls[6][2].get("headers", {}))
        self.assertEqual([(u.start, u.end, u.text, u.speaker) for u in utterances], [
            (0.1, 2.0, "opening", "0"),
            (3.0, 4.0, "closing", "1"),
        ])

    def test_batch_terminal_failure_is_clean_and_does_not_include_signed_urls(self):
        calls = []
        signed_url = "https://storage.invalid/audio?sig=must-not-leak"

        def provider(method, url, **kwargs):
            calls.append((method, url))
            if url.endswith("/job/v1") and method == "POST":
                return response(method, url, payload={"job_id": "batch-failed"})
            if url.endswith("/upload-files"):
                return response(method, url, payload={
                    "upload_urls": {"audio.wav": {"file_url": signed_url}},
                })
            if url.endswith("/batch-failed/start"):
                return response(method, url)
            if url.endswith("/batch-failed/status"):
                return response(method, url, payload={"job_state": "Failed"})
            return response(method, url)

        with (
            patch.object(pipeline, "_audio_duration", return_value=31),
            patch.object(pipeline.HTTP, "request", side_effect=provider),
        ):
            with self.assertRaisesRegex(RuntimeError, "job failed") as error:
                sarvam_batch.transcribe_batch(
                    self.audio,
                    language_code="unknown",
                    model="saaras:v3",
                    api_key="secret-key",
                    request=pipeline._request,
                    sleep_with_cancellation=pipeline._sleep_with_cancellation,
                )
        self.assertNotIn("must-not-leak", str(error.exception))
        self.assertNotIn("secret-key", str(error.exception))
        self.assertTrue(any(url == signed_url for _method, url in calls))

    def test_signed_upload_url_is_not_in_provider_errors(self):
        signed_url = "https://storage.invalid/audio?sig=never-print-this"

        def provider(method, url, **_kwargs):
            if url.endswith("/job/v1") and method == "POST":
                return response(method, url, payload={"job_id": "batch-upload-error"})
            if url.endswith("/upload-files"):
                return response(method, url, payload={
                    "upload_urls": {"audio.wav": {"file_url": signed_url}},
                })
            if url == signed_url:
                return response(method, url, status=403)
            return response(method, url)

        with (
            patch.object(pipeline, "_audio_duration", return_value=31),
            patch.object(pipeline.HTTP, "request", side_effect=provider),
        ):
            with self.assertRaisesRegex(RuntimeError, "audio upload request failed") as error:
                sarvam_batch.transcribe_batch(
                    self.audio,
                    language_code="unknown",
                    model="saaras:v3",
                    api_key="never-print-this-key",
                    request=pipeline._request,
                    sleep_with_cancellation=pipeline._sleep_with_cancellation,
                )
        self.assertNotIn("storage.invalid", str(error.exception))
        self.assertNotIn("never-print-this", str(error.exception))

    def test_batch_timeout_and_cancelled_poll_are_reported_without_more_requests(self):
        def provider(method, url, **kwargs):
            if url.endswith("/job/v1") and method == "POST":
                return response(method, url, payload={"job_id": "batch-poll"})
            if url.endswith("/upload-files"):
                return response(method, url, payload={
                    "upload_urls": {"audio.wav": {"file_url": "https://storage.invalid/upload"}},
                })
            if url.endswith("/batch-poll/status"):
                return response(method, url, payload={"job_state": "Running"})
            return response(method, url)

        with (
            patch.object(pipeline, "_audio_duration", return_value=31),
            patch.object(sarvam_batch, "POLL_TIMEOUT_SECONDS", 0),
            patch.object(pipeline.HTTP, "request", side_effect=provider) as request,
        ):
            with self.assertRaisesRegex(TimeoutError, "timed out"):
                sarvam_batch.transcribe_batch(
                    self.audio,
                    language_code="unknown",
                    model="saaras:v3",
                    api_key="secret-key",
                    request=pipeline._request,
                    sleep_with_cancellation=pipeline._sleep_with_cancellation,
                )
        self.assertFalse(any(call.args[1].endswith("/status") for call in request.call_args_list))

        cancelled = []

        class Cancelled(Exception):
            pass

        def check_cancelled():
            if cancelled:
                raise Cancelled()

        def cancel_sleep(_seconds, check):
            cancelled.append(True)
            check()

        with (
            patch.object(pipeline, "_audio_duration", return_value=31),
            patch.object(sarvam_batch, "POLL_TIMEOUT_SECONDS", 30),
            patch.object(sarvam_batch, "POLL_INTERVAL_SECONDS", 0),
            patch.object(pipeline.HTTP, "request", side_effect=provider) as request,
        ):
            with self.assertRaises(Cancelled):
                sarvam_batch.transcribe_batch(
                    self.audio,
                    language_code="unknown",
                    model="saaras:v3",
                    api_key="secret-key",
                    request=pipeline._request,
                    sleep_with_cancellation=cancel_sleep,
                    check_cancelled=check_cancelled,
                )
        self.assertEqual(
            sum(call.args[1].endswith("/status") for call in request.call_args_list),
            1,
        )


if __name__ == "__main__":
    unittest.main()