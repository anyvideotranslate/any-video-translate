"""Staging-only crash test: hard-exit the worker process in the middle of a job.

All four conditions must hold. Production has a different APP_ENV, GCP project
and Cloud Run service name, so it cannot trigger even with a marked filename.
"""
import logging
import os

log = logging.getLogger("uvicorn.error.translation_worker")

MARKER = "avt-fault-exit-"


def maybe_exit(stage: str, filename: str | None) -> None:
    if (os.getenv("APP_ENV") != "staging"
            or os.getenv("GOOGLE_CLOUD_PROJECT") != "any-video-translator"
            or os.getenv("K_SERVICE") != "avt-worker-staging"
            or f"{MARKER}{stage}" not in (filename or "")):
        return
    log.critical("fault_injection hard exit stage=%s", stage)
    os._exit(137)
