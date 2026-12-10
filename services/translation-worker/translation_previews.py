"""Explicit, bounded preparation before the user approves the exact quote.

Previews are not accepted translation jobs and never settle customer credits.
They expire locally after 30 minutes; a restart asks the client to prepare again.
"""
import asyncio
import hashlib
import logging
import os
from dataclasses import asdict, dataclass, field
from pathlib import Path
import shutil
import threading
import time
import uuid
from typing import Literal

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel
from pipeline import AFRICAN_ACCESS, AFRICAN_PRICE, PROVIDER_TRACE, TARGET_NAMES, transcribe_utterances
from translation_policy import quote, base
from translation_metrics import CURRENT, Metrics, measure

router = APIRouter()
PREVIEWS = {}
slots = asyncio.Semaphore(2)
PREVIEW_TTL = 30 * 60
_storage = None


def initialize_preparations():
    global _storage
    from preparation_storage import PreparationStorage
    storage = PreparationStorage()
    restored = storage.restore(preview_root(), PREVIEW_TTL)
    PREVIEWS.clear()
    PREVIEWS.update((value.id, value) for value in restored)
    _storage = storage


async def persist(value, upload=False):
    if _storage is not None:
        await asyncio.to_thread(_storage.save, value, upload)


async def remove_durable(value):
    if _storage is not None:
        await asyncio.to_thread(_storage.remove, value)


async def ensure_local(value):
    if _storage is not None and value.input_name:
        await asyncio.to_thread(_storage.ensure_file, value)


async def admission(value, action):
    from video_jobs import _billing_request
    await _billing_request("preparation-admission", value.owner, value.id,
        preparationAction=action, fingerprint=value.fingerprint, deviceId=value.device)


def discard(value):
    """Never remove a claimed file while a job is copying it."""
    if value.claimed:
        return
    value.cancelled.set()
    if _storage is not None:
        task = asyncio.create_task(remove_durable(value))
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
    if value.admitted:
        value.admitted = False
        task = asyncio.create_task(admission(value, "cancel"))
        # TTL also releases the allowance if delivery fails or the worker stops.
        task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
    if not value.active:
        shutil.rmtree(value.directory, ignore_errors=True)
        if PREVIEWS.get(value.id) is value:
            PREVIEWS.pop(value.id, None)


def preview_root():
    from video_jobs import JOBS_DIR
    # Isolated prepublish workers must not remove another worker's previews.
    namespace = os.getenv("PREPUBLISH_DB_SCHEMA") or os.getenv("NODE_ENV", "development")
    return JOBS_DIR / "previews" / namespace


async def expire(value):
    while not value.cancelled.is_set():
        remaining = value.last_seen + PREVIEW_TTL - time.time()
        if remaining <= 0:
            discard(value)
            return
        await asyncio.sleep(remaining)


@dataclass
class Preview:
    id: str
    owner: str
    directory: Path
    filename: str
    metrics: object = field(default_factory=Metrics, repr=False)
    phase: str = "file_checks"
    duration: float = 0
    detected: str = ""
    source: str = "auto"
    utterances: list = field(default_factory=list)
    providers: set = field(default_factory=set)
    created: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)
    cancelled: threading.Event = field(default_factory=threading.Event)
    active: bool = True
    claimed: bool = False
    fingerprint: str = ""
    device: str = ""
    admitted: bool = False
    input_name: str = ""
    has_video: bool | None = None
    has_audio: bool | None = None
    detection: dict = field(default_factory=dict)


def sweep():
    for key, preview in list(PREVIEWS.items()):
        if time.time() - preview.last_seen >= PREVIEW_TTL:
            discard(preview)


def owned(key, request):
    sweep()
    value = PREVIEWS.get(key)
    if not value or value.owner != request.headers.get("x-translation-user-id") or value.cancelled.is_set():
        raise HTTPException(404, "Prepared file expired. Please check its language and cost again.")
    if value.claimed:
        raise HTTPException(409, "This prepared file has already been submitted.")
    return value


def purge_owner(owner):
    for key, value in list(PREVIEWS.items()):
        if value.owner == owner:
            value.cancelled.set()
            if _storage is not None:
                _storage.remove(value)
            if value.active:
                return False
            shutil.rmtree(value.directory)
            PREVIEWS.pop(key, None)
    return True


