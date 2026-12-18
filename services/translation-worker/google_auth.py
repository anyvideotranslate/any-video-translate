"""Service-account OAuth for Gemini TTS; credentials stay in memory only."""

import json
import os
import re
import threading
from types import SimpleNamespace

import httpx
import google.auth
from google.auth.exceptions import GoogleAuthError, TransportError
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2 import service_account

SECRET_NAME = "GOOGLE_SERVICE_ACCOUNT_JSON"
TOKEN_URI = "https://oauth2.googleapis.com/token"
SCOPES = ("https://www.googleapis.com/auth/cloud-platform",)
_credentials = None
_project_id: str | None = None
_is_adc = False
_lock = threading.Lock()


def _check(callback):
    if callback is not None:
        callback()


def _use_adc() -> bool:
    return bool(os.getenv("K_SERVICE") or os.getenv("GOOGLE_USE_ADC", "").lower() in ("1", "true", "yes"))


def _load_credentials():
    raw = os.getenv(SECRET_NAME, "")
    if not raw:
        if _use_adc():
            try:
                creds, project = google.auth.default(scopes=SCOPES)
                project = os.getenv("GOOGLE_CLOUD_PROJECT") or os.getenv("GCP_PROJECT_ID") or project
                if not project:
                    raise ValueError("Missing GCP project ID for Application Default Credentials.")
                return creds, project, True
            except Exception:
                raise RuntimeError(
                    "Google Application Default Credentials failed on Cloud Run. "
                    "Verify the Cloud Run service account has Vertex AI User access (roles/aiplatform.user)."
                ) from None
        raise RuntimeError(
            f"Gemini TTS requires {SECRET_NAME}: add the downloaded Google service-account JSON "
            "through Secrets, with Vertex AI User access in its Google Cloud project."
        )
    try:
        info = json.loads(raw)
        if not isinstance(info, dict) or info.get("type") != "service_account":
            raise ValueError()
        project = info.get("project_id")
        if not isinstance(project, str) or not re.fullmatch(r"[a-z][a-z0-9-]{4,61}[a-z0-9]", project):
            raise ValueError()
        if info.get("token_uri") != TOKEN_URI or info.get("universe_domain", "googleapis.com") != "googleapis.com":
            raise ValueError()
        return service_account.Credentials.from_service_account_info(info, scopes=SCOPES), project, False
    except Exception:
        # JSON/PEM parsing errors can contain secret input. Never expose them.
        raise RuntimeError(
            f"{SECRET_NAME} is invalid. Use the complete downloaded Google service-account "
            "JSON, including its private key, project_id and Google token_uri."
        ) from None


class _TokenRequest:
    """google-auth transport adapter using the existing HTTP client."""

    def __init__(self, client, check_cancelled):
        self.client = client
        self.check_cancelled = check_cancelled

    def __call__(self, url, method="GET", body=None, headers=None, timeout=120, **kwargs):
        # Credentials must never redirect a signed assertion to another host.
        if url != TOKEN_URI:
            raise TransportError("Unsupported Google OAuth token endpoint.")
        _check(self.check_cancelled)
        try:
            response = self.client.request(
                method, url, content=body, headers=headers, timeout=min(float(timeout), 30),
            )
        except httpx.HTTPError:
            raise TransportError("Could not contact Google OAuth.") from None
        _check(self.check_cancelled)
        return SimpleNamespace(status=response.status_code, data=response.content, headers=response.headers)


def gemini_headers(http_client, check_cancelled=None) -> dict[str, str]:
    """Refresh expired/near-expiry tokens once, safely across concurrent callers."""
    global _credentials, _project_id, _is_adc
    _check(check_cancelled)
    with _lock:
        _check(check_cancelled)
        if _credentials is None:
            _credentials, _project_id, _is_adc = _load_credentials()
        if not _credentials.valid:
            try:
                transport = GoogleAuthRequest() if _is_adc else _TokenRequest(http_client, check_cancelled)
                _credentials.refresh(transport)
            except GoogleAuthError:
                raise RuntimeError(
                    "Google service-account authentication failed. Check that the JSON key "
                    "is active and its service account has Vertex AI User access. "
                    "No API-key fallback was attempted."
                ) from None
        _check(check_cancelled)
        if not isinstance(_credentials.token, str) or not _credentials.token:
            raise RuntimeError("Google service-account authentication returned no access token.")
        project = _project_id or getattr(_credentials, "project_id", "")
        return {
            "Authorization": f"Bearer {_credentials.token}",
            "X-Goog-User-Project": project,
        }