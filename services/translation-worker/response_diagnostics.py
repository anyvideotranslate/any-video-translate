"""Private 404 evidence. Unknown history must never be called 'never existed'."""
import asyncio
import json
import logging
import os
import re
import hashlib
import hmac
import uuid
from datetime import datetime, timezone

log = logging.getLogger("uvicorn.error.translation_worker")


def object_history(kind, object_id):
    import video_jobs
    import translation_previews
    registry = translation_previews.PREVIEWS if kind == "previews" else video_jobs.JOBS
    if object_id in registry:
        return "known"
    storage = translation_previews._storage if kind == "previews" else video_jobs._storage
    if storage is None:
        return "lookup_unavailable"
    namespace = storage.prefix.strip("/").split("/")[-1]
    category = "preparation" if kind == "previews" else "job"
    marker = f"avt-object-history/{namespace}/{category}/{object_id}.json"
    # Existing durable snapshots also prove existence for pre-instrumentation IDs.
    prefix = "avt-preparations" if kind == "previews" else "avt-jobs"
    def exists(key):
        if hasattr(storage.client, "exists"):
            return storage.client.exists(key)
        return any(item.name == key for item in storage.client.list(prefix=key))
    if exists(marker) or exists(f"{prefix}/{namespace}/{object_id}/state.json"):
        return "known"
    return "not_recorded_may_predate_tracking"


def install_response_diagnostics(app, instance_id, started_at):
    if isinstance(started_at, str) and started_at.isdigit():
        value = int(started_at)
        started = datetime.fromtimestamp(value / (1_000_000_000 if value > 10**14 else 1), timezone.utc).isoformat()
    else:
        started = started_at if isinstance(started_at, str) else datetime.fromtimestamp(started_at, timezone.utc).isoformat()

    @app.middleware("http")
    async def diagnostics(request, call_next):
        supplied_id = request.headers.get("x-avt-request-id", "")
        request_id = supplied_id if re.fullmatch(r"[a-f0-9-]{32,36}", supplied_id) else uuid.uuid4().hex
        response = await call_next(request)
        response.headers["X-AVT-Request-ID"] = request_id
        response.headers["X-AVT-Server-Instance-ID"] = instance_id
        response.headers["X-AVT-Server-Started-At"] = started
        response.headers["X-AVT-Worker-Instance-ID"] = instance_id
        response.headers["X-AVT-Worker-Started-At"] = started
        if response.status_code == 404:
            path = request.url.path
            match = re.search(r"/(jobs|previews)/([a-f0-9]{32})(?:/|$)", path)
            history = "no_object_id_in_path"
            if match:
                try:
                    history = await asyncio.wait_for(asyncio.to_thread(object_history, *match.groups()), timeout=5)
                except Exception:
                    history = "lookup_unavailable"
            # Only the trusted internal gateway receives the private lookup result.
            secret = os.getenv("SESSION_SECRET", "")
            signature = hmac.new(secret.encode(), b"any-video-translate-internal-gateway-v1", hashlib.sha256).hexdigest()
            if secret and hmac.compare_digest(request.headers.get("x-translation-proxy-auth", ""), signature):
                response.headers["X-AVT-Internal-Object-History"] = history
            log.warning(json.dumps({
                "event": "worker_404", "server_instance_id": instance_id, "server_started_at": started,
                "request_id": request_id,
                "method": request.method, "path": path,
                "file_job_id": match.group(2) if match else None,
                "object_kind": match.group(1) if match else None,
                "ever_existed": True if history == "known" else None, "history_lookup": history,
            }))
        return response
