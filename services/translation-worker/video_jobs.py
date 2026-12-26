"""
Video file translation jobs for the Any Video Translate mobile app.

    POST   /jobs              multipart: file, target_lang, source_lang="auto", email?
                              -> {job_id, duration_sec, minutes}
    GET    /jobs/{id}         -> {job_id, stage, progress, error, duration_sec, expires_at}
    GET    /jobs/{id}/result  -> the dubbed MP4 (supports range requests for seeking)
    DELETE /jobs/{id}         -> removes everything for that job

Used by main.py:
    from video_jobs import router as video_router
    app.include_router(video_router)

Requires: ffmpeg + ffprobe on the server, `pip install numpy python-multipart`.
The single worker caches jobs locally; private App Storage retains metadata
and media across restarts. Interrupted provider work is failed, not replayed.
"""
import asyncio
from copy import deepcopy
from contextvars import copy_context
import hashlib
import json
import hmac
import logging
import math
import mimetypes
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
import wave
from collections import deque
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import numpy as np
import httpx
from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from speech_rate_limits import SpeechServiceError, JOB_PRIORITY
from job_storage import JobStorage
from fault_injection import maybe_exit
from translation_policy import quote as translation_quote, voice_provider
from subtitles import write_captions, burn_filter, display_size

from pipeline import (
    PROVIDER_TRACE,
    provider_snapshot,
    prepare_speech_voices,
    synthesize_speech,
    transcribe_utterances,
    translate_texts,
    AFRICAN_ACCESS,
    AFRICAN_PRICE,
    TranslationError,
    TARGET_NAMES,
    WHISPER_NAMES,
    SARVAM_LANGS,
    Utterance,
)

log = logging.getLogger("uvicorn.error.video_jobs")
router = APIRouter()

JOBS_DIR = Path(os.getenv("JOBS_DIR", "/tmp/avt_jobs"))
WORKER_GENERATION = uuid.uuid4().hex
WORKER_STARTED_AT = str(time.time_ns())
# Guest media limits apply in preview and production. Signed-in users still
# need a server-side credit reservation before any paid provider work starts.
MAX_BYTES = 500 * 1024 * 1024
MAX_DURATION_SEC = min(int(os.getenv("MAX_DURATION_MIN", "30")), 5) * 60
# Finished media and captions share the same 24-hour expiry.
RESULT_TTL_SEC = 24 * 60 * 60
STALE_JOB_SEC = 27 * 60 * 60        # fallback; must never preempt finished retention
REQUIRE_CREDITS = os.getenv("REQUIRE_CREDITS", "false").lower() == "true"
SIGNED_IN_MAX_BYTES = 500 * 1024 * 1024
SIGNED_IN_MAX_DURATION = 30 * 60
_history_loop: asyncio.AbstractEventLoop | None = None
_storage: JobStorage | None = None
_storage_ready = False

SR = 24000               # sample rate of the dub track
MAX_TEMPO = 1.5          # never speed TTS up beyond this; it gets hard to follow
VOICE_GAP_SECONDS = 0.15
ORIGINAL_VOLUME = 0.15   # original audio kept quietly underneath the dub

_pending_job_ids: deque[str] = deque()
_active_job_id: str | None = None
# A paid lane is reserved independently of an already-running trial. New trial
# jobs wait until paid work drains; three paid jobs share provider admission.
_active_paid_job_ids: set[str] = set()
MAX_ACTIVE_PAID_JOBS = 3
MAX_FREE_QUEUED_JOBS = 2
MAX_PAID_QUEUED_JOBS = 16


class PipelineError(Exception):
    """An error whose message is safe and useful to show the person."""


class JobCancelled(Exception):
    """Cooperative stop requested by the client."""


def _billing_url() -> str:
    api_url = os.getenv("API_SERVER_URL", "").strip()
    if api_url:
        return f"{api_url.rstrip('/')}/api/internal/billing"
    api_port = os.getenv("API_SERVER_PORT", "8080")
    if not api_port:
        raise RuntimeError("The internal translation billing API is not configured.")
    return f"http://127.0.0.1:{api_port}/api/internal/billing"


def _billing_auth_header() -> str:
    secret = os.getenv("SESSION_SECRET")
    if not secret:
        raise RuntimeError("The internal translation billing gateway is not configured.")
    return hmac.new(
        secret.encode(),
        b"any-video-translate-internal-gateway-v1",
        hashlib.sha256,
    ).hexdigest()


def _billing_detail(response: httpx.Response) -> str:
    try:
        body = response.json()
        return str(body.get("error") or body.get("detail") or "Translation billing is temporarily unavailable.")
    except (ValueError, AttributeError):
        return "Translation billing is temporarily unavailable."


async def _billing_request(action: str, user_id: str, job_id: str, minutes: int | None = None, **extra) -> dict:
    payload = {
        "userId": user_id,
        "unitVersion": 2,
        "jobId": job_id,
        "workerGeneration": WORKER_GENERATION,
        "workerStartedAt": WORKER_STARTED_AT,
    }
    if minutes is not None:
        payload["minutes"] = minutes
    payload.update(extra)
    async with httpx.AsyncClient(timeout=httpx.Timeout(35.0, connect=5.0)) as client:
        for attempt in range(3):
            try:
                response = await client.post(
                    f"{_billing_url()}/{action}",
                    json=payload,
                    headers={"x-translation-proxy-auth": _billing_auth_header()},
                )
            except httpx.TransportError:
                if attempt == 2:
                    raise
                await asyncio.sleep(0.25 * (attempt + 1))
                continue
            if response.status_code >= 500 and attempt < 2:
                await asyncio.sleep(0.25 * (attempt + 1))
                continue
            response.raise_for_status()
            return response.json()
    raise RuntimeError("The internal translation billing request did not complete.")


async def _release_credit_hold_for(user_id: str, job_id: str, *, system_failure=False) -> str:
    while True:
        try:
            result = await _billing_request("release", user_id, job_id, **({"systemFailure": True} if system_failure else {}))
            state = result.get("state", "pending")
            if state in {"cancelled", "released", "settled"}:
                job = JOBS.get(job_id)
                if job and job.owner_id == user_id and "billing_released" in result:
                    job.billing_checked = True
                    job.billing_released = result["billing_released"] is True
                    job.billing_refunded = result.get("billing_refunded") is True
                    if isinstance(result.get("charged_seconds"), int):
                        job.consumed_minutes = result["charged_seconds"]
                return state
            log.warning("Credit release for job %s remains %s", job_id, state)
        except Exception:
            log.exception("Could not confirm credit release for job %s", job_id)
        await asyncio.sleep(1)


async def _release_credit_hold(job: "Job") -> str:
    if job.owner_id:
        return await _release_credit_hold_for(job.owner_id, job.id,
            system_failure=job.stage in {"failed", "error"} and not job.stop_requested)
    return "released"


LEASE_HEARTBEAT_INTERVAL_SEC = 60.0
LEASE_LOST_MESSAGE = "This translation was interrupted. You weren’t charged. Please try again."


async def _start_reservation(job: "Job") -> str:
    """Return "start", "duplicate" (another delivery owns it) or "lapsed"."""
    if not job.owner_id:
        return "start"
    try:
        await _billing_request("start", job.owner_id, job.id)
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        if status == 404 and "reservation" not in _billing_detail(exc.response):
            return "start"  # API from before this endpoint, during a rollout.
        if status != 409:
            raise
        try:
            reason = exc.response.json().get("reason")
        except ValueError:
            reason = None
        return "duplicate" if reason == "already_started" else "lapsed"
    return "start"


async def _lease_heartbeat_loop(job: "Job", stop_event: asyncio.Event) -> None:
    """Renew the billing reservation lease every 60s independent of pipeline progress."""
    if not job.owner_id:
        return
    while not stop_event.is_set() and not job.cancelled.is_set():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=LEASE_HEARTBEAT_INTERVAL_SEC)
            return
        except asyncio.TimeoutError:
            pass
        if stop_event.is_set() or job.cancelled.is_set():
            return
        try:
            await _billing_request("heartbeat", job.owner_id, job.id)
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 409:
                log.warning(
                    "Lease heartbeat rejected (409) for job %s — stopping job: %s",
                    job.id,
                    _billing_detail(exc.response),
                )
                job.lease_lost.set()
                return
            log.warning(
                "Lease heartbeat HTTP %s for job %s (will retry on next tick)",
                exc.response.status_code,
                job.id,
            )
        except Exception:
            log.warning("Lease heartbeat error for job %s (will retry on next tick)", job.id, exc_info=True)


async def _settle_and_acknowledge(job: "Job") -> bool:
    """Wait for durable settle/ack or durable cancellation compensation."""
    job.stage = "settling"
    while True:
        if job.cancelled.is_set():
            outcome = await _release_credit_hold(job)
            if outcome == "settled":
                return True
            return False
        try:
            result = await _billing_request(
                "settle/partial" if job.partial else "settle", job.owner_id, job.id,
                **({"completedDurationSec": job.completed_duration_sec,
                    "sourceLang": job.detected_language or job.source_lang,
                    "targetLang": job.target_lang, "addSubtitles": job.add_subtitles}
                   if job.partial else {}))
            if job.partial:
                job.consumed_minutes = result["consumedMinutes"]
                job.released_minutes = result["releasedMinutes"]
            state = result.get("state", "pending")
            if state == "settled":
                return True
            if state == "cancelled":
                return False
            if state == "settlement_applied":
                if job.cancelled.is_set():
                    continue
                acknowledged = await _billing_request(
                    "settle/ack", job.owner_id, job.id,
                )
                ack_state = acknowledged.get("state", "pending")
                if ack_state == "settled":
                    return True
                if ack_state == "cancelled":
                    return False
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 409:
                log.warning(
                    "Late settlement rejected (409) for job %s — reservation lease expired or already refunded",
                    job.id,
                )
                job.lease_lost.set()
                return False
            log.exception("Settlement HTTP %s for job %s is awaiting reconciliation", exc.response.status_code, job.id)
        except Exception:
            # Transport failures are ambiguous: the Node API may have
            # committed a debit/refund. Retry the same durable operation and
            # never turn this into a normal failure/release decision.
            log.exception("Settlement for job %s is awaiting reconciliation", job.id)
        await asyncio.sleep(1)


@dataclass
class UploadIntent:
    owner_id: str
    created: float = field(default_factory=time.time)
    cancelled: bool = False
    used: bool = False
    job_id: str | None = None


@dataclass
class ActiveUpload:
    owner_id: str
    directory: Path
    cancelled: threading.Event = field(default_factory=threading.Event)
    finished: bool = False


