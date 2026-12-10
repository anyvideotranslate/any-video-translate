"""Owned, bounded subtitle exports using saved dialogue/media only. No billing/providers."""
import asyncio
import json
import subprocess
import threading
import tempfile
import time
import logging
import shutil
import base64
import hashlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel
from subtitles import burn_filter, write_captions, display_size

router = APIRouter()
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="subtitle-export")
_lock = threading.Lock()
_running = {}
_states = {}
log = logging.getLogger("uvicorn.error.translation")
RENDER_VERSION = "shaped-width-v3"


def render_timeout(duration):
    """Per attempt, including slow portrait/HD encodes; never a fixed short cap."""
    return max(300, float(duration or 0) * 6 + 120)
_image_slots = threading.BoundedSemaphore(2)
PREVIEW_LINES = {
    "hi": "यह आपके उपशीर्षकों का एक उदाहरण है।",
    "ta": "உங்கள் வசனங்கள் இப்படித் தோன்றும்.",
    "kn": "ನಿಮ್ಮ ಉಪಶೀರ್ಷಿಕೆಗಳು ಹೀಗೆ ಕಾಣುತ್ತವೆ.",
    "ks": "تُہندۍ سب ٹائٹل چھِ یِتھ کَنۍ نِشان گژھان۔",
    "ur": "آپ کے سب ٹائٹلز اس طرح نظر آئیں گے۔",
    "ar": "هكذا ستظهر الترجمة على الفيديو.",
}


class Style(BaseModel):
    position: Literal["bottom", "middle"] = "bottom"
    size: Literal["small", "medium", "large"] = "medium"


def owned(job_id, request):
    from video_jobs import _get_owned, _sweep
    _sweep()
    job = _get_owned(job_id, request)
    if job.cancelled.is_set():
        raise HTTPException(410, "This translation is being removed.")
    if job.stage != "done":
        raise HTTPException(409, "Wait for this translation to finish.")
    if job.audio_only:
        raise HTTPException(400, "Subtitle styles are for videos.")
    return job


def paths(job, render_id):
    if render_id not in {f"{p}-{s}" for p in ("bottom", "middle") for s in ("small", "medium", "large")}:
        raise HTTPException(404, "Subtitle export not found.")
    directory = job.dir / "subtitle-renders" / RENDER_VERSION / render_id
    return directory, directory / "video.mp4"


def status(job, render_id):
    _, output = paths(job, render_id)
    if output.exists():
        return {"render_id": render_id, "status": "ready", "progress": 100}
    future = _running.get((job.id, render_id))
    if future is None:
        raise HTTPException(404, "Please prepare this subtitle export again.")
    if future.done():
        # Never expose filenames, FFmpeg diagnostics, or private transcript data.
        return {"render_id": render_id, "status": "failed",
                "error": "The subtitle export could not finish. Please retry."}
    return {"render_id": render_id, "status": "rendering",
            "timeout_seconds": render_timeout(job.duration) * 2 + 600,
            **_states.get((job.id, render_id), {"progress": 0, "attempt": 1})}


def cancel_and_busy(job):
    """Deletion must wait for readers/writers to stop, not recreate erased media."""
    with _lock:
        busy = any(key[0] == job.id and not future.done() for key, future in _running.items())
        if busy:
            job.cancelled.set()
        return busy


def run(command, timeout=180, job=None, progress_file=None, duration=None, on_progress=None):
    if job is None:
        return subprocess.run(command, capture_output=True, check=True, timeout=timeout)
    deadline = time.monotonic() + timeout
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            while True:
                if progress_file is not None and progress_file.exists():
                    try:
                        values = dict(line.split("=", 1) for line in progress_file.read_text().splitlines() if "=" in line)
                        seconds = float(values.get("out_time_us", "0")) / 1_000_000
                        if on_progress:
                            on_progress(min(99, max(0, int(seconds / max(.001, duration or 1) * 100))))
                        budget = getattr(job, "_processing_budget", None)
                        if budget and seconds:
                            budget.advance("subtitle_encode_seconds", seconds)
                    except (ValueError, OSError):
                        pass
                if job.cancelled.is_set():
                    raise RuntimeError("Translation removed")
                if time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(command, timeout)
                try:
                    stdout, stderr = process.communicate(timeout=.25)
                    if process.returncode:
                        raise subprocess.CalledProcessError(process.returncode, command, stdout, stderr)
                    return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()


