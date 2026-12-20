"""Spitch REST adapter with shared admission and cancellation-aware retries."""
import hashlib
import hmac
import io
import math
import os
import uuid
import wave
import subprocess

import httpx
from speech_rate_limits import SpeechServiceError, retry_delay

BASE = "https://api.spitch.app/v1"
from provider_failures import ProviderClient, error_detail, hard_quota
# The outer loop owns retries so every attempt reacquires the shared budget.
CLIENT = ProviderClient(timeout=httpx.Timeout(180, connect=20), max_attempts=1)


def gateway(action, payload):
    secret = os.getenv("SESSION_SECRET", "")
    if not secret:
        raise SpeechServiceError("The shared Spitch rate-limit gateway is not configured.")
    auth = hmac.new(secret.encode(), b"any-video-translate-internal-gateway-v1", hashlib.sha256).hexdigest()
    api_base = (os.getenv("API_SERVER_URL") or f"http://127.0.0.1:{os.getenv('API_SERVER_PORT', '8080')}").rstrip("/")
    response = CLIENT.post(
        f"{api_base}/api/internal/billing/spitch/{action}",
        headers={"x-translation-proxy-auth": auth}, json=payload,
    )
    response.raise_for_status()
    return response.json()


def request(endpoint, *, sleep, check, kind="text", seconds=0, **kwargs):
    key = os.getenv("SPITCH_API_KEY", "")
    if not key:
        raise SpeechServiceError("Spitch is not configured. Contact the service administrator.")
    attempts = 0
    while True:
        check()
        ticket = uuid.uuid4().hex
        while True:
            check()
            grant = gateway("acquire", {"requestId": ticket, "kind": kind, "seconds": seconds})
            if grant.get("granted"):
                break
            sleep(max(0.1, float(grant.get("waitSeconds", 1))))
        response = None
        try:
            check()
            response = CLIENT.post(f"{BASE}/{endpoint}", headers={"Authorization": f"Bearer {key}"}, **kwargs)
            check()
            if response.status_code == 429 and not hard_quota(error_detail(response)):
                # Temporary rate limits wait on the shared budget, rather than
                # failing a user's otherwise valid translation.
                delay = retry_delay(response, attempts)
                gateway("defer", {"seconds": delay})
                attempts += 1
            elif response.status_code >= 500 and attempts < 3:
                attempts += 1
            else:
                if not response.is_success:
                    raise SpeechServiceError(f"Spitch returned HTTP {response.status_code}: {error_detail(response)}")
                return response
        except (httpx.TimeoutException, httpx.NetworkError):
            if attempts >= 3:
                raise
            attempts += 1
        finally:
            # A call in flight is never cancelled to make room for another job.
            gateway("release", {"requestId": ticket})
        check()
        sleep(retry_delay(response, attempts) if response is not None and response.status_code == 429 else 2 ** min(attempts, 3))


def text_request(endpoint, payload, *, sleep, check):
    result = request(endpoint, json=payload, sleep=sleep, check=check).json()
    text = result.get("text")
    if not isinstance(text, str) or not text.strip():
        raise SpeechServiceError("Spitch returned no usable text. This step did not complete.")
    return text.strip()


def synthesize(text, language, voice, *, sleep, check):
    # Reserve the whole 180-second voice budget: duration is unknown until the
    # response arrives. Conservative Tier 1 pacing is intentional, not an estimate.
    response = request("speech", json={"text": text, "language": language, "voice": voice,
                       "format": "wav", "speed": 1.0}, kind="voice", seconds=180, sleep=sleep, check=check)
    content = response.content
    try:
        if content[:4] not in {b"RIFF", b"RF64"} or content[8:12] != b"WAVE":
            raise ValueError("not WAV")
        # Provider WAVs can use floating-point PCM or streaming length sentinels.
        # Decode actual frames instead of trusting a RIFF declared frame count.
        decoded = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", "pipe:0", "-t", "181", "-ac", "1", "-ar", "24000",
             "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"],
            input=content, capture_output=True, check=True, timeout=120,
        ).stdout
        duration = len(decoded) / (24000 * 2)
        if not math.isfinite(duration) or duration <= 0 or duration > 180:
            raise ValueError("invalid duration")
        output = io.BytesIO()
        with wave.open(output, "wb") as audio:
            audio.setnchannels(1)
            audio.setsampwidth(2)
            audio.setframerate(24000)
            audio.writeframes(decoded)
        content = output.getvalue()
    except (wave.Error, EOFError, ValueError, ZeroDivisionError, subprocess.SubprocessError):
        raise SpeechServiceError("Spitch returned invalid or overlong voice audio.") from None
    return content
