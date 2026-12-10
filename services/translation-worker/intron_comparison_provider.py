"""Private comparison client only. Never imported by the live provider router."""
import ipaddress
import base64
import json
import math
import os
from pathlib import Path
import socket
import sqlite3
import threading
import time
import uuid
from urllib.parse import urljoin, urlparse, urlunparse

import httpx

intron_enabled_for_live = False
BASE = "https://infer.voice.intron.io"
ACCENTS = {"yo": "yoruba", "ha": "hausa", "ig": "igbo"}


def inline_audio(value):
    """Accept explicit audio data URIs or recognizable base64 WAVs, never HTML."""
    if not isinstance(value, str):
        return None
    if value.startswith("data:audio/") and ";base64," in value:
        payload = value.split(";base64,", 1)[1]
    elif value.startswith(("UklGR", "UkY2NA")):
        payload = value
    else:
        return None
    if len(payload) > 96 * 1024 * 1024:
        raise RuntimeError("Intron inline audio exceeded the private comparison size limit.")
    try:
        return base64.b64decode(payload, validate=True)
    except ValueError:
        raise RuntimeError("Intron returned invalid inline audio.") from None


def audio_url(value):
    """Resolve provider-relative paths and upgrade HTTP without sending credentials."""
    if not isinstance(value, str) or not value.strip():
        raise RuntimeError("Intron returned no usable audio download location.")
    url = urljoin(BASE + "/", value)
    parsed = urlparse(url)
    if parsed.scheme == "http":
        parsed = parsed._replace(scheme="https")
        url = urlunparse(parsed)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise RuntimeError("Intron returned an unsafe audio download URL.")
    return url