def local(job, path):
    from video_jobs import _storage
    if _storage is not None:
        _storage.download(job, path)
    if not path.exists():
        raise RuntimeError("Saved media unavailable")


def encode(job, source, directory, output, duration, on_progress=None):
    """One automatic retry; only video is encoded, original audio is copied."""
    temp = directory / "pending.mp4"
    progress = directory / "encoder-progress.txt"
    budget = getattr(job, "_processing_budget", None)
    if budget:
        budget.stage("subtitle_render")
    for attempt in (1, 2):
        if on_progress:
            on_progress(0, attempt)
        try:
            progress.unlink(missing_ok=True)
            run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-threads", "2", "-i", str(source),
                 "-vf", burn_filter(directory), "-map", "0:v:0", "-map", "0:a?",
                 "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "23",
                 "-pix_fmt", "yuv420p", "-fps_mode", "passthrough", "-c:a", "copy", "-movflags", "+faststart",
                 "-progress", str(progress), "-stats_period", "0.25", str(temp)],
                timeout=render_timeout(duration), job=job, progress_file=progress, duration=duration,
                on_progress=lambda value: on_progress(value, attempt) if on_progress else None)
            if job.cancelled.is_set():
                raise RuntimeError("Translation removed")
            temp.replace(output)
            if on_progress:
                on_progress(100, attempt)
            return
        except Exception as exc:
            # Keep diagnostics private, outside public API errors. No command,
            # transcript, provider response or credentials are logged.
            reason = "timeout" if isinstance(exc, subprocess.TimeoutExpired) else "encoder_error"
            if isinstance(exc, subprocess.CalledProcessError):
                (directory / "encoder-error.txt").write_bytes((exc.stderr or b"")[-12000:])
            log.error("Subtitle render failed job=%s attempt=%d reason=%s error_type=%s limit_seconds=%.1f",
                      job.id, attempt, reason, type(exc).__name__, render_timeout(duration))
            if attempt == 2 or job.cancelled.is_set():
                raise
        finally:
            temp.unlink(missing_ok=True)


def render(job, style, render_id):
    from audio_output import output_name
    directory, output = paths(job, render_id)
    directory.mkdir(parents=True, exist_ok=True)
    if (job.add_subtitles and getattr(job, "subtitle_render_version", None) == RENDER_VERSION
            and style.position == job.subtitle_position and style.size == job.subtitle_size):
        original = job.dir / "download.mp4"
        local(job, original)
        if not job.cancelled.is_set():
            shutil.copyfile(original, output)
            return
        raise RuntimeError("Translation removed")
    source = job.dir / output_name(job)
    local(job, source)
    if job.cancelled.is_set():
        raise RuntimeError("Translation removed")
    probe = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                           "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate:format=duration",
                           "-of", "json", str(source)], 15).stdout)
    stream = probe["streams"][0]
    write_captions(directory, job.transcript, job.target_lang, job.subtitles_only,
                   display_size(stream), float(probe["format"]["duration"]),
                   style.position, style.size)
    def progress(value, attempt):
        _states[(job.id, render_id)] = {"progress": value, "attempt": attempt}
    encode(job, source, directory, output, float(probe["format"]["duration"]), progress)


def prepare(job, style=None):
    """Queue immediately on completion, not on Download. No paid operations."""
    if job.audio_only or not job.transcript or job.cancelled.is_set():
        return None
    style = style or Style(position=job.subtitle_position, size=job.subtitle_size)
    render_id = f"{style.position}-{style.size}"
    _, output = paths(job, render_id)
    key = (job.id, render_id)
    with _lock:
        for old, future in list(_running.items()):
            if future.done() and (old == key or len(_running) > 128):
                _running.pop(old, None)
                _states.pop(old, None)
        if output.exists():
            return render_id
        # The chosen style was already rendered inside the translation job.
        if (job.add_subtitles and getattr(job, "subtitle_render_version", None) == RENDER_VERSION
                and style.position == job.subtitle_position and style.size == job.subtitle_size
                and (job.dir / "download.mp4").exists()):
            output.parent.mkdir(parents=True, exist_ok=True)
            output.hardlink_to(job.dir / "download.mp4")
            return render_id
        if key not in _running:
            if sum(not future.done() for future in _running.values()) >= 32:
                raise HTTPException(429, "Subtitle exports are busy. Please retry shortly.",
                                    headers={"Retry-After": "5"})
            _states[key] = {"progress": 0, "attempt": 1}
            _running[key] = _pool.submit(render, job, style, render_id)
    return render_id


