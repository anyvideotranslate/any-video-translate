"""Kannada -> Assamese subtitles and safe provider TLS regression checks."""
import ssl
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import httpx
import pipeline
import sarvam_batch
from subtitles import write_captions
from translation_policy import quote
from translation_v2 import SourceLine, first_words, response_reason


class IndianPreviewRegressionTests(unittest.TestCase):
    def test_provider_client_uses_verified_system_trust(self):
        context = ssl.create_default_context()
        with patch("ssl.create_default_context", return_value=context) as create:
            with pipeline.BoundedHTTPClient() as client:
                self.assertIs(client._transport._pool._ssl_context, context)
                self.assertTrue(context.check_hostname)
                self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            create.assert_called_once_with()

    def test_sarvam_transport_failure_retains_safe_tls_category(self):
        error = httpx.ConnectError(
            "[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed https://private.invalid/?signature=secret")
        with self.assertRaisesRegex(RuntimeError, r"job creation request failed \(TLS certificate verification\)") as caught:
            sarvam_batch._provider_request(
                Mock(side_effect=error), "POST", "https://private.invalid",
                check_cancelled=None, step="job creation")
        self.assertNotIn("private", str(caught.exception))
        self.assertNotIn("signature", str(caught.exception))

    def test_kannada_to_assamese_subtitles_preserve_shared_script_and_exports(self):
        # Assamese legitimately shares Bengali letters. It must not be rejected
        # as Bengali, require a voice, or lose a compact but complete reply.
        source = SourceLine("fixture", 0, 2, "ಖಂಡಿತ ಇಲ್ಲ.", "0", "unknown", "fixture", "punctuation")
        text = "নিশ্চয় নহয়।"
        response = {"line_id": source.id, "source_first_words": first_words(source.text),
                    "translation": text, "delivery_note": ""}
        self.assertEqual(response_reason(source, response, 1, "Assamese"), "")
        pipeline._validate_translation_text(text, "as-IN")
        cost = quote(53, "kn", "as-IN", True, True)
        self.assertTrue(cost["subtitles_only"])
        self.assertEqual(cost["multiplier"], .5)
        self.assertIsNone(cost["voice_provider"])
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            write_captions(directory, [{"start": 0, "end": 2, "text": text, "speaker": "0"}],
                           "as-IN", True)
            self.assertIn(text, (directory / "subtitles.srt").read_text(encoding="utf-8"))
            self.assertIn(text, (directory / "captions.vtt").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