@dataclass
class Job:
    id: str
    dir: Path
    input_path: Path
    target_lang: str
    source_lang: str
    email: str | None
    duration: float
    minutes: int
    audio_mode: Literal["overlay", "mute"] = "overlay"
    original_audio_percent: int | None = None
    stage: str = "queued"
    progress: float = 0.0
    error: str | None = None
    created: float = field(default_factory=time.time)
    finished: float | None = None
    cancelled: threading.Event = field(default_factory=threading.Event)
    worker_active: bool = False
    owner_id: str = ""
    stage_started: float = field(default_factory=time.monotonic)
    stage_timings: dict = field(default_factory=dict)
    preparation_timings: dict = field(default_factory=dict)
    client_timings: dict = field(default_factory=dict)
    metrics: object = field(default_factory=lambda: __import__("translation_metrics").Metrics(), repr=False)
    performance_record: dict = field(default_factory=dict)
    filename: str = "video.mp4"
    audio_only: bool = False
    output_extension: str = "mp4"
    output_mime: str = "video/mp4"
    detected_language: str | None = None
    transcript: list[dict] = field(default_factory=list)
    correction_used: bool = False
    correction_of: str | None = None
    providers_used: set[str] = field(default_factory=set)
    priority: Literal["paid", "free"] = "free"
    african_access: bool = False
    confirmed_multiplier: int = 1
    add_subtitles: bool = False
    subtitles_only: bool = False
    subtitle_position: str = "bottom"
    subtitle_size: str = "medium"
    subtitle_render_version: str | None = None
    video_width: int | None = None
    video_height: int | None = None
    voice_provider: str | None = None
    prepared_utterances: list[dict] = field(default_factory=list)
    dub_cursor_samples: int = 0
    voice_cache: dict = field(default_factory=dict, repr=False)
    stop_requested: bool = False
    segment_lock: threading.Lock = field(default_factory=threading.Lock, repr=False, compare=False)
    stop_completed_lines: int | None = None
    stop_completed_duration_sec: float | None = None
    stop_dub_cursor_samples: int | None = None
    stop_requested_at: float | None = None
    stop_stage: str | None = None
    partial: bool = False
    completed_lines: int = 0
    completed_duration_sec: float = 0.0
    consumed_minutes: int | None = None
    released_minutes: int = 0
    billing_released: bool = False
    billing_checked: bool = False
    billing_refunded: bool = False
    retry_job_id: str | None = None
    retry_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False, compare=False)
    # Set when billing refuses to keep this job's hold alive; never persisted.
    lease_lost: threading.Event = field(default_factory=threading.Event, repr=False, compare=False)
    dub_stats: dict = field(default_factory=lambda: {
        "sped_up_lines": 0, "shortened_lines": 0, "shifted_lines": 0, "max_drift_seconds": 0.0,
    })

    def set(self, stage: str, progress: float) -> None:
        _check_cancelled(self)
        budget = getattr(self, "_processing_budget", None)
        if budget:
            budget.stage(stage)
            budget.advance("progress", progress)
        now = time.monotonic()
        self.record_stage_elapsed(now)
        self.stage_started = now
        self.stage, self.progress = stage, progress
        _persist_job(self)
        _schedule_history(self)
        maybe_exit(stage, self.filename)  # staging-only crash test

    def record_stage_elapsed(self, now=None):
        now = time.monotonic() if now is None else now
        elapsed = max(0, now-self.stage_started)
        self.stage_timings[self.stage] = self.stage_timings.get(self.stage, 0)+elapsed
        log.info("Translation stage timing job=%s target_lang=%s stage=%s seconds=%.2f",
                 self.id, self.target_lang, self.stage, elapsed)
        self.stage_started = now

    def public(self, private: bool = False) -> dict:
        performance = self.metrics.snapshot()
        if not performance["phases"] and self.performance_record:
            performance = self.performance_record
        if self.stage in {"done", "failed"}:
            queue_position = None
        elif self.id == _active_job_id or self.id in _active_paid_job_ids:
            queue_position = 0
        else:
            try:
                queue_position = _ordered_waiting_ids().index(self.id) + 1
            except ValueError:
                queue_position = None
        from provider_admission import waiting_seconds
        return {
            "queue_notice": "Your video is in line" if (
                (self.stage == "queued" and time.monotonic()-self.stage_started >= 10)
                or (self.stage not in {"done", "failed"} and waiting_seconds(self.id) >= 10)
            ) else None,
            "stage_timings": dict(self.stage_timings),
            "preparation_timings": self.preparation_timings,
            "client_timings": self.client_timings,
            "performance": performance,
            "progress_details": {
                "short_version_lines": sum(bool(r.get("steps", {}).get("translation", {}).get("short_version_used"))
                                           for r in self.transcript),
                "total_lines": len(self.transcript),
                "translated_lines": sum(bool(r.get("text")) for r in self.transcript),
                "voices_ready": 0 if self.subtitles_only else max(self.completed_lines, sum(
                    any(check.get("accepted_path") for check in r.get("steps", {}).get("speech", {}).get("length_checks", []))
                    for r in self.transcript)),
                "voice_generations": performance["counts"].get("voice_generations", 0),
                "repair_lines": sum(bool(r.get("steps", {}).get("translation", {}).get("timing_retry"))
                                    for r in self.transcript),
                "repair_attempts": sum(r.get("steps", {}).get("translation", {}).get("timing_retry", {}).get("attempts", 0)
                                       for r in self.transcript),
                "placed_lines": self.completed_lines,
            },
            "job_id": self.id,
            "filename": self.filename,
            "audio_only": self.audio_only,
            "output_extension": self.output_extension,
            "output_mime": self.output_mime,
            "download_name": __import__("audio_output").download_name(self),
            "target_lang": self.target_lang,
            "source_lang": self.source_lang,
            "detected_language": self.detected_language,
            "providers_used": provider_snapshot(self.providers_used),
            "voice_provider": self.voice_provider,
            "add_subtitles": self.add_subtitles,
            "subtitles_only": self.subtitles_only,
            "subtitle_position": self.subtitle_position,
            "subtitle_size": self.subtitle_size,
            "subtitle_render_version": self.subtitle_render_version,
            "video_width": self.video_width,
            "video_height": self.video_height,
            "subtitle_language": self.target_lang if self.add_subtitles else None,
            "created_at": self.created,
            "minutes": 0 if self.correction_of else self.minutes,
            "confirmed_multiplier": self.confirmed_multiplier,
            "unit_version": 2,
            "transcript": self.transcript,
            "correction_used": self.correction_used or bool(self.correction_of),
            "correction_of": self.correction_of,
            "watched": False,
            "stage": self.stage,
            "queue_position": queue_position,
            "priority": self.priority,
            "progress": round(self.progress, 3),
            "total_chunks": len(self.transcript),
            "translated_chunks": sum(
                row.get("steps", {}).get("translation", {}).get("status") == "translated"
                or (row.get("steps", {}).get("translation", {}).get("version") != "v2" and bool(row.get("text")))
                for row in self.transcript),
            "voiced_chunks": max(self.completed_lines, sum(
                bool(row.get("steps", {}).get("speech", {}).get("length_checks"))
                for row in self.transcript)),
            "timing_rewrite_lines": sum(bool(row.get("steps", {}).get("translation", {}).get("timing_retry"))
                                        for row in self.transcript),
            "short_version_lines": sum(bool(row.get("steps", {}).get("translation", {}).get("short_version_used"))
                                       for row in self.transcript),
            "error": self.error if private or not self.error else (
                "Something went wrong on our side. You weren’t charged." if self.billing_released
                else "Something went wrong on our side. We’re checking your minutes."),
            "support_reference": "AVT-" + self.id[:8].upper(),
            "billing_released": self.billing_released,
            "billing_checked": self.billing_checked,
            "billing_refunded": self.billing_refunded,
            "over_length": bool(self.dub_stats.get("over_length")),
            "over_length_seconds": self.dub_stats.get("over_length_seconds", 0),
            "output_duration_sec": self.dub_stats.get("output_duration_seconds"),
            "duration_sec": max(self.completed_duration_sec, self.dub_cursor_samples / SR) if self.partial else self.duration,
            "source_duration_sec": self.duration,
            "stop_completed_duration_sec": self.stop_completed_duration_sec,
            "stop_requested_at": self.stop_requested_at,
            "stop_stage": self.stop_stage,
            "stop_requested": self.stop_requested,
            "partial": self.partial,
            "completed_duration_sec": self.completed_duration_sec,
            "consumed_minutes": self.consumed_minutes,
            "released_minutes": self.released_minutes,
            "expires_at": self.finished + RESULT_TTL_SEC if self.finished else None,
        }

JOBS: dict[str, Job] = {}
UPLOAD_INTENTS: dict[str, UploadIntent] = {}
ACTIVE_UPLOADS: dict[str, ActiveUpload] = {}


@router.get("/admin/jobs")
async def admin_jobs(request: Request):
    if (request.headers.get("x-translation-admin-access") != "1" or
        not hmac.compare_digest(request.headers.get("x-translation-proxy-auth", ""), _billing_auth_header())):
        raise HTTPException(403, "Verified administrator access is required.")
    _sweep()
    return {"jobs": [job.public(private=True) for job in sorted(JOBS.values(), key=lambda job: job.created, reverse=True)]}


def initialize_storage() -> None:
    global _storage, _storage_ready
    if _storage is None:
        _storage = JobStorage()
    # Validate access even for an empty bucket.
    list(_storage.snapshots())
    _storage_ready = True


async def _save_history(job: Job, removed: bool = False):
    metadata = job.public(private=True)
    if removed:
        metadata["stage"] = "failed" if job.stage == "failed" else "removed"
        metadata["media_available"] = False
        # Once removed, never retain speech text in durable metadata.
        metadata["transcript"] = []
    try:
        await _billing_request("job-state", job.owner_id, job.id, metadata=metadata)
    except Exception:
        log.warning("Job history sync is temporarily unavailable for %s", job.id)


def _schedule_history(job: Job, removed: bool = False):
    loop = _history_loop
    if loop and loop.is_running():
        asyncio.run_coroutine_threadsafe(_save_history(job, removed), loop)


# ---------------------------------------------------------------- endpoints

@router.post("/upload-intents")
async def create_upload_intent(request: Request):
    _sweep()
    owner_id = request.headers.get("x-translation-user-id", "")
    if not owner_id:
        raise HTTPException(401, "Sign in to prepare an upload.")
    upload_id = uuid.uuid4().hex
    UPLOAD_INTENTS[upload_id] = UploadIntent(owner_id=owner_id)
    return {"upload_id": upload_id}


@router.delete("/upload-intents/{upload_id}")
async def cancel_upload_intent(upload_id: str, request: Request):
    intent = UPLOAD_INTENTS.get(upload_id)
    if not intent:
        raise HTTPException(404, "Upload intent not found or expired.")
    if intent.owner_id != request.headers.get("x-translation-user-id"):
        raise HTTPException(404, "Upload intent not found or expired.")
    intent.cancelled = True
    if intent.job_id:
        job = JOBS.get(intent.job_id)
        if job and job.owner_id == intent.owner_id:
            if job.stage == "done":
                return {"cancelled": False, "completed": True}
            outcome = await _release_credit_hold(job)
            if outcome == "settled":
                return {"cancelled": False, "completed": True}
            _remove_job(intent.job_id)
    return {"cancelled": True}