@router.post("/jobs/{job_id}/subtitle-renders")
async def start_render(job_id: str, request: Request, style: Style):
    job = owned(job_id, request)
    if not job.transcript:
        raise HTTPException(409, "No saved dialogue is available.")
    render_id = prepare(job, style)
    return status(job, render_id)


@router.get("/jobs/{job_id}/subtitle-renders/{render_id}")
async def render_status(job_id: str, render_id: str, request: Request):
    return status(owned(job_id, request), render_id)


@router.get("/jobs/{job_id}/subtitle-renders/{render_id}/download")
async def download(job_id: str, render_id: str, request: Request):
    job = owned(job_id, request)
    if status(job, render_id)["status"] != "ready":
        raise HTTPException(409, "The subtitle export is not ready yet.")
    _, path = paths(job, render_id)
    return FileResponse(path, media_type="video/mp4", filename=f"{Path(job.filename).stem} ({job.target_lang}) subtitles.mp4",
                        headers={"Cache-Control": "private, no-store"})


def make_frame(source, output):
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(source),
         "-frames:v", "1", "-vf", "scale=640:640:force_original_aspect_ratio=decrease",
         "-threads", "1", str(output)], 20)


def make_styled_frame(source, output, language, text, style):
    """Burn at original resolution, THEN scale: exact final-video typography."""
    if not _image_slots.acquire(timeout=20):
        raise RuntimeError("Preview renderer busy")
    try:
        probe = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                               "-show_entries", "stream=width,height:stream_side_data=rotation:stream_tags=rotate", "-of", "json", str(source)], 10).stdout)
        stream = probe["streams"][0]
        stream["width"], stream["height"] = display_size(stream)
        factor = min(1, 640 / max(stream["width"], stream["height"]))
        preview_width = max(1, round(stream["width"] * factor))
        preview_height = max(1, round(stream["height"] * factor))
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="caption-preview-", dir=output.parent) as temp:
            directory = Path(temp)
            write_captions(directory, [{"start": 0, "end": 10, "text": text}],
                           language, True, (stream["width"], stream["height"]), 10,
                           style.position, style.size)
            pending = directory / "frame.png"
            run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(source),
                 "-frames:v", "1", "-vf", burn_filter(directory) + f",scale={preview_width}:{preview_height}",
                 "-threads", "1", str(pending)], 20)
            pending.replace(output)
    finally:
        _image_slots.release()


def sample_atlas(width, height, language):
    """Exact custom shape, all six styles in one response; no customer frames."""
    from subtitle_sample_text import TEXT
    from subtitles import FONTS
    font = FONTS.get(language.split("-")[0], "Noto Sans")
    sample_language = next((code for code in TEXT if FONTS.get(code, "Noto Sans") == font), "en")
    text = TEXT[sample_language]
    root = Path(tempfile.gettempdir()) / "avt-subtitle-samples"
    root.mkdir(exist_ok=True)
    key = hashlib.sha256(f"{RENDER_VERSION}:{width}:{height}:{sample_language}".encode()).hexdigest()
    atlas = root / f"{key}.png"
    if atlas.exists():
        return "data:image/png;base64," + base64.b64encode(atlas.read_bytes()).decode()
    if not _image_slots.acquire(timeout=20):
        raise RuntimeError("Sample renderer busy")
    try:
        # Bound cache and CPU. This contains only public phrases and blue pixels.
        for old in sorted(root.glob("*.png"), key=lambda path: path.stat().st_mtime)[:-63]:
            old.unlink(missing_ok=True)
        with tempfile.TemporaryDirectory(prefix="sample-", dir=root) as tmp:
            directory = Path(tmp)
            scale = min(1, 640 / max(width, height))
            w, h = max(1, round(width * scale)), max(1, round(height * scale))
            files = []
            for position in ("bottom", "middle"):
                for size in ("small", "medium", "large"):
                    write_captions(directory, [{"start": 0, "end": 1, "text": text}], sample_language,
                                   True, (width, height), 1, position, size)
                    image = directory / f"{position}-{size}.png"
                    run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i",
                         f"color=c=0x243560:s={width}x{height}:r=1,format=rgb24",
                         "-vf", burn_filter(directory) + f",scale={w}:{h}",
                         "-frames:v", "1", "-threads", "1", str(image)], 30)
                    files += ["-i", str(image)]
            pending = directory / "atlas.png"
            run(["ffmpeg", "-v", "error", "-y", *files, "-filter_complex",
                 f"xstack=inputs=6:layout=0_0|{w}_0|{w*2}_0|0_{h}|{w}_{h}|{w*2}_{h}",
                 "-frames:v", "1", "-threads", "1", str(pending)], 30)
            pending.replace(atlas)
        return "data:image/png;base64," + base64.b64encode(atlas.read_bytes()).decode()
    finally:
        _image_slots.release()