async def validate_tracks(preview, add_subtitles=False, subtitles_only=False):
    from audio_output import media_tracks, require_dubbable_tracks
    if preview.has_video is None or preview.has_audio is None:
        await ensure_local(preview)
        original = next(preview.directory.glob("input.*"), None)
        if original is None:
            raise HTTPException(404, "The prepared file expired.")
        tracks = await asyncio.to_thread(media_tracks, original)
        preview.has_video, preview.has_audio = tracks["has_video"], tracks["has_audio"]
    require_dubbable_tracks({"has_video": preview.has_video, "has_audio": preview.has_audio},
                            add_subtitles, subtitles_only)


async def price(preview, request, target, source, add_subtitles, subtitles_only=False):
    from video_jobs import _billing_request
    await validate_tracks(preview, add_subtitles, subtitles_only)
    actual_source = (preview.detected or "auto") if source == "auto" else source
    result = quote(preview.duration, actual_source, target, add_subtitles, subtitles_only)
    started = time.monotonic()
    balance = await _billing_request("quote", preview.owner, "", durationSec=preview.duration,
        sourceLang=actual_source, targetLang=target, addSubtitles=add_subtitles, subtitlesOnly=subtitles_only)
    preview.metrics.observe("quote", started, time.monotonic())
    if preview.cancelled.is_set():
        raise HTTPException(410, "This preparation was replaced or expired. Upload the file again.")
    if balance.get("unit_version") != 2 or balance["minutes"] != result["minutes"] or balance["multiplier"] != result["multiplier"]:
        raise HTTPException(503, "Translation configuration is updating. Please check the cost again.")
    complete = bool(preview.utterances) or bool(preview.detection) or (preview.phase == "ready" and source != "auto")
    confirmation = source == "auto" and bool(preview.detection.get("requires_source_confirmation"))
    return {**balance, "can_translate": bool(balance["can_translate"] and not confirmation),
            "requires_source_confirmation": confirmation,
            "source_candidates": preview.detection.get("source_candidates", []) if confirmation else [],
            "preview_id": preview.id, "duration_sec": preview.duration,
            "preparation_complete": complete,
            "has_video": preview.has_video, "has_audio": preview.has_audio,
            "detected_language": preview.detected or None, "source_lang": actual_source, "target_lang": target,
            "preparation_timings": preview.metrics.snapshot()}

@router.get("/previews/{key}/status")
async def preview_status(key: str, request: Request):
    value = owned(key, request)
    return {"stage": value.phase, "preparation_timings": value.metrics.snapshot()}

@router.get("/previews")
async def list_previews(request: Request):
    sweep()
    owner = request.headers.get("x-translation-user-id", "")
    return {"preparations": [{"preview_id": p.id, "filename": p.filename, "stage": p.phase,
        "expires_at": p.last_seen + PREVIEW_TTL} for p in PREVIEWS.values()
        if p.owner == owner and not p.claimed and not p.cancelled.is_set()]}


@router.delete("/previews")
async def cancel_pending(request: Request):
    owner = request.headers.get("x-translation-user-id", "")
    cancelled = []
    for value in list(PREVIEWS.values()):
        if value.owner == owner and not value.claimed:
            cancelled.append(value.id)
            discard(value)
            await remove_durable(value)
    return {"cancelled": cancelled}


@router.post("/previews/{key}/heartbeat")
async def heartbeat(key: str, request: Request):
    value = owned(key, request)
    value.last_seen = time.time()
    if value.admitted:
        await admission(value, "touch")
    await persist(value)
    return {"expires_at": value.last_seen + PREVIEW_TTL}


