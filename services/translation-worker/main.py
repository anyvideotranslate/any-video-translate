import asyncio
import logging
import os
import hashlib
import hmac
import shutil
from datetime import datetime, timezone
from pathlib import Path

import httpx
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse

from pipeline import keys_status
from translation_previews import router as preview_router
from subtitle_renders import router as subtitle_render_router
from video_jobs import (
    OwnerMediaCleanupBlockedError,
    WORKER_GENERATION,
    WORKER_STARTED_AT,
    purge_terminal_owner_media,
    initialize_storage,
    restore_jobs,
    storage_ready,
    router as video_router,
)

app = FastAPI(title="Any Video Translate - video files")
app.include_router(subtitle_render_router)
app.include_router(video_router)
app.include_router(preview_router)
log = logging.getLogger("uvicorn.error.translation_worker")
_billing_generation_registered = asyncio.Event()
_generation_registration_task: asyncio.Task | None = None
_resources_initialization_task: asyncio.Task | None = None
_resources_ready = False
_startup_instance_id = os.getenv("STARTUP_INSTANCE_ID") or WORKER_GENERATION


async def _register_worker_generation() -> None:
    # Standalone development worker uses the API's loopback recovery listener.
    # Cloud Run runs the worker as an independent service without a loopback API.
    if os.getenv("K_SERVICE") or os.getenv("WORKER_STANDALONE_BILLING", "").lower() in ("1", "true", "yes"):
        while not _billing_generation_registered.is_set():
            try:
                if os.getenv("WORKER_SKIP_STORAGE_INIT", "").lower() not in ("1", "true", "yes"):
                    await restore_jobs()
                _billing_generation_registered.set()
                log.info("startup_step=worker_billing_ready mode=cloud_run startup_instance_id=%s timestamp=%s",
                         _startup_instance_id, datetime.now(timezone.utc).isoformat())
            except Exception as error:
                log.exception("STARTUP FAILED startup_instance_id=%s timestamp=%s cloud-run job restore failed; retrying: %s",
                              _startup_instance_id, datetime.now(timezone.utc).isoformat(), error)
                await asyncio.sleep(2)
        return

    api_port = os.getenv("API_SERVER_PORT", "8082")
    api_base = (os.getenv("API_SERVER_URL") or f"http://127.0.0.1:{api_port}").rstrip("/")
    while not _billing_generation_registered.is_set():
        try:
            secret = os.getenv("SESSION_SECRET")
            if not api_base or not secret:
                raise RuntimeError("Worker billing generation is not configured.")
            signature = hmac.new(
                secret.encode(), b"any-video-translate-internal-gateway-v1", hashlib.sha256,
            ).hexdigest()
            async with httpx.AsyncClient(timeout=httpx.Timeout(35.0, connect=5.0)) as client:
                response = await client.post(
                    f"{api_base}/api/internal/billing/worker-start",
                    json={
                        "generation": WORKER_GENERATION,
                        "workerStartedAt": WORKER_STARTED_AT,
                    },
                    headers={"x-translation-proxy-auth": signature},
                )
                response.raise_for_status()
            await restore_jobs()
            _billing_generation_registered.set()
            log.info("startup_step=worker_billing_ready startup_instance_id=%s timestamp=%s",
                     _startup_instance_id, datetime.now(timezone.utc).isoformat())
        except Exception as error:
            log.exception("STARTUP FAILED startup_instance_id=%s timestamp=%s billing recovery not ready; retrying: %s",
                          _startup_instance_id, datetime.now(timezone.utc).isoformat(), error)
            await asyncio.sleep(2)


@app.on_event("startup")
async def start_worker_generation_registration() -> None:
    global _resources_initialization_task
    log.info("startup_step=python_ready startup_instance_id=%s timestamp=%s cpu_count=%s available_cpu_threads=%s",
             _startup_instance_id, datetime.now(timezone.utc).isoformat(), os.cpu_count(),
             len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count())
    _resources_initialization_task = asyncio.create_task(_initialize_worker_resources())


