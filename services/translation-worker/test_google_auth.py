"""Service-account authentication tests using synthetic keys and mocked HTTP."""

import base64
import datetime
import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

import google_auth
import pipeline
import video_jobs


class GoogleAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Generated solely for these tests; no downloaded credential is used.
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.info = {
            "type": "service_account",
            "project_id": "test-project",
            "private_key_id": "synthetic-key",
            "private_key": private_key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            ).decode(),
            "client_email": "tts@test-project.iam.gserviceaccount.com",
            "token_uri": google_auth.TOKEN_URI,
        }

    def setUp(self):
        self.cache = patch.object(google_auth, "_credentials", None)
        self.cache.start()
        self.env = patch.dict(os.environ, {google_auth.SECRET_NAME: json.dumps(self.info)})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.cache.stop()

    def test_real_sdk_signs_scoped_jwt_and_caches_then_refreshes_expired_token(self):
        calls = []

        def token_endpoint(request):
            self.assertEqual(str(request.url), google_auth.TOKEN_URI)
            self.assertEqual(request.method, "POST")
            form = parse_qs(request.read().decode())
            self.assertEqual(form["grant_type"], ["urn:ietf:params:oauth:grant-type:jwt-bearer"])
            jwt = form["assertion"][0]
            claims = json.loads(base64.urlsafe_b64decode(jwt.split(".")[1] + "=="))
            self.assertEqual(claims["iss"], self.info["client_email"])
            self.assertEqual(claims["aud"], google_auth.TOKEN_URI)
            self.assertEqual(claims["scope"], google_auth.SCOPES[0])
            self.assertNotIn("PRIVATE KEY", request.read().decode())
            calls.append(request)
            return httpx.Response(200, json={"access_token": f"synthetic-token-{len(calls)}", "expires_in": 3600})

        with httpx.Client(transport=httpx.MockTransport(token_endpoint)) as client:
            headers = google_auth.gemini_headers(client)
            self.assertEqual(headers, {
                "Authorization": "Bearer synthetic-token-1", "X-Goog-User-Project": "test-project",
            })
            self.assertEqual(google_auth.gemini_headers(client), headers)
            self.assertEqual(len(calls), 1)
            google_auth._credentials.expiry = datetime.datetime(2020, 1, 1)
            self.assertEqual(google_auth.gemini_headers(client)["Authorization"], "Bearer synthetic-token-2")
            self.assertEqual(len(calls), 2)
            google_auth._credentials.expiry = (
                datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
                + datetime.timedelta(seconds=60)
            )
            self.assertEqual(google_auth.gemini_headers(client)["Authorization"], "Bearer synthetic-token-3")
            self.assertEqual(len(calls), 3)

    def test_concurrent_requests_exchange_only_one_token(self):
        calls = []

        def token_endpoint(request):
            calls.append(request)
            return httpx.Response(200, json={"access_token": "synthetic-token", "expires_in": 3600})

        with httpx.Client(transport=httpx.MockTransport(token_endpoint)) as client:
            with ThreadPoolExecutor(max_workers=6) as pool:
                results = list(pool.map(lambda _: google_auth.gemini_headers(client), range(12)))
        self.assertEqual(len(calls), 1)
        self.assertTrue(all(result == results[0] for result in results))

    def test_missing_or_malformed_secret_has_safe_error(self):
        for value in ("", "sensitive-invalid-json", '{"type":"authorized_user"}', '{"type":"service_account"}'):
            with self.subTest(value=value), patch.dict(os.environ, {google_auth.SECRET_NAME: value}):
                with self.assertRaises(RuntimeError) as raised:
                    google_auth.gemini_headers(None)
                self.assertIn(google_auth.SECRET_NAME, str(raised.exception))
                self.assertNotIn("sensitive-invalid-json", str(raised.exception))

    def test_external_token_endpoint_and_universe_rejected_without_request(self):
        for field, value in (("token_uri", "https://untrusted.invalid/token"), ("universe_domain", "untrusted.invalid")):
            info = {**self.info, field: value}
            with (
                self.subTest(field=field),
                patch.dict(os.environ, {google_auth.SECRET_NAME: json.dumps(info)}),
                patch.object(google_auth.service_account.Credentials, "from_service_account_info") as create,
            ):
                with self.assertRaises(RuntimeError):
                    google_auth.gemini_headers(None)
                create.assert_not_called()

    def test_revoked_key_refresh_error_never_exposes_provider_details(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(400, json={
            "error": "invalid_grant", "error_description": "sensitive-token-and-assertion",
        }))) as client:
            with self.assertRaises(RuntimeError) as raised:
                google_auth.gemini_headers(client)
        self.assertIn("authentication failed", str(raised.exception))
        self.assertNotIn("sensitive-token-and-assertion", str(raised.exception))

    def test_cancellation_after_token_exchange_prevents_synthesis(self):
        cancelled = threading.Event()
        calls = []

        def check():
            if cancelled.is_set():
                raise video_jobs.JobCancelled()

        def token_endpoint(request):
            calls.append(str(request.url))
            cancelled.set()
            return httpx.Response(200, json={"access_token": "synthetic-token", "expires_in": 3600})

        with httpx.Client(transport=httpx.MockTransport(token_endpoint)) as client:
            with patch.object(pipeline, "HTTP", client):
                with self.assertRaises(video_jobs.JobCancelled):
                    pipeline.synthesize_speech(
                        "नमस्ते", "hi-IN", "speaker", "female",
                        Path("/unused/test"), check_cancelled=check,
                    )
        self.assertEqual(calls, [google_auth.TOKEN_URI])

    def test_missing_service_account_does_not_use_legacy_key_for_gemini(self):
        with (
            patch.dict(os.environ, {google_auth.SECRET_NAME: ""}),
            patch.object(pipeline, "GOOGLE_KEY", "synthetic-legacy-key"),
            patch.object(pipeline.HTTP, "request") as request,
        ):
            with self.assertRaisesRegex(RuntimeError, google_auth.SECRET_NAME):
                pipeline.synthesize_speech("नमस्ते", "hi-IN", "speaker", "female", Path("/unused/test"))
        request.assert_not_called()


if __name__ == "__main__":
    unittest.main()