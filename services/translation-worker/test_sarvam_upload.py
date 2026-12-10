"""Transport-level Sarvam storage contract tests (no external requests)."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import pipeline
import sarvam_batch


class SarvamUploadTests(unittest.TestCase):
    def test_storage_specific_headers_and_retry_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "speech.wav"
            audio = b"RIFF" + b"\x01\x02" * 600_000
            path.write_bytes(audio)
            for storage in ("Azure", "Azure_V1", "Google", "Local"):
                with self.subTest(storage=storage):
                    uploads = []

                    def handle(request):
                        if request.url.path.endswith("/job/v1"):
                            payload = json.loads(request.read())
                            self.assertEqual(payload["job_parameters"]["model"], "saaras:v3")
                            return httpx.Response(202, json={"job_id": "job-1", "storage_container_type": storage})
                        if request.url.path.endswith("/upload-files"):
                            return httpx.Response(200, json={
                                "storage_container_type": storage,
                                "upload_urls": {"audio.wav": {"file_url": "https://storage.invalid/audio.wav?sig=private"}},
                            })
                        if request.method == "PUT":
                            if storage.startswith("Azure"):
                                self.assertEqual(request.headers.get("x-ms-blob-type"), "BlockBlob")
                            else:
                                self.assertNotIn("x-ms-blob-type", request.headers)
                            self.assertEqual(request.headers["content-type"], "audio/wav")
                            self.assertEqual(int(request.headers["content-length"]), len(audio))
                            self.assertNotIn("api-subscription-key", request.headers)
                            uploads.append(request.read())
                            return httpx.Response(503 if len(uploads) == 1 else 201)
                        if request.url.path.endswith("/start"):
                            return httpx.Response(202, json={})
                        if request.url.path.endswith("/status"):
                            return httpx.Response(200, json={
                                "job_state": "Completed",
                                "job_details": [{"state": "Success", "outputs": [{"file_name": "0.json"}]}],
                            })
                        if request.url.path.endswith("/download-files"):
                            return httpx.Response(200, json={"download_urls": {
                                "0.json": {"file_url": "https://storage.invalid/0.json?sig=private"},
                            }})
                        self.assertNotIn("api-subscription-key", request.headers)
                        return httpx.Response(200, json={"transcript": "hello"})

                    with (
                        httpx.Client(transport=httpx.MockTransport(handle)) as client,
                        patch.object(pipeline, "HTTP", client),
                        patch.object(pipeline, "_audio_duration", return_value=31),
                        patch.object(pipeline, "_sleep_with_cancellation"),
                    ):
                        utterances = sarvam_batch.transcribe_batch(
                            path, language_code="unknown", model="saaras:v3", api_key="test-key",
                            request=pipeline._request, sleep_with_cancellation=pipeline._sleep_with_cancellation,
                        )
                    self.assertEqual(uploads, [audio, audio])
                    self.assertEqual(utterances[0].text, "hello")


if __name__ == "__main__":
    unittest.main()