async def _initialize_worker_resources() -> None:
    global _generation_registration_task, _resources_ready
    from voice_gender import initialize as initialize_voice_gender, is_initialized
    while not _resources_ready:
        try:
            await asyncio.to_thread(initialize_voice_gender)
            from progressive_language import warm as warm_language_detector
            await asyncio.to_thread(warm_language_detector)
            if not is_initialized():
                raise RuntimeError("Gender model did not finish loading and warming.")
            if os.getenv("WORKER_SKIP_STORAGE_INIT", "").lower() not in ("1", "true", "yes"):
                from translation_previews import initialize_preparations
                await asyncio.to_thread(initialize_preparations)
                from translation_previews import PREVIEWS, expire
                for preview in list(PREVIEWS.values()):
                    asyncio.create_task(expire(preview))
                await asyncio.to_thread(initialize_storage)
                if not storage_ready():
                    raise RuntimeError("Private translation storage is not ready.")
            _resources_ready = True
            log.info("startup_step=storage_ready startup_instance_id=%s timestamp=%s",
                     _startup_instance_id, datetime.now(timezone.utc).isoformat())
            _generation_registration_task = asyncio.create_task(_register_worker_generation())
        except Exception:
            log.exception("STARTUP FAILED startup_instance_id=%s timestamp=%s model/storage not ready; retrying",
                          _startup_instance_id, datetime.now(timezone.utc).isoformat())
            await asyncio.sleep(2)


@app.middleware("http")
async def require_translation_gateway(request: Request, call_next):
    # Replit forwards the standalone worker's port. Guard every job and upload
    # intent method, not only upload POSTs, before routing or multipart parsing.
    path = request.url.path
    internal_task_path = path.startswith("/internal/tasks/")
    private_translation_path = (
        path == "/jobs" or path.startswith("/jobs/")
        or path == "/upload-intents" or path.startswith("/upload-intents/")
        or path == "/previews" or path.startswith("/previews/")
    )
    if private_translation_path or internal_task_path:
        secret = os.getenv("SESSION_SECRET")
        provided = request.headers.get("x-translation-proxy-auth", "")
        user_id = request.headers.get("x-translation-user-id", "")
        expected = (
            hmac.new(
                secret.encode(),
                b"any-video-translate-internal-gateway-v1",
                hashlib.sha256,
            ).hexdigest()
            if secret
            else ""
        )
        if not secret or (private_translation_path and not user_id) or not hmac.compare_digest(provided, expected):
            return JSONResponse(
                status_code=403,
                content={"detail": "Sign in and use the translation API gateway."},
            )
        if not _resources_ready or not _billing_generation_registered.is_set():
            return JSONResponse(
                status_code=503,
                content={"detail": "starting, retry shortly"},
            )
    return await call_next(request)


from response_diagnostics import install_response_diagnostics
install_response_diagnostics(app, WORKER_GENERATION, WORKER_STARTED_AT)


@app.get("/health")
def health():
    """Open this in a browser to check setup: every value should be true."""
    from voice_gender import is_initialized
    return {
        "status": "ok" if _resources_ready and _billing_generation_registered.is_set() else "starting",
        "gender_model_ready": is_initialized(),
        "resources_ready": _resources_ready,
        "billing_ready": _billing_generation_registered.is_set(),
        "worker_generation": WORKER_GENERATION,
        "worker_started_at": WORKER_STARTED_AT,
        "durable_storage": storage_ready(),
        "ffmpeg_installed": shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None,
        "api_keys": keys_status(),
    }


@app.get("/internal/language-config")
async def internal_language_config(request: Request):
    secret = os.getenv("SESSION_SECRET")
    provided = request.headers.get("x-translation-proxy-auth", "")
    expected = (
        hmac.new(
            secret.encode(),
            b"any-video-translate-internal-gateway-v1",
            hashlib.sha256,
        ).hexdigest()
        if secret
        else ""
    )
    if not secret or not hmac.compare_digest(provided, expected):
        return JSONResponse(status_code=403, content={"detail": "Forbidden"})
    from pipeline import WHISPER_NAMES, SARVAM_LANGS, TARGET_NAMES
    from google_speech import GEMINI_LOCALES
    from translation_policy import policy, voice_provider
    targets = dict(TARGET_NAMES)
    targets.update(policy()["targets"])
    return {
        "WHISPER_NAMES": WHISPER_NAMES,
        "SARVAM_LANGS": SARVAM_LANGS,
        "TARGET_NAMES": targets,
        "GEMINI_LOCALES": list(GEMINI_LOCALES),
        "VOICE_PROVIDERS": {code: voice_provider(code) for code in targets},
    }