@router.post("/jobs")
async def create_job(
    request: Request,
    file: UploadFile | None = File(None),
    target_lang: str = Form(...),
    source_lang: str = Form("auto"),
    audio_mode: Literal["overlay", "mute"] = Form("overlay"),
    email: str | None = Form(None),
    upload_id: str | None = Form(None),
    confirmed_multiplier: float = Form(1),
    add_subtitles: bool = Form(False),
    subtitles_only: bool = Form(False),
    original_audio_percent: int = Form(0),
    confirmed_minutes: int | None = Form(None),
    preview_id: str | None = Form(None),
    client_timing: str | None = Form(None),
    subtitle_position: Literal["bottom", "middle"] = Form("bottom"),
    subtitle_size: Literal["small", "medium", "large"] = Form("medium"),
):
    global _history_loop
    if not 0 <= original_audio_percent <= 50 or original_audio_percent % 5:
        raise HTTPException(400, "Original sound must be 0–50% in steps of 5%.")
    _history_loop = asyncio.get_running_loop()
    _sweep()
    client_metrics = {}
    if client_timing:
        try:
            parsed = json.loads(client_timing)
            allowed = {"metadata_ms", "quote_visible_ms", "upload_ms", "preparation_ms", "confirmation_ms",
                       "metadata_seconds", "quote_visible_seconds", "upload_seconds", "preparation_seconds",
                       "confirmation_seconds", "duration_sec", "size_mb", "ext"}
            if not isinstance(parsed, dict) or len(parsed) > len(allowed):
                raise ValueError()
            for key, value in parsed.items():
                if key == "ext":
                    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9]{1,5}", value):
                        raise ValueError()
                    client_metrics[key] = value
                    continue
                if key not in allowed or isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not 0 <= value <= 86400000:
                    raise ValueError()
                client_metrics[key] = value
        except (ValueError, TypeError):
            raise HTTPException(400, "Client timings must contain only valid measured durations.")
    owner_id = request.headers.get("x-translation-user-id", "")
    if not owner_id:
        raise HTTPException(401, "Sign in to translate videos.")
    prepared = None
    if preview_id:
        from translation_previews import owned, ensure_local
        prepared = owned(preview_id, request)
        await ensure_local(prepared)
        if prepared.active:
            raise HTTPException(409, "The spoken language is still being checked.")
        if prepared.phase != "ready" or not (prepared.utterances or prepared.detection):
            raise HTTPException(409, "Click Translate to check the spoken language before submitting this file.")
        if source_lang == "auto" and prepared.detection.get("requires_source_confirmation"):
            raise HTTPException(409, "Please confirm the spoken language before translating.")
        if file is not None:
            raise HTTPException(400, "Submit the prepared file or a new file, not both.")
        original = next(prepared.directory.glob("input.*"), None)
        if original is None:
            raise HTTPException(404, "The prepared file expired.")
        file = UploadFile(file=original.open("rb"), filename=prepared.filename)
    if file is None:
        raise HTTPException(400, "Choose a file to translate.")
    if target_lang.lower().replace("_", "-").split("-")[0] not in TARGET_NAMES:
        raise HTTPException(400, "Choose a supported translation language.")
    from african_languages import AFRICAN_CODES, base_code, credit_rate, language_config
    african = any(base_code(lang) in AFRICAN_CODES for lang in (source_lang, target_lang))
    effective_source = prepared.detected if prepared and source_lang == "auto" else source_lang
    try:
        multiplier = translation_quote(1, effective_source, target_lang, add_subtitles, subtitles_only)["multiplier"]
        if base_code(source_lang) in AFRICAN_CODES:
            language_config(source_lang)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    if african:
        access = await _billing_request("african-access", owner_id, "")
        if not access.get("allowed"):
            raise HTTPException(403, "These African languages are early-access only.")
        if confirmed_multiplier != multiplier:
            raise HTTPException(409, "Confirm the African-language credit rate before translating.")
    signed_in = request.headers.get("x-translation-signed-in") == "1"
    max_bytes = SIGNED_IN_MAX_BYTES if signed_in else MAX_BYTES
    max_duration = SIGNED_IN_MAX_DURATION if signed_in else MAX_DURATION_SEC
    # Optional for previously installed APKs; new clients reserve an ID before
    # uploading so Cancel works even when the POST response is lost.
    intent = UPLOAD_INTENTS.get(upload_id) if upload_id else None
    if upload_id and (not intent or intent.cancelled or intent.used):
        raise HTTPException(409, "This upload was cancelled or expired.")
    if intent and intent.owner_id != owner_id:
        raise HTTPException(404, "Upload intent not found or expired.")
    if intent:
        intent.used = True
    if prepared:
        if prepared.claimed:
            raise HTTPException(409, "This prepared file has already been submitted.")
        prepared.claimed = True
    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(file.filename or "").suffix.lower() or ".mp4"
    input_path = job_dir / f"input{suffix}"
    active_upload = ActiveUpload(owner_id=owner_id, directory=job_dir)
    ACTIVE_UPLOADS[job_id] = active_upload

    registered = False
    reservation_created = False
    try:
        size = 0
        with open(input_path, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                if active_upload.cancelled.is_set() or (intent and intent.cancelled):
                    raise HTTPException(409, "This upload was cancelled.")
                size += len(chunk)
                if size > max_bytes:
                    raise HTTPException(413, f"This file is over {max_bytes // (1024 * 1024)} MB.")
                out.write(chunk)

        if active_upload.cancelled.is_set() or (intent and intent.cancelled):
            raise HTTPException(409, "This upload was cancelled.")
        duration = await asyncio.to_thread(_probe_duration, input_path)
        if active_upload.cancelled.is_set() or (intent and intent.cancelled):
            raise HTTPException(409, "This upload was cancelled.")
        if duration is None or not math.isfinite(duration) or duration <= 0:
            raise HTTPException(400, "This file couldn't be read as a video.")
        if duration > max_duration:
            raise HTTPException(400, f"Please choose a video or voice note up to {max_duration // 60} minutes long.")

        # Inspect actual streams before any reservation, including direct uploads
        # from older/tampered clients. Never bill subtitle options on audio.
        from audio_output import media_tracks, require_dubbable_tracks
        tracks = await asyncio.to_thread(media_tracks, input_path)
        require_dubbable_tracks(tracks, add_subtitles, subtitles_only)
        price = translation_quote(duration, effective_source, target_lang, add_subtitles, subtitles_only)
        minutes = price["minutes"]
        if confirmed_minutes is None or confirmed_multiplier is None or confirmed_minutes != minutes or confirmed_multiplier != price["multiplier"]:
            raise HTTPException(409, "The cost has changed. Check the language and cost again before confirming.")
        # Set before the network round trip so an ambiguous timeout is also
        # followed by an idempotent release attempt.
        reservation_created = True
        try:
            reservation = await _billing_request("reserve", owner_id, job_id, minutes,
                sourceLang=effective_source, targetLang=target_lang, confirmedMultiplier=confirmed_multiplier,
                durationSec=duration, addSubtitles=price["add_subtitles"], subtitlesOnly=price["subtitles_only"])
        except httpx.HTTPStatusError as error:
            detail = _billing_detail(error.response)
            raise HTTPException(error.response.status_code, detail) from error
        except (httpx.HTTPError, RuntimeError) as error:
            raise HTTPException(503, "Translation credits are temporarily unavailable. Please try again.") from error

        if active_upload.cancelled.is_set() or (intent and intent.cancelled):
            raise HTTPException(409, "This upload was cancelled.")
        # Only the authenticated internal billing reply may grant priority.
        priority = "paid" if reservation.get("priority") == "paid" else "free"
        _check_queue_capacity(priority)
        job = Job(
            job_id, job_dir, input_path, target_lang, source_lang, email,
            duration, minutes, audio_mode=audio_mode, owner_id=owner_id, priority=priority,
            african_access=bool(reservation.get("africanAccess")), confirmed_multiplier=multiplier,
            add_subtitles=price["add_subtitles"], subtitles_only=price["subtitles_only"],
            subtitle_position=subtitle_position, subtitle_size=subtitle_size,
        )
        if prepared:
            job.preparation_timings = prepared.metrics.snapshot()
            log.info(
                "language_detection job=%s preparation=%s confidence=%s samples=%s manual=%s",
                job.id, prepared.id, prepared.detection.get("confidence"),
                prepared.detection.get("sample_count", 0), source_lang != "auto")
            if source_lang == "auto" or source_lang.split("-")[0] == prepared.detected.split("-")[0]:
                job.prepared_utterances = prepared.utterances
                job.detected_language = prepared.detected
                job.providers_used.update(prepared.providers)
        job.client_timings = client_metrics
        job.original_audio_percent = original_audio_percent
        job.filename = Path(file.filename or "video.mp4").name[:200]
        from audio_output import configure
        await asyncio.to_thread(configure, job)
        # Acceptance requires a durable snapshot before uploading to the
        # deterministic media key. A crash during upload leaves a recoverable
        # record, so later startup can clean up partial/orphaned media.
        await asyncio.to_thread(_persist_job, job)
        if _storage is not None:
            await asyncio.to_thread(_storage.upload, job, input_path)
        if active_upload.cancelled.is_set() or (intent and intent.cancelled):
            raise HTTPException(409, "This upload was cancelled.")
        # Storage IO yields to other admissions. Recheck immediately before
        # synchronous registration so concurrent uploads cannot exceed the cap.
        if prepared:
            from translation_previews import remove_durable
            await remove_durable(prepared)
        _check_queue_capacity(priority)
        JOBS[job_id] = job
        ACTIVE_UPLOADS.pop(job_id, None)
        if intent:
            intent.job_id = job_id
        registered = True
        if prepared:
            from translation_previews import admission
            try:
                await admission(prepared, "consume")
            except Exception:
                # An allowance bookkeeping outage must not turn an accepted,
                # funded translation into an ambiguous failed start.
                logging.getLogger(__name__).warning("Preparation allowance consumption pending")
        await _save_history(job)
        if _is_cloud_tasks_dispatch(request):
            return {"job_id": job_id, "duration_sec": duration, "minutes": minutes, "dispatch": "cloud-tasks"}
        _pending_job_ids.append(job.id)
        _start_next_job()
        return {"job_id": job_id, "duration_sec": duration, "minutes": minutes}
    finally:
        if prepared:
            await file.close()
            if registered:
                from translation_previews import PREVIEWS
                PREVIEWS.pop(prepared.id, None)
                shutil.rmtree(prepared.directory, ignore_errors=True)
        if not registered:
            if prepared:
                prepared.claimed = False
            try:
                if reservation_created:
                    await _release_credit_hold_for(owner_id, job_id)
            finally:
                try:
                    if _storage is not None and "job" in locals():
                        await asyncio.to_thread(_storage.delete, job)
                finally:
                    shutil.rmtree(job_dir, ignore_errors=True)
                    active_upload.finished = True
                    if not job_dir.exists():
                        ACTIVE_UPLOADS.pop(job_id, None)
                    if intent:
                        UPLOAD_INTENTS.pop(upload_id, None)


@router.get("/jobs")
async def list_jobs(request: Request):
    _sweep()
    owner = request.headers.get("x-translation-user-id", "")
    return {"jobs": [job.public() for job in JOBS.values()
                     if job.owner_id == owner and not job.cancelled.is_set()
                     and (job.finished is None or time.time() < job.finished + RESULT_TTL_SEC)]}


@router.get("/jobs/{job_id}")
async def job_status(job_id: str, request: Request):
    _sweep()
    if os.getenv("K_SERVICE") and _storage is not None:
        local = JOBS.get(job_id)
        if local is None or not local.worker_active:
            await _load_job_from_storage(job_id, force_refresh=True)
    return _get_owned(job_id, request).public()


@router.post("/jobs/{job_id}/retry")
async def retry_job(job_id: str, request: Request):
    """One accepted child per failed job; no client upload or settings changes."""
    parent = _get_owned(job_id, request)
    async with parent.retry_lock:
        if parent.retry_job_id:
            return _get_owned(parent.retry_job_id, request).public()
        if parent.stage != "failed" or parent.worker_active:
            raise HTTPException(409, "Wait for this translation to finish before trying again.")
        if not parent.billing_released:
            state = await _release_credit_hold(parent)
            if state not in {"released", "cancelled"}:
                raise HTTPException(409, "Your previous minutes are still being checked.")
            parent.billing_released = True
            parent.billing_checked = True
        if not parent.input_path.exists() and _storage is not None:
            await asyncio.to_thread(_storage.download, parent, parent.input_path)
        if not parent.input_path.exists():
            raise HTTPException(410, "This file has expired. Start a new translation.")
        source = parent.detected_language if parent.source_lang == "auto" else parent.source_lang
        price = translation_quote(parent.duration, source or parent.source_lang,
                                  parent.target_lang, parent.add_subtitles, parent.subtitles_only)
        if price["minutes"] != parent.minutes or price["multiplier"] != parent.confirmed_multiplier:
            raise HTTPException(409, "The price has changed. Start a new translation to review it.")
        child_id = uuid.uuid4().hex
        directory = JOBS_DIR / child_id
        directory.mkdir(parents=True, exist_ok=True)
        original = directory / parent.input_path.name
        registered = False
        try:
            await asyncio.to_thread(shutil.copyfile, parent.input_path, original)
            reservation = await _billing_request("reserve", parent.owner_id, child_id, price["minutes"],
                sourceLang=source or parent.source_lang, targetLang=parent.target_lang,
                confirmedMultiplier=parent.confirmed_multiplier, durationSec=parent.duration,
                addSubtitles=parent.add_subtitles, subtitlesOnly=parent.subtitles_only)
            priority = "paid" if reservation.get("priority") == "paid" else "free"
            _check_queue_capacity(priority)
            child = Job(child_id, directory, original, parent.target_lang, parent.source_lang,
                parent.email, parent.duration, price["minutes"], audio_mode=parent.audio_mode,
                owner_id=parent.owner_id, priority=priority,
                african_access=bool(reservation.get("africanAccess")),
                confirmed_multiplier=parent.confirmed_multiplier,
                add_subtitles=parent.add_subtitles, subtitles_only=parent.subtitles_only,
                filename=parent.filename)
            child.original_audio_percent = parent.original_audio_percent
            from audio_output import configure
            await asyncio.to_thread(configure, child)
            await asyncio.to_thread(_persist_job, child)
            if _storage is not None:
                await asyncio.to_thread(_storage.upload, child, original)
            _check_queue_capacity(priority)
            JOBS[child_id] = child
            parent.retry_job_id = child_id
            await asyncio.to_thread(_persist_job, parent)
            await _save_history(child)
            registered = True
            if not _is_cloud_tasks_dispatch(request):
                _pending_job_ids.append(child_id)
                _start_next_job()
            return child.public()
        finally:
            if not registered:
                JOBS.pop(child_id, None)
                parent.retry_job_id = None
                await asyncio.to_thread(_persist_job, parent)
                await _release_credit_hold_for(parent.owner_id, child_id)
                if _storage is not None and "child" in locals():
                    await asyncio.to_thread(_storage.delete, child)
                shutil.rmtree(directory, ignore_errors=True)


@router.get("/jobs/{job_id}/result")
async def job_result(job_id: str, request: Request):
    _sweep()
    if os.getenv("K_SERVICE") and _storage is not None:
        local = JOBS.get(job_id)
        if local is None or not local.worker_active:
            await _load_job_from_storage(job_id, force_refresh=True)
    job = _get_owned(job_id, request)
    from audio_output import output_name, download_name
    out = job.dir / output_name(job)
    if job.stage != "done":
        raise HTTPException(409, "This translation isn't finished yet.")
    if _storage is not None:
        try:
            await asyncio.to_thread(_storage.download, job, out)
        except Exception as error:
            raise HTTPException(503, "The translated file is temporarily unavailable. Please retry.") from error
    if not out.exists():
        raise HTTPException(409, "This translation isn't finished yet.")
    return FileResponse(out, media_type=job.output_mime, filename=download_name(job),
                        headers={"Cache-Control": "private, no-store"})


@router.get("/jobs/{job_id}/original")
async def job_original(job_id: str, request: Request):
    _sweep()
    job = _get_owned(job_id, request)
    if job.stage == "done" and _storage is not None:
        try:
            await asyncio.to_thread(_storage.download, job, job.input_path)
        except Exception as error:
            raise HTTPException(503, "The original file is temporarily unavailable. Please retry.") from error
    if job.stage != "done" or not job.input_path.exists():
        raise HTTPException(404, "The original file is no longer available.")
    media_type = mimetypes.guess_type(job.filename)[0] or "application/octet-stream"
    if job.input_path.suffix.lower() == ".opus":
        media_type = "audio/ogg"
    return FileResponse(job.input_path, media_type=media_type, filename=job.filename)


@router.get("/jobs/{job_id}/stop-quote")
async def job_stop_quote(job_id: str, request: Request):
    job = _get_owned(job_id, request)
    # The source prefix, not a browser percentage, determines this estimate.
    return await _billing_request("stop-preview", job.owner_id, job.id,
        completedDurationSec=job.completed_duration_sec,
        sourceLang=job.detected_language or job.source_lang,
        targetLang=job.target_lang, addSubtitles=job.add_subtitles, subtitlesOnly=job.subtitles_only)


@router.get("/jobs/{job_id}/{kind}")
async def caption_media(job_id: str, kind: str, request: Request):
    _sweep()
    job = _get_owned(job_id, request)
    options = {"text": ("translation.txt", "text/plain; charset=utf-8"),
               "captions": ("captions.vtt", "text/vtt; charset=utf-8"),
               "subtitles": ("subtitles.srt", "application/x-subrip; charset=utf-8"),
               "download": ("download.mp4" if job.add_subtitles else "output.mp4", "video/mp4")}
    if job.audio_only:
        from audio_output import output_name
        options["download"] = (output_name(job), job.output_mime)
        options["preview"] = (output_name(job) if job.output_extension == "m4a" else "preview.m4a", "audio/mp4")
        options["original-preview"] = ("original-preview.m4a", "audio/mp4")
    if kind not in options or (kind == "captions" and not job.add_subtitles):
        raise HTTPException(404, "This subtitle file is not available.")
    if job.stage != "done":
        raise HTTPException(409, "This translation isn't finished yet.")
    name, media_type = options[kind]
    path = job.dir / name
    if kind == "subtitles" and not job.add_subtitles:
        # The desktop format menu also serves older/dub-only videos. This is a
        # text serialization of saved dialogue, not another translation.
        if job.audio_only or not job.transcript:
            raise HTTPException(404, "No video subtitles are available.")
        from subtitles import cues, stamp
        pages = cues(job.transcript, job.subtitles_only, job.duration)
        path.write_text("".join(
            f'{i}\n{stamp(c["start"], ",")} --> {stamp(c["end"], ",")}\n{c["text"]}\n\n'
            for i, c in enumerate(pages, 1)), encoding="utf-8")
        return FileResponse(path, media_type=media_type, filename=name,
                            headers={"Cache-Control": "private, no-store"})
    if kind == "text":
        # Recreate on demand for retained jobs made before text exports existed.
        from translated_text import translated_text
        path.write_text(translated_text(job.transcript), encoding="utf-8")
        return FileResponse(path, media_type=media_type, filename="translation.txt",
                            headers={"Cache-Control": "private, no-store"})
    if _storage is not None:
        try:
            await asyncio.to_thread(_storage.download, job, path)
        except Exception:
            raise HTTPException(503, "The subtitle download is temporarily unavailable.") from None
    if not path.exists():
        raise HTTPException(404, "This subtitle file is no longer available.")
    from audio_output import download_name
    return FileResponse(path, media_type=media_type, filename=download_name(job) if kind == "download" else name,
                        headers={"Cache-Control": "private, no-store"})


@router.post("/jobs/{job_id}/correct")
async def correct_language(job_id: str, request: Request):
    global _history_loop
    _history_loop = asyncio.get_running_loop()
    _sweep()
    parent = _get_owned(job_id, request)
    if request.headers.get("x-translation-signed-in") != "1":
        raise HTTPException(403, "Sign in to correct a translation.")
    if parent.stage != "done" or parent.partial or parent.correction_used or parent.correction_of:
        raise HTTPException(409, "This free correction is unavailable or has already been used.")
    if _storage is not None:
        try:
            await asyncio.to_thread(_storage.download, parent, parent.input_path)
        except Exception as error:
            raise HTTPException(503, "The original file is temporarily unavailable. Please retry.") from error
    if not parent.input_path.exists():
        raise HTTPException(404, "The original file has expired.")
    body = await request.json()
    source = body.get("source_lang")
    source_code = str(source or "").lower().replace("_", "-").split("-")[0]
    if not isinstance(source, str) or source_code not in (set(WHISPER_NAMES.values()) | set(SARVAM_LANGS)):
        raise HTTPException(400, "Choose the correct spoken language.")
    if source_code == parent.detected_language:
        raise HTTPException(400, "Choose a different spoken language for this correction.")
    from african_languages import AFRICAN_CODES, base_code, credit_rate, language_config
    african_access = False
    if any(base_code(lang) in AFRICAN_CODES for lang in (source, parent.target_lang)):
        try:
            if base_code(source) in AFRICAN_CODES:
                language_config(source)
            credit_rate(source, parent.target_lang)
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        african_access = bool((await _billing_request("african-access", parent.owner_id, "")).get("allowed"))
        if not african_access:
            raise HTTPException(403, "These African languages are early-access only.")
    child_id = uuid.uuid4().hex
    directory = JOBS_DIR / child_id
    directory.mkdir(parents=True, exist_ok=True)
    original = directory / parent.input_path.name
    active_upload = ActiveUpload(owner_id=parent.owner_id, directory=directory)
    ACTIVE_UPLOADS[child_id] = active_upload
    # Claim before any await; the durable reservation below also enforces once.
    parent.correction_used = True
    try:
        try:
            original.hardlink_to(parent.input_path)
        except OSError:
            await asyncio.to_thread(shutil.copyfile, parent.input_path, original)
        await _save_history(parent)
        reservation = await _billing_request(
            "reserve-correction", parent.owner_id, child_id, parent.minutes, parentJobId=parent.id,
        )
        priority = "paid" if reservation.get("priority") == "paid" else "free"
        _check_queue_capacity(priority)
        child = Job(child_id, directory, original, parent.target_lang, source, None,
                    parent.duration, parent.minutes, audio_mode=parent.audio_mode,
                    owner_id=parent.owner_id, priority=priority, african_access=african_access,
                    confirmed_multiplier=credit_rate(source, parent.target_lang))
        child.filename = parent.filename
        child.original_audio_percent = parent.original_audio_percent
        from audio_output import configure
        await asyncio.to_thread(configure, child)
        child.add_subtitles = parent.add_subtitles
        child.subtitles_only = parent.subtitles_only
        child.subtitle_position = parent.subtitle_position
        child.subtitle_size = parent.subtitle_size
        child.correction_of = parent.id
        await asyncio.to_thread(_persist_job, child)
        if _storage is not None:
            await asyncio.to_thread(_storage.upload, child, original)
        await asyncio.to_thread(_persist_job, parent)
        if active_upload.cancelled.is_set():
            raise HTTPException(409, "This correction was cancelled.")
        _check_queue_capacity(priority)
        JOBS[child_id] = child
        ACTIVE_UPLOADS.pop(child_id, None)
        await _save_history(child)
        if not _is_cloud_tasks_dispatch(request):
            _pending_job_ids.append(child_id)
            _start_next_job()
        return {"job_id": child_id, "duration_sec": child.duration, "minutes": 0}
    except (Exception, asyncio.CancelledError) as error:
        cleanup_error = None
        if child_id not in JOBS:
            try:
                if _storage is not None and "child" in locals():
                    child.cancelled.set()
                    await asyncio.to_thread(_storage.delete, child)
            except Exception as storage_error:
                cleanup_error = storage_error
                log.exception("Unaccepted correction media cleanup is awaiting retry")
            finally:
                shutil.rmtree(directory, ignore_errors=True)
                if cleanup_error is None:
                    ACTIVE_UPLOADS.pop(child_id, None)
                await _release_unaccepted_correction(parent, child_id)
        if cleanup_error is not None:
            raise HTTPException(503, "The correction could not be prepared. Media cleanup is awaiting retry.") from cleanup_error
        if isinstance(error, asyncio.CancelledError):
            raise
        if isinstance(error, HTTPException):
            raise
        if isinstance(error, httpx.HTTPStatusError) and error.response.status_code < 500:
            raise HTTPException(error.response.status_code, _billing_detail(error.response)) from error
        raise HTTPException(503, "The correction could not be prepared. Please try again.") from error
    finally:
        active_upload.finished = True


async def _release_unaccepted_correction(parent: Job, child_id: str):
    # Before provider work starts, a lost reservation response must neither
    # leave a blocking hold nor consume the only free correction. Only the
    # durable ledger can confirm whether resetting this offer is safe.
    if child_id in JOBS:
        return
    while True:
        try:
            result = await _billing_request(
                "release-correction", parent.owner_id, child_id, parentJobId=parent.id,
            )
            if result.get("state") in {"cancelled", "settled"}:
                if result.get("reset"):
                    parent.correction_used = False
                    await asyncio.to_thread(_persist_job, parent)
                return
        except Exception:
            log.warning("Unaccepted language correction is awaiting reconciliation")
        await asyncio.sleep(1)


@router.post("/jobs/{job_id}/stop")
async def job_stop(job_id: str, request: Request):
    job = _get_owned(job_id, request)
    if job.stage in {"done", "failed"}:
        return {"accepted": False, "completed": True, "job": job.public()}
    # Separate from destructive deletion. Repeating this request is harmless,
    # and never replays provider work or a credit operation.
    if not await asyncio.to_thread(_freeze_stop, job):
        return {"accepted": False, "completed": True, "job": job.public()}
    await asyncio.to_thread(_persist_job, job)
    await _save_history(job)
    return {"accepted": True, "job": job.public()}


def _freeze_stop(job: Job):
    # Placement and source/audio metadata commit together, without provider HTTP.
    with job.segment_lock:
        if job.stage in {"done", "failed"}:
            return False
        if job.stop_requested:
            return True
        job.stop_requested = True
        job.stop_completed_lines = job.completed_lines
        job.stop_completed_duration_sec = job.completed_duration_sec
        job.stop_dub_cursor_samples = job.dub_cursor_samples
        job.stop_requested_at = time.time()
        job.stop_stage = job.stage
        return True


@router.delete("/jobs/{job_id}")
async def job_delete(job_id: str, request: Request):
    job = _get_owned(job_id, request, required=False)
    if not job:
        return {"deleted": False}
    from subtitle_renders import cancel_and_busy
    if cancel_and_busy(job):
        raise HTTPException(409, "Stopping the subtitle export. Please retry Delete in a moment.")
    if job.stage not in {"done", "failed"}:
        outcome = await _release_credit_hold(job)
        if outcome == "settled":
            return {"deleted": False, "completed": True}
    # Explicit removal is different from automatic expiry of a failed file.
    if job.stage == "failed":
        job.stage, job.error = "removed", None
    deleted = _remove_job(job_id)
    return {"deleted": deleted}


def _readable_owners(request: Request) -> set[str]:
    owners = {request.headers.get("x-translation-user-id", "")}
    # Only the authenticated internal gateway sets this header; POST admission
    # never accepts aliases, so a transferred identity cannot spend again.
    if request.method in {"GET", "DELETE"} or (
        request.method == "POST" and request.url.path.endswith("/subtitle-renders")
    ):
        try:
            aliases = json.loads(request.headers.get("x-translation-previous-owners", "[]"))
            if isinstance(aliases, list):
                owners.update(value for value in aliases
                              if isinstance(value, str) and re.fullmatch(r"guest_[a-f0-9]{64}", value))
        except (ValueError, TypeError):
            pass
    return owners - {""}


@router.get("/jobs")
async def library_jobs(request: Request):
    owners = _readable_owners(request)
    now = time.time()
    items = []
    for job in sorted(JOBS.values(), key=lambda j: j.created, reverse=True):
        if job.owner_id not in owners or job.stage == "removed":
            continue
        if job.finished is not None and now >= job.finished + RESULT_TTL_SEC:
            continue
        items.append({
            "job_id": job.id, "filename": job.filename,
            "target_lang": job.target_lang, "source_lang": job.source_lang,
            "audio_only": job.audio_only, "audio_mode": job.audio_mode,
            "add_subtitles": job.add_subtitles, "subtitles_only": job.subtitles_only,
            "created_at": job.created,
        })
        if len(items) == 500:
            break
    return {"jobs": items}


def _get_owned(job_id: str, request: Request, required: bool = True) -> Job | None:
    job = JOBS.get(job_id)
    expired = job and job.finished is not None and time.time() >= job.finished + RESULT_TTL_SEC
    if not job or job.owner_id not in _readable_owners(request):
        if required:
            raise HTTPException(404, {"code": "translation_not_found", "detail": "This translation could not be found."})
        return None
    if expired:
        if required:
            raise HTTPException(410, {"code": "translation_expired", "detail": "This translation expired after 24 hours."})
        return None
    return job


def _remove_job(job_id: str) -> bool:
    job = JOBS.get(job_id)
    if not job:
        return False
    job.cancelled.set()
    if _active_job_id != job_id:
        try:
            _pending_job_ids.remove(job_id)
        except ValueError:
            pass
    if job.worker_active:
        if _storage is not None:
            _storage.save(job, removed=True)
        return True
    if _storage is not None:
        _storage.delete(job)
    if job.dir.exists():
        shutil.rmtree(job.dir, ignore_errors=True)
    if job.dir.exists():
        return False
    JOBS.pop(job_id, None)
    _schedule_history(job, removed=True)
    return True


class OwnerMediaCleanupBlockedError(RuntimeError):
    pass


def purge_terminal_owner_media(owner_id: str) -> int:
    """Confirm every owner job is quiescent before deleting all local media."""
    from translation_previews import purge_owner
    if not purge_owner(owner_id):
        raise OwnerMediaCleanupBlockedError("A file is still being prepared. Please retry deletion shortly.")
    owner_intents = [
        (upload_id, intent)
        for upload_id, intent in list(UPLOAD_INTENTS.items())
        if intent.owner_id == owner_id
    ]
    for _, intent in owner_intents:
        intent.cancelled = True

    owner_jobs = [
        job for job in list(JOBS.values())
        if job.owner_id == owner_id
    ]
    from subtitle_renders import cancel_and_busy
    if any([cancel_and_busy(job) for job in owner_jobs]):
        raise OwnerMediaCleanupBlockedError("Stopping subtitle exports. Please retry deletion shortly.")
    live_jobs = [
        job for job in owner_jobs
        if (
            job.stage not in {"done", "failed"} and
            not (job.cancelled.is_set() and not job.worker_active)
        ) or job.worker_active
    ]
    uploading = [
        intent for _, intent in owner_intents
        if intent.used and intent.job_id is None
    ]
    owner_active_uploads = [
        (upload_id, upload)
        for upload_id, upload in list(ACTIVE_UPLOADS.items())
        if upload.owner_id == owner_id
    ]
    for _, upload in owner_active_uploads:
        upload.cancelled.set()
    active_uploads = [
        upload for _, upload in owner_active_uploads
        if not upload.finished
    ]
    if live_jobs or uploading or active_uploads:
        raise OwnerMediaCleanupBlockedError(
            "Owner media cleanup is waiting for active translation work to stop."
        )

    for upload_id, upload in owner_active_uploads:
        if upload.directory.exists():
            shutil.rmtree(upload.directory)
        if upload.directory.exists():
            raise OSError("Could not confirm removal of active upload media.")
        ACTIVE_UPLOADS.pop(upload_id, None)

    removed = 0
    for job in owner_jobs:
        if job.dir.exists():
            shutil.rmtree(job.dir)
        if job.dir.exists():
            raise OSError("Could not confirm removal of completed translation media.")
        removed += int(_remove_job(job.id))
    if _storage is not None:
        # Include rejected uploads whose failed cleanup left remote tombstones.
        # A storage error must block account deletion, not report success.
        _storage.purge_owner(owner_id, JOBS_DIR)
    for upload_id, _ in owner_intents:
        UPLOAD_INTENTS.pop(upload_id, None)
    return removed


class JobStopped(Exception):
    """Graceful cancellation before any playable translated segment exists."""


def _check_cancelled(job: Job) -> None:
    if job.cancelled.is_set():
        raise JobCancelled()
    if job.lease_lost.is_set():
        # A failure, not a user cancellation: keep the record and show it.
        raise PipelineError(LEASE_LOST_MESSAGE)
    if getattr(job, "_processing_budget", None):
        job._processing_budget.check()
    if getattr(job, "stop_requested", False) and job.stage in {
        "queued", "extracting", "transcribing", "translating"
    }:
        raise JobStopped()


# ---------------------------------------------------------------- job runner

def _ordered_waiting_ids() -> list[str]:
    valid = [key for key in _pending_job_ids if key in JOBS and not JOBS[key].cancelled.is_set()]
    # Stable sorting preserves FIFO within each class.
    return sorted(valid, key=lambda key: JOBS[key].priority != "paid")


def _check_queue_capacity(priority: str) -> None:
    waiting = sum(
        job.priority == priority and job.stage == "queued" and not job.cancelled.is_set()
        and job.id != _active_job_id and job.id not in _active_paid_job_ids
        for job in JOBS.values()
    )
    limit = MAX_PAID_QUEUED_JOBS if priority == "paid" else MAX_FREE_QUEUED_JOBS
    if waiting >= limit:
        detail = (
            "The paid translation queue is full. Please try again shortly."
            if priority == "paid" else
            "Free translations are busy while paid jobs have priority. Please try again shortly."
        )
        raise HTTPException(429, detail, headers={"Retry-After": "30"})


def _start_next_job() -> None:
    """Reserve paid capacity; never start another trial while paid work is busy."""
    global _active_job_id
    for job_id in _ordered_waiting_ids():
        job = JOBS[job_id]
        if job.priority == "paid":
            if len(_active_paid_job_ids) >= MAX_ACTIVE_PAID_JOBS:
                break
            _active_paid_job_ids.add(job_id)
        elif not _active_paid_job_ids and _active_job_id is None:
            _active_job_id = job_id
        else:
            break
        _pending_job_ids.remove(job_id)
        asyncio.create_task(_run_job(job))


def _is_cloud_tasks_dispatch(request: Request) -> bool:
    return request.headers.get("x-translation-dispatch-mode", "").strip().lower() == "cloud-tasks"


def _job_from_snapshot(state: dict) -> Job:
    if state.get("version") != 1:
        raise RuntimeError("Unsupported durable translation metadata version")
    directory = JOBS_DIR / state["id"]
    input_name = state["input_name"]
    if _storage is not None:
        _storage.key(state["id"], input_name)
    fields = {
        key: value
        for key, value in state.items()
        if key not in {"version", "unit_version", "input_name", "providers_used"}
    }
    units = state.get("unit_version", 1)
    if units not in (1, 2):
        raise RuntimeError("Unsupported durable billing units")
    if units == 1:
        for key in ("minutes", "consumed_minutes", "released_minutes"):
            if fields.get(key) is not None:
                fields[key] *= 60
    return Job(
        dir=directory,
        input_path=directory / input_name,
        email=None,
        providers_used=set(state.get("providers_used", [])),
        **fields,
    )


async def _load_job_from_storage(job_id: str, *, force_refresh: bool = False) -> Job | None:
    if _storage is None or not re.fullmatch(r"[a-f0-9]{32}", job_id):
        return JOBS.get(job_id)
    existing = JOBS.get(job_id)
    if existing is not None and (not force_refresh or existing.worker_active):
        return existing
    state = await asyncio.to_thread(_storage.load_snapshot, job_id)
    if not state:
        return existing
    job = _job_from_snapshot(state)
    if job.stage not in {"done", "failed", "removed"} and job.owner_id:
        await _fail_if_lease_lapsed(job)
    JOBS[job_id] = job
    return job


async def _fail_if_lease_lapsed(job: Job) -> None:
    """The process that ran this job died and billing has released its hold."""
    try:
        billing = await _billing_request("job-recovery", job.owner_id, job.id)
    except Exception:
        log.warning("Could not check the lease for job %s", job.id)
        return
    if billing.get("lease_lapsed") is not True:
        return
    job.stage, job.error, job.finished = "failed", LEASE_LOST_MESSAGE, time.time()
    job.billing_checked = billing.get("state") in {"released", "cancelled"}
    job.billing_released = billing.get("billing_released") is True
    job.billing_refunded = billing.get("billing_refunded") is True
    job.consumed_minutes, job.released_minutes = 0, job.minutes
    await asyncio.to_thread(_persist_job, job)
    await _save_history(job)


@router.post("/internal/tasks/run-job")
async def run_cloud_task_job(request: Request):
    """Execute a queued translation synchronously inside a Cloud Tasks HTTP request."""
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(400, "Invalid Cloud Tasks payload.")
    job_id = str(payload.get("jobId") or "").strip() if isinstance(payload, dict) else ""
    if not re.fullmatch(r"[a-f0-9]{32}", job_id):
        raise HTTPException(400, "A valid 32-character hex jobId is required.")

    job = JOBS.get(job_id)
    if job is None:
        job = await _load_job_from_storage(job_id)
    if job is None:
        raise HTTPException(404, "Translation job snapshot not found.")
    if job.stage in {"done", "failed", "removed"}:
        return {"job_id": job.id, "stage": job.stage, "progress": job.progress, "skipped": True}

    job.dir.mkdir(parents=True, exist_ok=True)
    if not job.input_path.exists():
        if _storage is None:
            raise HTTPException(503, "Durable media storage is not initialized.")
        await asyncio.to_thread(_storage.download, job, job.input_path)
    if not job.input_path.exists():
        raise HTTPException(404, "Translation input media not found in durable storage.")

    if job.worker_active:
        return {"job_id": job.id, "stage": job.stage, "progress": job.progress, "skipped": True}
    JOBS[job.id] = job
    log.info("cloud_task_start job=%s owner=%s target=%s", job.id, job.owner_id, job.target_lang)
    await _run_job(job, direct_task=True)
    log.info("cloud_task_finish job=%s stage=%s progress=%.2f", job.id, job.stage, job.progress)
    return {"job_id": job.id, "stage": job.stage, "progress": job.progress}


async def _run_job(job: Job, *, direct_task: bool = False) -> None:
    global _active_job_id
    # Also permit direct invocation by existing internal callers/tests. Normal
    # requests reserve this slot synchronously in _start_next_job before the
    # task is scheduled, so BackgroundTasks cannot reorder accepted jobs.
    # Cloud Tasks (direct_task=True) manages concurrency at the queue & Cloud Run level.
    if not direct_task:
        if job.priority == "paid":
            if job.id not in _active_paid_job_ids and len(_active_paid_job_ids) < MAX_ACTIVE_PAID_JOBS:
                _active_paid_job_ids.add(job.id)
            active_id = job.id if job.id in _active_paid_job_ids else None
        else:
            if _active_job_id is None:
                _active_job_id = job.id
            active_id = _active_job_id
        if active_id != job.id:
            return
    duplicate = False
    try:
        if job.cancelled.is_set():
            return
        job.worker_active = True
        heartbeat_stop = asyncio.Event()
        heartbeat_task = None
        try:
            start_error = None
            try:
                decision = await _start_reservation(job)
            except Exception as error:
                decision, start_error = "unavailable", error
            if decision == "duplicate":
                # Touch nothing: releasing here would free the other run's hold.
                duplicate = True
                return
            if decision == "lapsed":
                raise PipelineError(LEASE_LOST_MESSAGE)
            if start_error is not None:
                raise start_error
            heartbeat_task = asyncio.create_task(_lease_heartbeat_loop(job, heartbeat_stop))
            await asyncio.to_thread(_process, job)
            if job.cancelled.is_set():
                raise JobCancelled()
            if job.stop_requested and not job.partial:
                # Stop racing the final render: the complete output is already
                # saved, so all its original-duration content is completed.
                job.partial = True
                job.completed_duration_sec = job.duration
            # Never charge for a result that only exists in /tmp.
            job.record_stage_elapsed()
            job.stage, job.finished = "settling", time.time()
            if _storage is not None:
                with _finishing_measure(job, "media_upload"):
                    from audio_output import output_name
                    await asyncio.to_thread(_storage.upload, job, job.dir / output_name(job))
                    if job.audio_only:
                        for name in ("preview.m4a", "original-preview.m4a"):
                            if (job.dir / name).exists():
                                await asyncio.to_thread(_storage.upload, job, job.dir / name)
                if job.add_subtitles:
                    for name in ("captions.vtt", "subtitles.srt", *(("download.mp4",) if not job.audio_only else ())):
                        await asyncio.to_thread(_storage.upload, job, job.dir / name)
                with _finishing_measure(job, "state_persistence"):
                    await asyncio.to_thread(_persist_job, job)
            with _finishing_measure(job, "billing_confirmation"):
                settled = await _settle_and_acknowledge(job)
            if not settled:
                if job.lease_lost.is_set():
                    raise PipelineError(LEASE_LOST_MESSAGE)
                raise JobCancelled()
            if job.stop_requested and not job.partial:
                job.partial = True
                job.completed_duration_sec = job.duration
                if not await _settle_and_acknowledge(job):
                    raise JobCancelled()
            job.record_stage_elapsed()
            job.stage, job.progress, job.finished = "done", 1.0, time.time()
            # Once billing acknowledges a debit, don't turn a storage outage
            # into a failure. Retry the same snapshot; restart also recovers it.
            while _storage is not None:
                try:
                    await asyncio.to_thread(_persist_job, job)
                    break
                except Exception:
                    log.exception("Completed job metadata is awaiting durable sync")
                    await asyncio.sleep(1)
            await _save_history(job)
            if not job.audio_only:
                from subtitle_renders import prepare
                try:
                    prepare(job)
                except Exception:
                    log.exception("Background subtitle preparation could not be queued job=%s", job.id)
        except JobStopped:
            job.partial = True
            job.completed_duration_sec = 0
            # Retain the confirmed cancellation summary; don't disappear the
            # card or report released credits until the ledger confirms them.
            while True:
                try:
                    result = await _billing_request("settle/partial", job.owner_id, job.id,
                        completedDurationSec=0, sourceLang=job.detected_language or job.source_lang,
                        targetLang=job.target_lang, addSubtitles=job.add_subtitles, subtitlesOnly=job.subtitles_only)
                    if result["state"] == "cancelled":
                        job.consumed_minutes = result["consumedMinutes"]
                        job.released_minutes = result["releasedMinutes"]
                        break
                except Exception:
                    log.warning("Stopped translation is awaiting credit release")
                await asyncio.sleep(1)
            _fail(job, "Translation cancelled before any translated portion was ready.")
            await _save_history(job)
        except JobCancelled:
            job.cancelled.set()
        except (PipelineError, TranslationError, SpeechServiceError) as e:
            if not job.cancelled.is_set():
                _fail(job, str(e))
                await _save_history(job)
        except Exception as error:
            if not job.cancelled.is_set():
                from provider_failures import sanitize
                log.error("job %s failed type=%s detail=%s", job.id, type(error).__name__, sanitize(str(error)))
                _fail(job, sanitize(str(error)) or "Translation could not be completed.")
                await _save_history(job)
        finally:
            heartbeat_stop.set()
            if heartbeat_task is not None:
                heartbeat_task.cancel()
                try:
                    await heartbeat_task
                except asyncio.CancelledError:
                    pass
            job.worker_active = False
            if job.cancelled.is_set():
                if _storage is not None:
                    await asyncio.to_thread(_storage.delete, job)
                shutil.rmtree(job.dir, ignore_errors=True)
                if not job.dir.exists() and JOBS.get(job.id) is job:
                    JOBS.pop(job.id, None)
                    await _save_history(job, removed=True)
            if job.stage != "done" and not duplicate:
                released = await _release_credit_hold(job)
                no_charge = job.billing_released if job.billing_checked else released in {"released", "cancelled"}
                job.billing_checked = True
                if no_charge:
                    job.billing_released = True
                    job.released_minutes = job.minutes
                    job.consumed_minutes = 0
                await asyncio.to_thread(_persist_job, job)
                await _save_history(job)
    finally:
        if job.finished is not None and not direct_task:
            asyncio.create_task(_expire_finished_job(job))
        if not direct_task:
            if _active_job_id == job.id:
                _active_job_id = None
            _active_paid_job_ids.discard(job.id)
            _start_next_job()


async def _expire_finished_job(job: Job) -> None:
    """Remove the server copy on time even if no one requests another job."""
    await asyncio.sleep(max(0, job.finished + RESULT_TTL_SEC - time.time()))
    while JOBS.get(job.id) is job and job.finished and time.time() >= job.finished + RESULT_TTL_SEC:
        try:
            if await asyncio.to_thread(_remove_job, job.id):
                return
        except Exception:
            log.exception("Expired job media cleanup will retry")
        await asyncio.sleep(5)


def _fail(job: Job, message: str) -> None:
    from provider_failures import sanitize
    job.stage, job.error, job.finished = "failed", sanitize(message), time.time()
    _persist_job(job)
    for p in job.dir.glob("*"):
        if p != job.input_path and p.is_file():
            p.unlink(missing_ok=True)


def _audio_filter(job: Job) -> str:
    duration = max(job.completed_duration_sec if job.partial else job.duration,
                   job.dub_cursor_samples / SR)
    volume = ORIGINAL_VOLUME if job.original_audio_percent is None else job.original_audio_percent / 100
    if (job.audio_mode == "mute" and job.original_audio_percent is None) or volume == 0:
        return f"[1:a:0]atrim=duration={duration:.3f},asetpts=PTS-STARTPTS[a]"
    if job.audio_mode == "overlay" or job.original_audio_percent is not None:
        return f"[0:a:0]volume={volume}[bg];[bg][1:a]amix=inputs=2:duration=longest:normalize=0,atrim=duration={duration:.3f}[a]"
    raise ValueError("Unsupported original audio setting.")


def _process(job: Job) -> None:
    from processing_deadlines import CURRENT as DEADLINE, ProcessingBudget
    budget = job._processing_budget = ProcessingBudget(job.duration)
    deadline_token = DEADLINE.set(budget)
    budget.start()
    from translation_metrics import CURRENT, measure
    metrics_token = CURRENT.set(job.metrics)
    token = PROVIDER_TRACE.set(job.providers_used)
    priority_token = JOB_PRIORITY.set(job.priority)
    from provider_admission import JOB_KEY
    job_key_token = JOB_KEY.set(job.id)
    from translation_v2_protocol import REJECTION_SINK
    def retain_gpt_rejection(record):
        # Keep diagnostics outside media scratch cleanup, and in private
        # durable job storage when available. Never include request headers.
        directory = job.dir.parent/(job.id+"-gpt-rejections")
        directory.mkdir(parents=True,exist_ok=True)
        path = directory/("rejected-gpt-"+uuid.uuid4().hex+".json")
        path.write_text(json.dumps(record,ensure_ascii=False,indent=2))
        if _storage is not None:
            _storage.upload(job,path)
    rejection_token = REJECTION_SINK.set(retain_gpt_rejection)
    access_token = AFRICAN_ACCESS.set(job.african_access)
    price_token = AFRICAN_PRICE.set(max(2, job.confirmed_multiplier) if job.subtitles_only else job.confirmed_multiplier)
    try:
        with measure("processing"):
            _process_inner(job)
    finally:
        budget.closed.set()
        DEADLINE.reset(deadline_token)
        job._processing_budget = None
        job.record_stage_elapsed()
        CURRENT.reset(metrics_token)
        AFRICAN_PRICE.reset(price_token)
        AFRICAN_ACCESS.reset(access_token)
        JOB_PRIORITY.reset(priority_token)
        JOB_KEY.reset(job_key_token)
        REJECTION_SINK.reset(rejection_token)
        PROVIDER_TRACE.reset(token)


@contextmanager
def _finishing_measure(job, name):
    started = time.monotonic()
    try:
        yield
    finally:
        elapsed = time.monotonic()-started
        job.dub_stats.setdefault("finishing", {})[name+"_seconds"] = round(elapsed, 4)
        log.info("Finishing timing job=%s step=%s seconds=%.4f", job.id, name, elapsed)


def _process_inner(job: Job) -> None:
    d = job.dir
    check_cancelled = lambda: _check_cancelled(job)

    _check_cancelled(job)
    job.set("extracting", 0.02)
    if not _has_audio(job.input_path):
        raise PipelineError("This video has no sound to translate.")
    speech_wav = d / "speech.wav"
    _ffmpeg("-i", job.input_path, "-vn", "-ac", "1", "-ar", "16000", speech_wav, job=job)

    job.set("transcribing", 0.08)
    check_cancelled()
    language_result = {}
    utts = [Utterance(**u) for u in job.prepared_utterances] if job.prepared_utterances else [
        u for u in transcribe_utterances(
            speech_wav,
            job.source_lang,
            check_cancelled=check_cancelled,
            language_result=language_result,
            assign_genders=False,
        )
        if u.text.strip()
    ]
    _check_cancelled(job)
    if not utts:
        raise PipelineError("No speech was found in this video.")
    utts.sort(key=lambda u: u.start)
    # Quote validation does not depend on voice gender. Run it concurrently,
    # but join gender analysis before any translation/grammar or speech calls.
    from pipeline import _assign_genders
    from fast_line_gender import ENGINE
    current = all(u.gender_evidence.get("engine") == ENGINE
                  and not u.gender_evidence.get("fallback") for u in utts)
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="speaker-gender") as pool:
        gender = None if current else pool.submit(copy_context().run, _assign_genders, speech_wav, utts)
        job.detected_language = language_result.get("language") or job.detected_language or (job.source_lang if job.source_lang != "auto" else None)
        actual = translation_quote(job.duration, job.detected_language or job.source_lang, job.target_lang, job.add_subtitles, job.subtitles_only)
        # Installed old clients cannot silently authorize a higher detected-source price.
        if not job.correction_of and job.owner_id and actual["minutes"] != job.minutes:
            raise PipelineError("The detected spoken language changes the cost. Check the language and cost again before translating.")
        job.subtitles_only = actual["subtitles_only"]
        job.add_subtitles = actual["add_subtitles"]
        if gender is not None:
            gender.result()
    _check_cancelled(job)

    job.set("translating", 0.35)
    check_cancelled()
    delivery_notes: list[str] = []
    steps: list[dict] = []
    from translation_v2 import enabled as v2_enabled
    from translation_v2_streaming import enabled as streaming_enabled, prepare_and_dub
    streaming = v2_enabled() and streaming_enabled(job)
    track = np.zeros(int(math.ceil(job.duration * SR)) + SR, dtype=np.float32)
    if streaming:
        utts = prepare_and_dub(job, utts, track, check_cancelled)
    elif v2_enabled():
        from translation_v2_jobs import prepare
        utts, lines, delivery_notes = prepare(job, utts, check_cancelled)
    else:
        lines = translate_texts(
            [u.text for u in utts],
            job.target_lang,
            job.detected_language or job.source_lang,
            check_cancelled=check_cancelled,
            delivery_notes=delivery_notes,
            step_details=steps,
            **({"available_seconds": [max(0.0, (utts[i + 1].start if i + 1 < len(utts) else job.duration) - u.start)
                                      for i, u in enumerate(utts)]} if not job.subtitles_only else {}),
        )
        _check_cancelled(job)
        if len(lines) != len(utts):
            raise RuntimeError(f"translation returned {len(lines)} lines for {len(utts)} utterances")
        if len(delivery_notes) != len(lines):
            raise RuntimeError("translation delivery notes were not aligned with dialogue lines")
        job.transcript = [
            {"start": float(u.start), "end": float(u.end), "text": line, "original": u.text,
             "speaker": u.speaker, "gender": u.gender,
             "steps": {"transcription": {"provider": u.stt_provider or "unknown", "output": u.text},
                       **(steps[i] if i < len(steps) else {}),
                       "speech": {"provider": voice_provider(job.target_lang), "input": line}}}
            for i, (u, line) in enumerate(zip(utts, lines))
        ]

    if not streaming:
        job.set("dubbing", 0.45)
    try:
        if not job.subtitles_only:
            if not streaming:
                _dub_lines(track, utts, lines, delivery_notes, job, check_cancelled)
            job.voice_provider = voice_provider(job.target_lang)
        else:
            with job.segment_lock:
                if not job.stop_requested:
                    job.completed_lines = len(utts)
                    job.completed_duration_sec = job.duration
    finally:
        log.info("Dubbing timing job=%s sped_up_lines=%d shortened_lines=%d shifted_lines=%d max_drift_seconds=%.3f",
                 job.id, job.dub_stats["sped_up_lines"], job.dub_stats["shortened_lines"],
                 job.dub_stats["shifted_lines"], job.dub_stats["max_drift_seconds"])
    from translation_v2_jobs import uses_v2
    if uses_v2(job) and not job.subtitles_only:
        from translation_v2_overflow import repair_overflow
        repair_overflow(job, utts, track, check_cancelled)
    if job.stop_requested:
        if job.stop_completed_lines is not None:
            job.completed_lines = job.stop_completed_lines
            job.completed_duration_sec = job.stop_completed_duration_sec or 0
            job.dub_cursor_samples = job.stop_dub_cursor_samples or 0
        if not job.completed_lines:
            raise JobStopped()
        job.partial = True
        job.completed_duration_sec = (job.duration if job.completed_lines == len(utts)
                                      else min(job.duration, float(utts[job.completed_lines - 1].end)))
        job.transcript = job.transcript[:job.completed_lines]
        output_seconds = max(job.completed_duration_sec, job.dub_cursor_samples / SR)
        track = track[:int(math.ceil(output_seconds * SR))]
    np.clip(track, -1.0, 1.0, out=track)
    dub_wav = d / "dub.wav"
    _write_wav(dub_wav, track)

    job.set("mixing", 0.88)
    from audio_output import output_name
    out = d / output_name(job)
    # Stretch moving frames over all completed audio. Length is an admin flag,
    # never a reason to truncate, freeze a tail or reject completed dialogue.
    overflow = max(0.0, job.dub_cursor_samples / SR - job.duration)
    from translation_v2_jobs import uses_v2
    v2 = uses_v2(job)
    from translation_v2_overflow import allowance
    job.dub_stats["over_length"] = overflow > allowance(job.duration)
    job.dub_stats["over_length_seconds"] = round(overflow, 3)
    job.dub_stats["length_allowance_seconds"] = allowance(job.duration)
    from video_render import render
    render(job, dub_wav, out, overflow)
    with _finishing_measure(job, "output_verification"):
        rendered_duration = _probe_duration(out)
    if rendered_duration is None:
        raise PipelineError("The rendered video duration could not be measured.")
    job.dub_stats["output_duration_seconds"] = rendered_duration
    job.dub_stats["over_length"] = rendered_duration > job.duration + allowance(job.duration)
    job.dub_stats["over_length_seconds"] = round(max(0, rendered_duration - job.duration), 3)
    keep = {out, job.input_path}
    if job.audio_only:
        keep.update({d / "preview.m4a", d / "original-preview.m4a"})
    if job.add_subtitles:
        from processing_deadlines import timeout
        probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                                "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate:format=duration", "-of", "json", str(out)],
                               capture_output=True, text=True, check=True, timeout=timeout(30))
        probed = json.loads(probe.stdout)
        streams = probed["streams"]
        size = display_size(streams[0]) if streams else (1280, 720)
        write_captions(d, job.transcript, job.target_lang, job.subtitles_only, size,
                       float(probed.get("format", {}).get("duration") or job.duration or 0) or None,
                       job.subtitle_position, job.subtitle_size)
        burned = d / "download.mp4"
        burn_inputs = ["-i", out] if streams else [
            "-f", "lavfi", "-i", "color=c=black:s=1280x720:r=24", "-i", out]
        if not job.audio_only:
            from subtitle_renders import encode, RENDER_VERSION
            encode(job, out, d, burned, float(probed.get("format", {}).get("duration") or job.duration))
            job.subtitle_render_version = RENDER_VERSION
            keep.add(burned)
        keep.update({d / "captions.vtt", d / "subtitles.srt"})

    _check_cancelled(job)
    # Keep original and translated media together until the same expiry so
    # playback switching and the one-time language correction remain possible.
    with _finishing_measure(job, "cleanup"):
        for p in d.glob("*"):
            if p not in keep:
                p.unlink(missing_ok=True)

    _check_cancelled(job)
    log.info("Translation stage timing job=%s stage=mixing seconds=%.2f",
             job.id, time.monotonic() - job.stage_started)


