"""Private provider diagnostics and bounded, cancellation-aware transport retries."""
import hashlib
import hmac
import logging
import os
import re
import time
from urllib.parse import urlparse

import httpx

log = logging.getLogger(__name__)
PROVIDERS = {
    "api.spitch.app": "spitch", "api.openai.com": "openai",
    "api.groq.com": "groq", "api.deepgram.com": "deepgram",
    "api.sarvam.ai": "sarvam",
}


def provider_name(url):
    host = urlparse(str(url)).hostname or ""
    return PROVIDERS.get(host, "google" if host.endswith(".googleapis.com") else
                         "intron" if "intron" in host else None)


def sanitize(text):
    text = re.sub(r"(?i)(bearer\s+|api[_ -]?key[=: ]+)[^\s,;]+", r"\1[redacted]", str(text))
    text = re.sub(r"(?i)([?&](?:key|api_key|token|access_token)=)[^&\s'\"]+", r"\1[redacted]", text)
    return re.sub(r"\b(?:sk-|dg_|gsk_|AIza)[A-Za-z0-9_-]{12,}", "[redacted]", text)[:1200]


def error_detail(response):
    """Keep error fields only: never request headers, audio or transcripts."""
    try:
        body = response.json()
        if isinstance(body, dict):
            body = body.get("error", body)
            if isinstance(body, dict):
                text = " ".join(str(body[k]) for k in ("code", "type", "message", "detail", "description")
                                if isinstance(body.get(k), (str, int)))
            else:
                text = str(body)
        else:
            text = ""
    except (ValueError, TypeError):
        text = ""
    return sanitize(text)[:1000] or f"HTTP {response.status_code}; provider supplied no structured error detail"


def hard_quota(detail):
    return bool(re.search(r"(?i)insufficient[_ ](?:quota|credit|balance)|quota[_ ]exhaust"
                          r"|billing[_ ]hard[_ ]limit|credit[s]? (?:exhausted|depleted)"
                          r"|out of credits|payment required", detail))


def report(response):
    provider = provider_name(response.request.url)
    if not provider or response.status_code < 400:
        return
    detail = error_detail(response)
    if provider == "google" and response.status_code == 429:
        from speech_rate_limits import quota_cannot_recover_by_waiting
        if quota_cannot_recover_by_waiting(response):
            detail = "quota exhausted: " + detail
    log.error("Provider failure provider=%s status=%s detail=%s", provider, response.status_code, detail)
    if response.status_code not in (401, 402, 403) and not hard_quota(detail):
        return
    secret = os.getenv("SESSION_SECRET")
    if not secret:
        log.error("Owner provider alert could not be delivered: internal gateway unavailable")
        return
    from provider_admission import JOB_KEY
    try:
        api_base = (os.getenv("API_SERVER_URL") or f"http://127.0.0.1:{os.getenv('API_SERVER_PORT', '8080')}").rstrip("/")
        response = httpx.post(
            f"{api_base}/api/internal/billing/provider-error",
            headers={"x-translation-proxy-auth": hmac.new(
                secret.encode(), b"any-video-translate-internal-gateway-v1", hashlib.sha256).hexdigest()},
            json={"provider": provider, "status": response.status_code, "detail": detail,
                  "jobId": JOB_KEY.get()},
            timeout=5,
        )
        response.raise_for_status()
    except Exception:
        log.exception("Owner provider alert delivery failed")


class ProviderClient(httpx.Client):
    """Four attempts for transient failures; no retry for auth/billing failures."""
    def __init__(self, *args, max_attempts=4, **kwargs):
        super().__init__(*args, **kwargs)
        self.max_attempts = max_attempts

    def request(self, method, url, **kwargs):
        for attempt in range(self.max_attempts):
            try:
                response = super().request(method, url, **kwargs)
            except (httpx.TimeoutException, httpx.NetworkError):
                if attempt == self.max_attempts - 1:
                    raise
            else:
                report(response)
                permanent = response.status_code in (401, 402, 403) or hard_quota(error_detail(response)) if response.is_error else False
                if permanent or response.status_code != 429 and response.status_code < 500 or attempt == self.max_attempts - 1:
                    return response
                response.close()
            delay = 2 ** attempt
            if "response" in locals() and response.status_code == 429:
                try:
                    delay = min(30, max(delay, float(response.headers.get("retry-after", delay))))
                except ValueError:
                    pass
            # Pipeline checks its cancellation flag at every pause.
            for _ in range(int(delay * 4)):
                from provider_admission import JOB_KEY
                if JOB_KEY.get():
                    from video_jobs import JOBS, _check_cancelled
                    job = JOBS.get(JOB_KEY.get())
                    if job:
                        _check_cancelled(job)
                time.sleep(0.25)