@router.post("/previews")
async def prepare(request: Request, file: UploadFile = File(...), target_lang: str = Form(...),
                  source_lang: str = Form("auto"), add_subtitles: bool = Form(False),
                  audio_mode: str = Form("mute"), preparation_id: str | None = Form(None),
                  subtitles_only: bool = Form(False), original_audio_percent: int = Form(0),
                  stage_only: bool = Form(False)):
    from video_jobs import JOBS_DIR, MAX_BYTES, MAX_DURATION_SEC, SIGNED_IN_MAX_BYTES, SIGNED_IN_MAX_DURATION
    from video_jobs import _probe_duration, _has_audio, _ffmpeg, _billing_request
    owner = request.headers.get("x-translation-user-id", "")
    if not owner:
        raise HTTPException(401, "Sign in or restore your guest trial.")
    if base(target_lang) not in TARGET_NAMES or (source_lang != "auto" and base(source_lang) not in TARGET_NAMES):
        raise HTTPException(400, "Choose a supported language.")
    sweep()
    if preparation_id is not None:
        import re
        if not re.fullmatch(r"[a-f0-9]{32}", preparation_id):
            raise HTTPException(400, "Invalid preparation ID.")
        if preparation_id in PREVIEWS:
            raise HTTPException(409, "This preparation already exists.")
    # One pending copy per owner, including uploads abandoned by another tab.
    # Accepted jobs own their own copy and are never cancelled here.
    for previous in list(PREVIEWS.values()):
        if previous.owner == owner and not previous.claimed:
            discard(previous)
    if sum(not p.claimed and not p.cancelled.is_set() for p in PREVIEWS.values()) >= 12:
        raise HTTPException(503, "Uploads are busy right now. Please try uploading again shortly.")
    key = preparation_id or uuid.uuid4().hex
    directory = preview_root() / key
    directory.mkdir(parents=True)
    value = Preview(key, owner, directory, Path(file.filename or "video.mp4").name[:200], source=source_lang)
    value.device = request.headers.get("x-translation-device-id", "")
    metrics_token = CURRENT.set(value.metrics)
    PREVIEWS[key] = value
    asyncio.create_task(expire(value))
    signed_in = request.headers.get("x-translation-signed-in") == "1"
    maximum = SIGNED_IN_MAX_BYTES if signed_in else MAX_BYTES
    original = directory / ("input" + (Path(value.filename).suffix.lower() or ".mp4"))
    value.input_name = original.name
    async def observe_disconnect():
        while True:
            await asyncio.sleep(0.5)
            if await request.is_disconnected():
                value.cancelled.set()
                return
    watcher = asyncio.create_task(observe_disconnect())
    phase = "upload"
    try:
        if _storage is not None:
            await asyncio.to_thread(_storage.remember, key)
        started = time.monotonic()
        size = 0
        fingerprint = hashlib.sha256()
        with original.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                if value.cancelled.is_set():
                    raise HTTPException(409, "Upload was cancelled.")
                size += len(chunk)
                if size > maximum:
                    raise HTTPException(413, "The uploaded file exceeds your file-size limit.")
                output.write(chunk)
                fingerprint.update(chunk)
        value.fingerprint = fingerprint.hexdigest()
        value.metrics.observe("staging_copy", started, time.monotonic())
        started = time.monotonic()
        from media_probe import probe
        phase = "metadata"
        metadata = await asyncio.to_thread(probe, original)
        value.duration = metadata["duration"]
        if not value.duration:
            raise HTTPException(400, "We couldn’t read this file. Please choose another audio or video file.")
        if value.duration > (SIGNED_IN_MAX_DURATION if signed_in else MAX_DURATION_SEC):
            raise HTTPException(400, "Please choose a video or voice note up to 30 minutes long." if signed_in else
                                "Your free trial supports videos and voice notes up to 5 minutes long. Please choose a shorter file.")
        from audio_output import require_dubbable_tracks
        tracks = {k: metadata[k] for k in ("has_video", "has_audio")}
        value.has_video, value.has_audio = tracks["has_video"], tracks["has_audio"]
        require_dubbable_tracks(tracks)
        value.metrics.observe("file_probe", started, time.monotonic())
        if value.cancelled.is_set():
            raise HTTPException(409, "Upload was cancelled.")
        if stage_only:
            # Background upload is storage only. No billing/provider calls.
            value.active = False
            value.phase = "uploaded"
            await persist(value, upload=True)
            return {"preview_id": value.id, "duration_sec": value.duration, "stage": value.phase,
                    **tracks}
        await persist(value, upload=True)
        return await detect_and_price(value, request, target_lang, source_lang, add_subtitles, subtitles_only)
    except HTTPException:
        value.active = False
        discard(value)
        raise
    except asyncio.CancelledError:
        value.cancelled.set()
        value.active = False
        discard(value)
        raise
    except Exception as error:
        # No exception text: provider URLs or headers can contain credentials.
        logging.getLogger(__name__).error(
            "Translation preparation failed phase=%s exception=%s", phase, type(error).__name__)
        value.active = False
        discard(value)
        if phase == "metadata":
            raise HTTPException(503, "Reading this file’s duration and audio tracks took too long or failed. Please try again.") from None
        raise HTTPException(503, "The spoken language and cost could not be checked. Please retry.") from None
    finally:
        CURRENT.reset(metrics_token)
        if watcher:
            watcher.cancel()
        await file.close()