def _dub_lines(track, utts, lines, delivery_notes, job, check_cancelled, *, wait_for_line=None) -> None:
    # Initial speech calls use the same voices, at most three in flight.
    # Batches bound paid work on failure/cancel; context exit waits for any
    # provider call already in flight before settlement or media cleanup.
    if job.stop_requested:
        return
    if wait_for_line is not None:
        from translation_v2_streaming import dub_ready_lines
        return dub_ready_lines(track, utts, lines, delivery_notes, job, check_cancelled, wait_for_line)
    from translation_v2_jobs import uses_v2
    from translation_v2_voice import checked_voice
    if uses_v2(job):
        # Non-streaming/single-line modes share the same parallel fitting path,
        # not the legacy three-at-a-time, cursor-dependent repair behavior.
        from translation_v2_streaming import dub_ready_lines
        def ready(index):
            if check_cancelled:
                check_cancelled()
        def subscribe(callback):
            if callback:
                for index in range(len(utts)):
                    callback(index)
        ready.subscribe = subscribe
        ready.abort = lambda: None
        return dub_ready_lines(track, utts, lines, delivery_notes, job,
                               check_cancelled or (lambda: _check_cancelled(job)), ready)
    synthesize = checked_voice if uses_v2(job) else synthesize_speech
    prepare_speech_voices(str(job.dir), job.target_lang,
                         [u for u, text in zip(utts, lines) if text.strip()],
                         check_cancelled)
    def voice_check():
        if check_cancelled:
            check_cancelled()
        if job.stop_requested:
            raise JobStopped()

    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="dub") as pool:
        for first in range(0, len(utts), 3):
            _check_cancelled(job)
            if job.stop_requested:
                return
            futures = {}
            submitted_end = first
            for i in range(first, min(first + 3, len(utts))):
                if job.stop_requested:
                    break
                submitted_end = i + 1
                if lines[i].strip():
                    u = utts[i]
                    futures[i] = pool.submit(
                        copy_context().run, synthesize, lines[i], job.target_lang, u.speaker, u.gender,
                        job.dir / f"tts_{i:04d}", check_cancelled=voice_check,
                        delivery_note=delivery_notes[i],
                        **({"step_details": job.transcript[i]} if i < len(job.transcript) else {}),
                    )
            for i in range(first, submitted_end):
                _check_cancelled(job)
                if job.stop_requested:
                    return
                if i in futures:
                    try:
                        tts_path = futures[i].result()
                        _check_cancelled(job)
                        # Merge in dialogue order on one thread: overlapping lines
                        # must not concurrently mutate the NumPy track.
                        _place_line(track, utts[i], lines[i], i, utts, job,
                                    voice_check, tts_path=tts_path, delivery_note=delivery_notes[i])
                    except Exception:
                        if not job.stop_requested or job.cancelled.is_set():
                            raise
                        # A failed in-flight segment is not completed content.
                        # Keep the contiguous playable prefix; don't bill it or
                        # skip over it to deliver a video with untranslated gaps.
                        if not job.completed_lines:
                            raise JobStopped() from None
                        return
                with job.segment_lock:
                    if job.stop_requested:
                        return
                    _mark_completed_line(job, i, utts)
                _schedule_history(job)