async def sample_response(width, height, language):
    if width * height > 16_777_216 or not .2 <= width / height <= 5:
        raise HTTPException(422, "Unsupported video shape.")
    try:
        return {"image": await asyncio.to_thread(sample_atlas, width, height, language)}
    except Exception:
        raise HTTPException(503, "The subtitle sample could not be prepared. Please retry.") from None


@router.get("/jobs/{job_id}/subtitle-sample")
async def job_sample(job_id: str, request: Request, width: int = Query(..., ge=16, le=8192),
                     height: int = Query(..., ge=16, le=8192)):
    job = owned(job_id, request)
    return await sample_response(width, height, job.target_lang)


@router.get("/previews/{key}/subtitle-sample")
async def preview_sample(key: str, request: Request, width: int = Query(..., ge=16, le=8192),
                         height: int = Query(..., ge=16, le=8192),
                         language: str = Query("en", pattern=r"^[a-zA-Z0-9-]{2,20}$")):
    from translation_previews import owned as owned_preview
    owned_preview(key, request)
    return await sample_response(width, height, language)


@router.get("/jobs/{job_id}/frame")
async def frame(job_id: str, request: Request,
                position: Literal["bottom", "middle"] | None = None,
                size: Literal["small", "medium", "large"] = "medium"):
    job = owned(job_id, request)
    from audio_output import output_name
    source = job.dir / output_name(job)
    styled = position is not None
    output = job.dir / (f"style-preview-height-based-{position}-{size}.png" if styled else "style-frame.jpg")
    if not output.exists():
        try:
            await asyncio.to_thread(local, job, source)
            if styled:
                text = next((line["text"] for line in job.transcript if line.get("text", "").strip()),
                            PREVIEW_LINES.get(job.target_lang, "This is how your subtitles will look."))
                await asyncio.to_thread(make_styled_frame, source, output, job.target_lang, text,
                                        Style(position=position, size=size))
            else:
                await asyncio.to_thread(make_frame, source, output)
        except Exception:
            raise HTTPException(503, "The video frame could not be loaded. Please retry.") from None
    return FileResponse(output, media_type="image/png" if styled else "image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.get("/previews/{key}/frame")
async def staged_frame(key: str, request: Request,
                       position: Literal["bottom", "middle"] | None = None,
                       size: Literal["small", "medium", "large"] = "medium",
                       target_lang: str = Query("en", pattern=r"^[a-zA-Z0-9-]{2,20}$")):
    from translation_previews import owned, ensure_local
    preview = owned(key, request)
    if preview.has_video is not True:
        raise HTTPException(400, "A video frame is not available.")
    await ensure_local(preview)
    styled = position is not None
    output = preview.directory / (f"style-preview-height-based-{position}-{size}-{target_lang}.png" if styled else "style-frame.jpg")
    if not output.exists():
        try:
            source = next(preview.directory.glob("input.*"))
            if styled:
                await asyncio.to_thread(make_styled_frame, source, output, target_lang,
                                        PREVIEW_LINES.get(target_lang.split("-")[0], "This is how your subtitles will look."),
                                        Style(position=position, size=size))
            else:
                await asyncio.to_thread(make_frame, source, output)
        except Exception:
            raise HTTPException(503, "The video frame could not be loaded. Please retry.") from None
    return FileResponse(output, media_type="image/png" if styled else "image/jpeg", headers={"Cache-Control": "private, no-store"})