async def detect_and_price(value, request, target, source, add_subtitles, subtitles_only=False):
    from video_jobs import _billing_request
    value.source = source
    await ensure_local(value)
    value.phase = "admission"
    initial_quote = await price(value, request, target, source, add_subtitles, subtitles_only)
    if not initial_quote["can_translate"]:
        # Preserve the owned upload and quote for top-up. No recognition/provider
        # work is admitted until the balance permits it; never call this ready.
        value.active = False
        value.phase = "uploaded"
        return initial_quote
    # Bounded detection only. Full STT and gender inference run after acceptance.
    import math
    import httpx
    from african_languages import AFRICAN_CODES
    from video_jobs import _billing_detail
    prep_rate = 2 if source == "auto" or base(source) in AFRICAN_CODES else 1
    try:
        await admission(value, "reserve")
        value.admitted = True
        await _billing_request("trial-budget", value.owner, value.id,
            operation=f"prep:{value.id}", seconds=max(5, math.ceil(min(value.duration, 50))) * prep_rate)
    except httpx.HTTPStatusError as error:
        raise HTTPException(error.response.status_code, _billing_detail(error.response)) from error
    def check():
        if value.cancelled.is_set():
            raise RuntimeError("Preparation cancelled.")
    def identify():
        check()
        value.phase = "checking_language"
        from progressive_language import detect
        original = next(value.directory.glob("input.*"))
        with measure("language_detection"):
            value.detection = detect(original, value.duration, value.directory, check)
        value.detected = value.detection["language"] or ""
    wait_started = time.monotonic()
    async with slots:
        value.metrics.observe("preparation_queue", wait_started, time.monotonic())
        if source == "auto":
            await asyncio.to_thread(identify)
        else:
            value.detection = {"manual_source": source, "sample_count": 0,
                               "requires_source_confirmation": False}
    check()
    value.phase = "quote"
    # Readiness is detection/manual confirmation, no longer cached transcript.
    value.phase = "ready"
    result = await price(value, request, target, source, add_subtitles, subtitles_only)
    value.active = False
    value.phase = "ready"
    await persist(value)
    return result


class PrepareOptions(BaseModel):
    target_lang: str
    source_lang: str = "auto"
    add_subtitles: bool = False
    audio_mode: Literal["overlay", "mute"] = "mute"
    subtitles_only: bool = False
    original_audio_percent: int = 0


@router.post("/previews/{key}/prepare")
async def prepare_staged(key: str, request: Request, options: PrepareOptions):
    value = owned(key, request)
    if base(options.target_lang) not in TARGET_NAMES or (
        options.source_lang != "auto" and base(options.source_lang) not in TARGET_NAMES
    ):
        raise HTTPException(400, "Choose a supported language.")
    # Invalid options must not destroy an otherwise reusable staged upload.
    await validate_tracks(value, options.add_subtitles, options.subtitles_only)
    if value.active:
        raise HTTPException(409, "This file is already being prepared.")
    if value.phase == "ready":
        return await price(value, request, options.target_lang, options.source_lang, options.add_subtitles, options.subtitles_only)
    if value.phase != "uploaded":
        raise HTTPException(409, "Wait for the background upload to finish.")
    # No await between checking and claiming: concurrent calls cannot duplicate STT.
    value.active = True
    token = CURRENT.set(value.metrics)
    async def watch():
        while True:
            await asyncio.sleep(0.5)
            if await request.is_disconnected():
                value.cancelled.set()
                return
    watcher = asyncio.create_task(watch())
    try:
        return await detect_and_price(value, request, options.target_lang, options.source_lang, options.add_subtitles, options.subtitles_only)
    except BaseException as error:
        value.cancelled.set()
        value.active = False
        discard(value)
        if isinstance(error, (HTTPException, asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
            raise
        logging.getLogger(__name__).error(
            "Staged preparation failed phase=%s exception=%s", value.phase, type(error).__name__)
        raise HTTPException(503, "The spoken language could not be checked. Please retry.") from None
    finally:
        watcher.cancel()
        CURRENT.reset(token)


@router.post("/previews/{key}/quote")
async def preview_quote(key: str, request: Request):
    value = owned(key, request)
    body = await request.json()
    if base(body.get("target_lang", "")) not in TARGET_NAMES or (
        body.get("source_lang", "auto") != "auto" and base(body["source_lang"]) not in TARGET_NAMES
    ):
        raise HTTPException(400, "Choose a supported language.")
    return await price(value, request, body.get("target_lang", ""), body.get("source_lang", "auto"),
                       body.get("add_subtitles") is True, body.get("subtitles_only") is True)


@router.delete("/previews/{key}")
async def remove(key: str, request: Request):
    value = owned(key, request)
    discard(value)
    await remove_durable(value)
    return {"cancelled": True}