def _mark_completed_line(job, i, utts):
    job.progress = 0.45 + 0.40 * (i + 1) / len(utts)
    job.completed_lines = i + 1
    job.completed_duration_sec = job.duration if i + 1 == len(utts) else min(job.duration, float(utts[i].end))
    if getattr(job, "_streaming_translation", False):
        from translation_v2_streaming import progress
        progress(job)


def _place_line(
    track: np.ndarray,
    u,
    text: str,
    i: int,
    utts: list,
    job: Job,
    check_cancelled: Callable[[], None] | None = None,
    *,
    delivery_note: str | None = None,
    tts_path: Path | None = None,
) -> None:
    """Fit one line, then serialize placement globally, including across speakers."""
    _check_cancelled(job)
    from translation_v2_jobs import uses_v2
    from translation_v2_voice import max_tempo as v2_max_tempo, checked_voice, shorter_line
    v2 = uses_v2(job)
    synthesize = checked_voice if v2 else synthesize_speech
    tts_path = tts_path or synthesize(
        text,
        job.target_lang,
        u.speaker,
        u.gender,
        job.dir / f"tts_{i:04d}",
        check_cancelled=check_cancelled or (lambda: _check_cancelled(job)),
        delivery_note=delivery_note or "",
        **({"step_details": job.transcript[i]} if v2 else {}),
    )
    _check_cancelled(job)

    # The line may run into silence after the speaker stops, up to the next utterance
    slot_end = utts[i + 1].start if i + 1 < len(utts) else job.duration
    available = max(0.0, slot_end - u.start)
    # Reserve the requested breath gap, without claiming a zero-time line has time.
    slot = max(available - VOICE_GAP_SECONDS, 1 / SR)
    if v2:
        from translation_v2_overflow import allowance
        requested = max(0, int(round(u.start * SR)))
        scheduled = max(requested, job.dub_cursor_samples + int(round(VOICE_GAP_SECONDS * SR))
                        if job.dub_cursor_samples else requested)
        deadline = min(job.duration + allowance(job.duration), slot_end + allowance(job.duration))
        slot = max(1 / SR, min(slot, deadline - scheduled / SR))
    tempo = 1.0
    accelerated = False
    max_tempo = v2_max_tempo() if v2 else MAX_TEMPO

    def fit(path):
        nonlocal tempo, accelerated
        decoded = _decode(path)
        needed = len(decoded) / SR
        tempo = min(needed / slot, max_tempo) if needed > slot * 1.02 else 1.0
        if v2 and scheduled / SR - u.start > allowance(job.duration):
            # A long source slot is not spare time when earlier voices have
            # already consumed it. Use the permitted cap to recover backlog.
            tempo = max_tempo
        accelerated = tempo > 1
        if accelerated:
            decoded = _decode(path, tempo=tempo)
        return decoded

    audio = fit(tts_path)
    attempts = 0
    successful_shortening = 0
    shortening_rejected = False
    if v2:
        prior_retry = job.transcript[i]["steps"]["translation"].get("timing_retry")
        fitted = job.transcript[i]["steps"]["translation"].get("independent_fitting", {})
        attempts = fitted.get("candidate_attempts", 0)
        successful_shortening = int(job.transcript[i]["steps"]["translation"].get("short_version_used", False))
        if prior_retry:
            attempts = max(attempts, min(2, prior_retry.get("attempts", 1)))
            successful_shortening = max(successful_shortening, int(prior_retry.get("kept", False)))
        # A late start alone is not a reason to regenerate audio that already
        # fits the actual allowed end. Drift remains audited/flagged below.
        while (not v2 and not job.transcript[i]["steps"]["translation"].get("independent_fitting_complete")
               and attempts < 2 and (scheduled + len(audio)) / SR > deadline and not job.stop_requested):
            attempts += 1
            budget_seconds = max(.1, deadline - scheduled / SR) * max_tempo
            word_budget = max(1, min(len(text.split()) - 1, int(budget_seconds * 2.5)))
            if attempts == 2:
                word_budget = max(1, int(word_budget * .8))
            accepted_tempo, accepted_accelerated = tempo, accelerated
            accepted_speech = deepcopy(job.transcript[i]["steps"].get("speech", {}))
            kept_candidate = False
            try:
                candidate = shorter_line(job, i, u, text, budget_seconds,
                                         check_cancelled or (lambda: _check_cancelled(job)),
                                         word_budget=word_budget)
                candidate_path = checked_voice(
                    candidate, job.target_lang, u.speaker, u.gender,
                    job.dir / f"tts_{i:04d}_short_{attempts}", check_cancelled=check_cancelled,
                    delivery_note=delivery_note or "", step_details=job.transcript[i])
                candidate_audio = fit(candidate_path)
                if len(candidate_audio) < len(audio):
                    text, tts_path, audio = candidate, candidate_path, candidate_audio
                    job.transcript[i]["text"] = text
                    job.transcript[i]["steps"]["translation"]["output"] = text
                    successful_shortening += 1
                    kept_candidate = True
            except (TranslationError, ValueError, httpx.HTTPError, SpeechServiceError, subprocess.CalledProcessError):
                _check_cancelled(job)
                shortening_rejected = True
                log.info("Keeping complete accepted speech after optional rewrite rejection job=%s line=%d attempt=%d",
                         job.id, i, attempts)
            finally:
                if not kept_candidate:
                    tempo, accelerated = accepted_tempo, accepted_accelerated
                    job.transcript[i]["steps"]["speech"] = accepted_speech
    while not v2 and tempo >= MAX_TEMPO and len(audio) / SR > slot * 1.15 and attempts < 2 and not job.stop_requested:
        _check_cancelled(job)
        attempts += 1
        notes, steps = [], []
        try:
            shortened = translate_texts(
                [u.text], job.target_lang, job.detected_language or job.source_lang,
                check_cancelled=check_cancelled,
                available_seconds=[max(0.0, available - VOICE_GAP_SECONDS)], previous_translations=[text],
                delivery_notes=notes, step_details=steps,
            )
            if len(shortened) != 1 or len(notes) != 1:
                raise TranslationError("Shortened dialogue was not aligned.")
        except (TranslationError, httpx.HTTPError, SpeechServiceError):
            # This is optional timing optimization, not the initial translation
            # check. Keep the accepted complete text/audio; never dub rejected text.
            if check_cancelled:
                check_cancelled()
            shortening_rejected = True
            log.info("Keeping accepted complete dialogue after shortening rejection job=%s line=%d", job.id, i)
            break
        successful_shortening += 1
        text = shortened[0]
        if i < len(job.transcript):
            job.transcript[i]["text"] = text
            job.transcript[i]["steps"].update(steps[0] if steps else {})
        tts_path = synthesize_speech(
            text, job.target_lang, u.speaker, u.gender,
            job.dir / f"tts_{i:04d}_short_{attempts}", check_cancelled=check_cancelled,
            delivery_note=delivery_note if delivery_note is not None else notes[0],
            **({"step_details": job.transcript[i]} if i < len(job.transcript) else {}),
        )
        _check_cancelled(job)
        audio = fit(tts_path)

    _check_cancelled(job)
    with job.segment_lock:
        if job.stop_requested:
            return
        requested = max(0, int(round(u.start * SR)))
        start = max(requested, job.dub_cursor_samples + int(round(VOICE_GAP_SECONDS * SR))
                    if job.dub_cursor_samples else requested)
        end = start + len(audio)
        if end > len(track):
            track.resize(end, refcheck=False)
        # Assignment is deliberate: translated speech must never be mixed on top.
        track[start:end] = audio
        job.dub_cursor_samples = end
        job.dub_stats["sped_up_lines"] += int(accelerated)
        job.dub_stats["shortened_lines"] += int(successful_shortening > 0)
        job.dub_stats["shifted_lines"] += int(start > requested)
        drift = max((start - requested) / SR, end / SR - slot_end, 0.0)
        job.dub_stats["max_drift_seconds"] = max(job.dub_stats["max_drift_seconds"], drift)
        if i < len(job.transcript):
            job.transcript[i]["steps"]["speech"]["input"] = text
            job.transcript[i]["timing"] = {
                "available_seconds": available, "start": start / SR, "end": end / SR,
                "tempo": tempo, "shortening_attempts": attempts, "shortening_rejected": shortening_rejected,
                "drift_seconds": (start - requested) / SR,
                **({"flagged": drift > 2, "max_drift_seconds": drift,
                    "reason": "over_length_after_budgeted_rewrites" if drift > 2 else ""}
                   if v2 else {}),
            }
        _mark_completed_line(job, i, utts)


