"""Unit tests for Cloud Run GCS storage adapter and keyless ADC authentication."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

import gcs_storage
import google_auth
import job_storage


class GcsStorageTests(unittest.TestCase):
    def test_gcs_object_client_implements_storage_contract(self):
        fake_blob = MagicMock()
        fake_blob.download_as_text.return_value = '{"ok": true}'
        fake_bucket = MagicMock()
        fake_bucket.blob.return_value = fake_blob
        fake_sdk = MagicMock()
        fake_sdk.bucket.return_value = fake_bucket
        fake_sdk.list_blobs.return_value = [SimpleNamespace(name="avt-jobs/staging/abc/state.json")]

        client = gcs_storage.GcsObjectClient("avt-media-staging", client=fake_sdk)
        self.assertEqual([o.name for o in client.list("avt-jobs/staging/")], ["avt-jobs/staging/abc/state.json"])
        client.upload_from_text("k.json", '{"a":1}')
        fake_blob.upload_from_string.assert_called_once()
        self.assertEqual(client.download_as_text("k.json"), '{"ok": true}')
        client.upload_from_filename("k.mp4", "/tmp/x.mp4")
        fake_blob.upload_from_filename.assert_called_once_with("/tmp/x.mp4")
        client.download_to_filename("k.mp4", "/tmp/y.mp4")
        fake_blob.download_to_filename.assert_called_once_with("/tmp/y.mp4")

        not_found = type("NotFound", (Exception,), {"code": 404})()
        fake_blob.delete.side_effect = not_found
        client.delete("missing.mp4", ignore_not_found=True)  # must not raise

    def test_job_storage_selects_gcs_media_bucket_when_configured(self):
        sentinel = MagicMock()
        with (
            patch.dict(os.environ, {"GCS_MEDIA_BUCKET": "avt-media-staging"}, clear=False),
            patch("gcs_storage.GcsObjectClient", return_value=sentinel) as ctor,
        ):
            store = job_storage.JobStorage(namespace="staging")
        ctor.assert_called_once_with("avt-media-staging")
        self.assertIs(store.client, sentinel)

    def test_google_auth_uses_adc_on_cloud_run_without_json_secret(self):
        fake_creds = MagicMock()
        fake_creds.valid = False
        fake_creds.token = "adc-access-token"

        def do_refresh(_transport):
            fake_creds.valid = True

        fake_creds.refresh.side_effect = do_refresh

        with (
            patch.dict(
                os.environ,
                {"GOOGLE_SERVICE_ACCOUNT_JSON": "", "K_SERVICE": "avt-worker-staging", "GOOGLE_CLOUD_PROJECT": "any-video-translator"},
                clear=False,
            ),
            patch.object(google_auth, "_credentials", None),
            patch.object(google_auth, "_project_id", None),
            patch.object(google_auth, "_is_adc", False),
            patch("google_auth.google.auth.default", return_value=(fake_creds, "any-video-translator")) as adc_default,
        ):
            headers = google_auth.gemini_headers(None)
        adc_default.assert_called_once()
        self.assertEqual(headers, {
            "Authorization": "Bearer adc-access-token",
            "X-Goog-User-Project": "any-video-translator",
        })


if __name__ == "__main__":
    unittest.main()