class IntronComparison:
    def __init__(self, ledger):
        key = os.environ.get("INTRON_API_KEY")
        if not key:
            raise RuntimeError("The configured Intron credential is unavailable.")
        from provider_failures import report
        self.client = httpx.Client(event_hooks={"response": [lambda response: (response.read(), report(response))]},
                                  headers={"Authorization": f"Bearer {key}"},
                                   timeout=httpx.Timeout(150, connect=20))
        self.ledger = Path(ledger)
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        self.receipts = self.ledger.parent / "receipts"
        self.receipts.mkdir(exist_ok=True)
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(3)
        self.next_request = 0
        with self.db() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS usage(
                id TEXT PRIMARY KEY, kind TEXT, seconds REAL, status TEXT, created REAL)""")

    def db(self):
        return sqlite3.connect(self.ledger, timeout=30)

    def usage(self):
        with self.db() as db:
            seconds, unknown = db.execute(
                "SELECT COALESCE(SUM(seconds),0),SUM(CASE WHEN seconds IS NULL THEN 1 ELSE 0 END) FROM usage"
            ).fetchone()
        return {"minutes": seconds / 60, "unknown_requests": unknown or 0,
                "warning_at_45": seconds >= 45 * 60,
                "scope": "Recorded private comparisons only; account-wide free balance not verified."}

    def record(self, identifier, kind, seconds, status):
        with self.db() as db:
            db.execute("INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?)",
                       (identifier, kind, seconds, status, time.time()))
        if self.usage()["warning_at_45"]:
            print("WARNING: recorded Intron usage reached 45 minutes.", flush=True)

    def request(self, method, path, **kwargs):
        with self.slots:
            with self.lock:
                wait = max(0, self.next_request - time.monotonic())
                self.next_request = max(time.monotonic(), self.next_request) + 2.1
            time.sleep(wait)
            while True:
                response = self.client.request(method, BASE + path, **kwargs)
                if response.status_code != 429:
                    return response
                try:
                    delay = max(2.1, float(response.headers.get("retry-after", "60")))
                except ValueError:
                    delay = 60
                time.sleep(delay)

    def submit(self, path, kind, known_seconds=None, **kwargs):
        if self.usage()["minutes"] >= 60:
            raise RuntimeError("Recorded Intron hour exhausted; no additional speech call made.")
        identifier = uuid.uuid4().hex
        self.record(identifier, kind, None, "submitted")
        response = self.request("POST", path, **kwargs)
        if response.status_code not in (200, 503):
            self.record(identifier, kind, 0 if response.status_code in (400, 401, 403, 429)
                        else None, f"http_{response.status_code}")
            raise RuntimeError(f"Intron {kind} returned HTTP {response.status_code}; batch stopped.")
        data = response.json().get("data", {})
        self.receipt(identifier, data)
        token = data.get("text_id" if kind == "tts" else "file_id")
        deadline = time.monotonic() + 600
        while data.get("processing_status") not in ("TTS_TEXT_AUDIO_GENERATED", "FILE_TRANSCRIBED"):
            if "FAILED" in str(data.get("processing_status")) or not token:
                raise RuntimeError(f"Intron {kind} did not return a completed result or recovery ID.")
            if time.monotonic() >= deadline:
                raise RuntimeError(f"Intron {kind} recovery timed out; no resubmission made.")
            time.sleep(3)
            result = self.request("GET", f"/{'tts' if kind == 'tts' else 'file'}/v1/status/{token}")
            result.raise_for_status()
            data = result.json().get("data", {})
            self.receipt(identifier, data)
        seconds = data.get("audio_duration_in_seconds" if kind == "tts"
                           else "processed_audio_duration_in_seconds", known_seconds)
        if seconds is not None and (not math.isfinite(float(seconds)) or float(seconds) <= 0):
            raise RuntimeError("Intron returned invalid audio duration.")
        self.record(identifier, kind, float(seconds) if seconds is not None else None, "completed")
        return identifier, data

    def receipt(self, identifier, data):
        # Job IDs enable free status recovery. Do not persist signed download
        # URLs, their queries, or any API credential.
        location = data.get("audio_path") or data.get("audio_url") or data.get("audio_file_path")
        parsed = urlparse(location) if isinstance(location, str) else None
        receipt = self.receipts / f"{identifier}.json"
        prior = json.loads(receipt.read_text()) if receipt.exists() else {}
        metadata = {"response_fields": sorted(data), "text_id": data.get("text_id") or prior.get("text_id"),
                    "file_id": data.get("file_id") or prior.get("file_id"), "processing_status": data.get("processing_status"),
                    "location_type": type(location).__name__,
                    "location_scheme": parsed.scheme if parsed else None,
                    "location_host": parsed.hostname if parsed else None}
        receipt.write_text(json.dumps(metadata, indent=2))

    def tts(self, text, lang, gender, path):
        if lang not in ACCENTS or not text.strip() or len(text) > 4096:
            raise ValueError("Invalid private Intron TTS input.")
        identifier, data = self.submit("/tts/v1/generate", "tts", json={
            "text": text, "voice_language": lang, "voice_accent": ACCENTS[lang],
            "voice_gender": gender, "output_audio_format": "wav"})
        location = data.get("audio_path") or data.get("audio_url") or data.get("audio_file_path")
        content = inline_audio(location)
        if content is None:
            url = audio_url(location)
            parsed = urlparse(url)
            addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)
            if any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
                raise RuntimeError("Intron audio download resolved to a nonpublic address.")
            # Never forward the API credential to the returned storage URL.
            response = httpx.get(url, timeout=120, follow_redirects=False)
            response.raise_for_status()
            content = response.content
        Path(path).write_bytes(content)
        from video_jobs import _probe_duration
        duration = _probe_duration(path)
        if duration is None or duration <= 0:
            raise RuntimeError("Intron output could not be decoded.")
        self.record(identifier, "tts", duration, "completed")
        return Path(path)

    def stt(self, path, lang, duration):
        if lang not in ACCENTS or duration > 120:
            raise ValueError("Invalid private Intron STT input.")
        with open(path, "rb") as audio:
            _, data = self.submit("/file/v1/upload/sync", "stt", duration, data={
                "audio_file_name": Path(path).name, "use_language_asr_input": lang,
                "use_disable_llm_corrections": "TRUE", "use_category": "file_category_general"},
                files={"audio_file_blob": (Path(path).name, audio, "audio/wav")})
        text = data.get("audio_transcript")
        if not isinstance(text, str) or not text.strip():
            raise RuntimeError("Intron listen-back returned no usable transcript.")
        return text