# ---------------------------------------------------------------- ffmpeg helpers

def _ffmpeg(*args, job: Job) -> None:
    from processing_deadlines import ffmpeg
    ffmpeg(args, lambda: _check_cancelled(job))


def _probe_duration(path: Path) -> float | None:
    from processing_deadlines import timeout
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        capture_output=True, text=True, timeout=timeout(30),
    )
    try:
        return float(r.stdout.strip())
    except ValueError:
        return None


def _has_audio(path: Path) -> bool:
    from processing_deadlines import timeout
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, timeout=timeout(30),
    )
    return bool(r.stdout.strip())


def _decode(path: Path, tempo: float = 1.0) -> np.ndarray:
    from processing_deadlines import timeout
    af = f"atempo={tempo:.3f}" if tempo > 1.001 else "anull"
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-af", af, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"],
        capture_output=True, check=True, timeout=timeout(60),
    ).stdout
    return np.frombuffer(raw, dtype=np.float32)


def _write_wav(path: Path, samples: np.ndarray) -> None:
    pcm = (samples * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


# ---------------------------------------------------------------- housekeeping

def _get(job_id: str) -> Job:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "This translation has expired or doesn't exist.")
    return job


def _sweep() -> None:
    """Delete expired results and abandoned jobs. Cheap enough to run on every request."""
    now = time.time()
    for upload_id, intent in list(UPLOAD_INTENTS.items()):
        if now - intent.created > STALE_JOB_SEC:
            UPLOAD_INTENTS.pop(upload_id, None)
    for job_id, job in list(JOBS.items()):
        expired = job.finished and now - job.finished > RESULT_TTL_SEC
        stale_terminal = (
            job.stage in {"done", "failed"}
            and job.finished is None
            and now - job.created > STALE_JOB_SEC
        )
        if expired or stale_terminal:
            try:
                _remove_job(job_id)
            except Exception:
                # A storage outage must not stop all users polling their jobs.
                # Expired records are denied by _get_owned until cleanup retries.
                log.exception("Expired job media cleanup is temporarily unavailable")