@app.post("/internal/account-media-purge")
async def purge_account_media(request: Request):
    if not _billing_generation_registered.is_set():
        return JSONResponse(status_code=503, content={"detail": "Translation recovery is still initializing."})
    secret = os.getenv("SESSION_SECRET")
    provided = request.headers.get("x-translation-proxy-auth", "")
    expected = (
        hmac.new(
            secret.encode(),
            b"any-video-translate-internal-gateway-v1",
            hashlib.sha256,
        ).hexdigest()
        if secret
        else ""
    )
    if not secret or not hmac.compare_digest(provided, expected):
        return JSONResponse(status_code=403, content={"detail": "Internal gateway authentication required."})
    payload = await request.json()
    user_id = payload.get("userId") if isinstance(payload, dict) else None
    if not isinstance(user_id, str) or not user_id:
        return JSONResponse(status_code=400, content={"detail": "A user ID is required."})
    try:
        return {"purged": purge_terminal_owner_media(user_id)}
    except OwnerMediaCleanupBlockedError as error:
        return JSONResponse(status_code=409, content={"detail": str(error)})
    except OSError:
        log.exception("Could not confirm owner media deletion")
        return JSONResponse(
            status_code=503,
            content={"detail": "Owner media cleanup could not be confirmed."},
        )


@app.get("/", response_class=HTMLResponse)
def test_page():
    """A simple page to test translation from a browser before using the phone app."""
    return TEST_PAGE


@app.get("/android-usb-relay.cjs")
def android_usb_relay():
    """The dependency-free, loopback-only relay for a USB-connected test phone."""
    here = Path(__file__).resolve()
    workspace_root = here.parents[2] if len(here.parents) > 2 else here.parent
    script = workspace_root / "artifacts/blank-expo-app/scripts/android-usb-relay.cjs"
    return FileResponse(script, media_type="text/javascript", filename="android-usb-relay.cjs")


TEST_PAGE = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Any Video Translate - test</title>
<style>
 body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 20px;color:#000}
 h1{font-family:Georgia,serif;font-weight:600} label{display:block;margin:18px 0 6px}
 button{background:#000;color:#fff;border:0;border-radius:24px;padding:14px 28px;font-size:16px;margin-top:20px;cursor:pointer}
 button:disabled{opacity:.4} #log{font-family:monospace;margin-top:24px;white-space:pre-wrap}
 video{width:100%;margin-top:20px;background:#000}
</style></head><body>
<h1>Backend test</h1>
<p>Upload a short video to check the whole translation works. <a href="health">Check setup</a></p>
<label>Video file</label><input type="file" id="file" accept="video/*">
<label>Translate into</label>
<select id="lang">
 <option value="en-US">English</option><option value="hi-IN">Hindi</option><option value="ta-IN">Tamil</option>
 <option value="te-IN">Telugu</option><option value="ml-IN">Malayalam</option><option value="kn-IN">Kannada</option>
 <option value="bn-IN">Bengali</option><option value="es-ES">Spanish</option><option value="fr-FR">French</option>
 <option value="de-DE">German</option><option value="ja-JP">Japanese</option><option value="sv-SE">Swedish</option>
</select>
<br><button id="go">Translate</button>
<div id="log"></div><video id="player" controls hidden></video>
<script>
const log = t => document.getElementById('log').textContent = t;
document.getElementById('go').onclick = async () => {
  const f = document.getElementById('file').files[0];
  if (!f) return log('Choose a video first.');
  const btn = document.getElementById('go'); btn.disabled = true;
  document.getElementById('player').hidden = true;
  const form = new FormData();
  form.append('file', f); form.append('target_lang', document.getElementById('lang').value);
  log('Uploading…');
  try {
    const r = await fetch('jobs', {method:'POST', body:form});
    const j = await r.json();
    if (!r.ok) { btn.disabled = false; return log('Error: ' + (j.detail || r.status)); }
    const poll = async () => {
      const s = await (await fetch('jobs/' + j.job_id)).json();
      log('Stage: ' + s.stage + '   ' + Math.round(s.progress * 100) + '%' + (s.error ? '\\n' + s.error : ''));
      if (s.stage === 'done') {
        const v = document.getElementById('player'); v.src = 'jobs/' + j.job_id + '/result'; v.hidden = false; v.play();
        btn.disabled = false;
      } else if (s.stage === 'failed') { btn.disabled = false; }
      else setTimeout(poll, 2000);
    };
    poll();
  } catch (e) { btn.disabled = false; log('Error: ' + e); }
};
</script></body></html>"""


if __name__ == "__main__":
    uvicorn.run(app, host=os.getenv("HOST", "0.0.0.0"), port=int(os.getenv("PORT", "8000")))
