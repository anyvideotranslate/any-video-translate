import os
import unittest
from unittest.mock import patch
import httpx
from provider_failures import ProviderClient, report, hard_quota, error_detail


class ProviderFailureTests(unittest.TestCase):
    def test_auth_and_billing_errors_are_never_retried(self):
        for status in (401, 402, 403):
            calls = []
            def handle(request):
                calls.append(request)
                return httpx.Response(status, json={"error": {"message": "Insufficient credit"}})
            with ProviderClient(transport=httpx.MockTransport(handle)) as client, \
                    patch("provider_failures.report") as observed:
                response = client.post("https://api.spitch.app/v1/speech", json={"text": "fixture"})
            self.assertEqual(response.status_code, status)
            self.assertEqual(len(calls), 1)
            observed.assert_called_once()

    def test_temporary_errors_and_timeout_backoff_before_success(self):
        attempts = []
        def handle(request):
            attempts.append(request)
            if len(attempts) == 1:
                raise httpx.ReadTimeout("fixture", request=request)
            return httpx.Response({2: 502, 3: 429, 4: 200}[len(attempts)], json={})
        with ProviderClient(transport=httpx.MockTransport(handle)) as client, \
                patch("provider_failures.report"), patch("provider_failures.time.sleep") as sleep:
            self.assertEqual(client.post("https://api.spitch.app/v1/speech", json={}).status_code, 200)
        self.assertEqual(len(attempts), 4)
        self.assertGreater(sleep.call_count, 0)

    def test_persistent_temporary_failure_has_four_attempt_limit(self):
        attempts = []
        def handle(request):
            attempts.append(request)
            return httpx.Response(503, json={})
        with ProviderClient(transport=httpx.MockTransport(handle)) as client, \
                patch("provider_failures.report"), patch("provider_failures.time.sleep"):
            self.assertEqual(client.get("https://api.spitch.app/v1/speech").status_code, 503)
        self.assertEqual(len(attempts), 4)

    def test_private_billing_alert_preserves_error_not_credentials(self):
        response = httpx.Response(402, request=httpx.Request("POST", "https://api.spitch.app/v1/speech"),
            json={"error": {"code": "insufficient_credit", "message": "Out of credits"}})
        with patch.dict(os.environ, {"SESSION_SECRET": "fixture-only"}), \
                patch("provider_failures.httpx.post") as post:
            post.return_value = httpx.Response(200, request=httpx.Request("POST", "http://fixture"))
            report(response)
        body = post.call_args.kwargs["json"]
        self.assertEqual(body["provider"], "spitch")
        self.assertEqual(body["status"], 402)
        self.assertIn("Out of credits", body["detail"])
        self.assertNotIn("fixture-only", str(body))
        self.assertTrue(hard_quota(body["detail"]))

    def test_error_fields_redact_keys(self):
        response = httpx.Response(401, json={"error": {"message": "api_key=privatevalue is invalid"}})
        self.assertNotIn("privatevalue", error_detail(response))
