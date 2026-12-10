"""Tests for automatic gpt-6.1-terra Fast -> Standard -> gemini-3.8-flash fallback."""
import json
import unittest
from unittest.mock import patch

import httpx

import pipeline as p
import translation_v2_client as client
from provider_admission import OPENAI_BUDGET


def _openai_ok(content_dict):
    return httpx.Response(
        200,
        json={
            "choices": [{"finish_reason": "stop", "message": {"content": json.dumps(content_dict)}}],
            "usage": {"total_tokens": 120},
        },
        request=httpx.Request("POST", "https://api.openai.com/v1/chat/completions"),
    )


def _gemini_ok(content_dict):
    return httpx.Response(
        200,
        json={
            "candidates": [{
                "finishReason": "STOP",
                "content": {"parts": [{"text": json.dumps(content_dict)}]},
            }],
        },
        request=httpx.Request("POST", "https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/gemini-3.8-flash:generateContent"),
    )


def _openai_err(status):
    return httpx.Response(
        status,
        json={"error": {"message": f"status {status}"}},
        request=httpx.Request("POST", "https://api.openai.com/v1/chat/completions"),
    )


class FallbackChainTests(unittest.TestCase):
    def _sample_payload(self):
        return {
            "target_language": "Hindi",
            "target_line": {
                "id": "line_0",
                "speaker": "0",
                "detected_gender": "female",
                "source_first_words": ["Hello", "world"],
                "text": "Hello world",
            },
            "context_before": [],
            "context_after": [],
        }

    def test_terra_fast_falls_back_to_terra_standard(self):
        calls = []
        ok_body = {"line_id": 1, "source_first_words": ["Hello", "world"], "translation": "नमस्ते दुनिया", "delivery_note": ""}

        def fake_req(method, url, **kwargs):
            calls.append((url, kwargs.get("json", {})))
            if len(calls) == 1:
                return _openai_err(429)
            return _openai_ok(ok_body)

        with (
            patch.object(p.HTTP, "request", side_effect=fake_req),
            patch.object(client, "_pace_openai"),
            patch.object(client, "_cooldown_openai"),
            patch.object(OPENAI_BUDGET, "admit", return_value="r"),
            patch.object(OPENAI_BUDGET, "reconcile"),
        ):
            res = client.request_line("gpt-6.1-terra", self._sample_payload(), lambda: None)

        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][1].get("service_tier"), "priority")
        self.assertEqual(calls[0][1].get("reasoning_effort"), "none")
        self.assertNotIn("service_tier", calls[1][1])
        self.assertEqual(res["line_id"], "line_0")
        self.assertEqual(res["translation"], "नमस्ते दुनिया")

    def test_terra_fast_and_standard_fall_back_to_gemini_3_8_flash(self):
        calls = []
        ok_body = {"line_id": 1, "source_first_words": ["Hello", "world"], "translation": "नमस्ते दुनिया", "delivery_note": ""}

        def fake_req(method, url, **kwargs):
            calls.append((url, kwargs.get("json", {})))
            if len(calls) <= 2:
                return _openai_err(503)
            return _gemini_ok(ok_body)

        with (
            patch.object(p.HTTP, "request", side_effect=fake_req),
            patch.object(client, "_pace_openai"),
            patch.object(client, "_cooldown_openai"),
            patch.object(OPENAI_BUDGET, "admit", return_value="r"),
            patch("google_auth.gemini_headers", return_value={"Authorization": "Bearer tok", "X-Goog-User-Project": "proj"}),
        ):
            res = client.request_line("gpt-6.1-terra", self._sample_payload(), lambda: None)

        self.assertEqual(len(calls), 3)
        self.assertIn("openai.com", calls[0][0])
        self.assertEqual(calls[0][1].get("service_tier"), "priority")
        self.assertIn("openai.com", calls[1][0])
        self.assertNotIn("service_tier", calls[1][1])
        self.assertIn("gemini-3.8-flash:generateContent", calls[2][0])
        self.assertEqual(res["line_id"], "line_0")
        self.assertEqual(res["translation"], "नमस्ते दुनिया")


if __name__ == "__main__":
    unittest.main()