def storage_ready() -> bool:
    return _storage_ready

async def restore_jobs() -> None:
    """Run only after the billing generation has recovered old reservations."""
    global _history_loop
    _history_loop = asyncio.get_running_loop()
    await asyncio.to_thread(initialize_storage)
    if os.getenv("K_SERVICE"):
        # Multi-instance Cloud Run: never mark another instance's live GCS job
        # snapshots as failed on cold start. Jobs are loaded on demand from GCS,
        # and orphan recovery is owned by PostgreSQL reservation leases.
        return
    snapshots = await asyncio.to_thread(lambda: list(_storage.snapshots()))
    for state in snapshots:
        if state.get("version") != 1:
            raise RuntimeError("Unsupported durable translation metadata version")
        directory = JOBS_DIR / state["id"]
        input_name = state["input_name"]
        _storage.key(state["id"], input_name)
        fields = {key: value for key, value in state.items()
                  if key not in {"version", "unit_version", "input_name", "providers_used"}}
        units = state.get("unit_version", 1)
        if units not in (1, 2):
            raise RuntimeError("Unsupported durable billing units")
        if units == 1:
            for key in ("minutes", "consumed_minutes", "released_minutes"):
                if fields.get(key) is not None:
                    fields[key] *= 60  # Preserve old charges; never reprice history.
        job = Job(dir=directory, input_path=directory / input_name, email=None,
                  providers_used=set(state.get("providers_used", [])), **fields)
        # Removed records contain no transcript and must finish deleting media.
        if job.stage == "removed":
            await asyncio.to_thread(_storage.delete, job)
            shutil.rmtree(directory, ignore_errors=True)
            continue
        # Includes guest owners; this endpoint checks deleted accounts as well.
        billing = await _billing_request("job-recovery", job.owner_id, job.id)
        job.billing_checked = billing.get("state") in {"released", "cancelled", "settled"}
        if "billing_released" in billing:
            job.billing_released = billing["billing_released"] is True
        job.billing_refunded = billing.get("billing_refunded") is True
        expired = job.finished is not None and time.time() >= job.finished + RESULT_TTL_SEC
        if billing.get("account_deleted") or expired:
            await asyncio.to_thread(_storage.delete, job)
            shutil.rmtree(directory, ignore_errors=True)
            await _save_history(job, removed=True)
            continue
        # The output and 'settling' snapshot precede the debit/ack. A crash
        # immediately after ack can therefore still recover a paid result.
        if job.stage in {"done", "settling"} and billing.get("state") == "settled":
            from audio_output import output_name
            if not await asyncio.to_thread(_storage.client.exists, _storage.key(job.id, output_name(job))):
                raise RuntimeError("A settled translation's durable output is missing")
            job.stage, job.progress = "done", 1.0
        elif job.stage not in {"failed"}:
            job.stage = "failed"
            job.error = "Translation was interrupted by a server restart. Please try again; your credits are being restored."
            job.finished = time.time()
        JOBS[job.id] = job
        await asyncio.to_thread(_persist_job, job)
        await _save_history(job)
        if job.finished is not None:
            asyncio.create_task(_expire_finished_job(job))

def _persist_job(job: Job) -> None:
    if _storage is not None:
        _storage.save(job)
