"""Private, restart-durable job snapshots and media; local files are a cache."""
import json
import os
import re
import shutil
import threading
from pathlib import Path
from weakref import WeakValueDictionary


def _default_object_client():
    gcs_bucket = os.getenv("GCS_MEDIA_BUCKET", "").strip()
    if gcs_bucket:
        from gcs_storage import GcsObjectClient
        return GcsObjectClient(gcs_bucket)
    from replit.object_storage import Client
    return Client(bucket_id=os.getenv("TRANSLATION_STORAGE_BUCKET") or None)


class JobStorage:
    def __init__(self, client=None, namespace=None):
        self.client = client or _default_object_client()
        # Temporary production verification must never recover or remove real media.
        namespace = namespace or os.getenv("PREPUBLISH_DB_SCHEMA") or os.getenv("NODE_ENV", "development")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", namespace):
            raise ValueError("Invalid translation storage namespace")
        self.prefix = f"avt-jobs/{namespace}/"
        self.lock = threading.RLock()
        self._job_locks = WeakValueDictionary()
        self._remembered = set()

    def remember(self, object_id):
        """Minimal, private existence marker; no owner, filename or media content."""
        kind = "preparation" if self.prefix.startswith("avt-preparations/") else "job"
        namespace = self.prefix.strip("/").split("/")[-1]
        key = f"avt-object-history/{namespace}/{kind}/{object_id}.json"
        if not re.fullmatch(r"[a-f0-9]{32}", object_id):
            return
        with self.lock:
            if object_id in self._remembered:
                return
            self.client.upload_from_text(key, json.dumps({"id": object_id, "kind": kind}))
            self._remembered.add(object_id)

    def job_lock(self, job_id):
        # Serialize one job's upload/deletion without making a long trial
        # upload block a different user's paid work or result download.
        with self.lock:
            lock = self._job_locks.get(job_id)
            if lock is None:
                lock = threading.RLock()
                self._job_locks[job_id] = lock
            return lock

    def key(self, job_id, name):
        if not re.fullmatch(r"[a-f0-9]{32}", job_id):
            raise ValueError("Invalid durable job ID")
        if name != Path(name).name or name in {"", ".", ".."}:
            raise ValueError("Invalid durable media filename")
        return f"{self.prefix}{job_id}/{name}"

    def load_snapshot(self, job_id):
        """Load a single job snapshot by ID from durable storage, or None if missing."""
        key = self.key(job_id, "state.json")
        if not self.client.exists(key):
            return None
        state = json.loads(self.client.download_as_text(key))
        if self.key(state["id"], "state.json") != key:
            raise ValueError("Invalid durable job snapshot")
        return state

    def snapshots(self):
        # List is also a startup access check; never silently use /tmp instead.
        for obj in self.client.list(prefix=self.prefix):
            if obj.name.endswith("/state.json"):
                state = json.loads(self.client.download_as_text(obj.name))
                if self.key(state["id"], "state.json") != obj.name:
                    raise ValueError("Invalid durable job snapshot")
                yield state

    def save(self, job, removed=False):
        with self.job_lock(job.id):
            if job.cancelled.is_set() and not removed:
                return
            self.remember(job.id)
            performance = job.metrics.snapshot()
            state = {
                "version": 1, "id": job.id, "owner_id": job.owner_id,
                "input_name": job.input_path.name, "target_lang": job.target_lang,
                "source_lang": job.source_lang, "duration": job.duration,
                "minutes": job.minutes, "unit_version": 2, "audio_mode": job.audio_mode,
                "original_audio_percent": job.original_audio_percent,
                "subtitle_render_version": getattr(job, "subtitle_render_version", None),
                "video_width": getattr(job, "video_width", None),
                "video_height": getattr(job, "video_height", None),
                "stage": "removed" if removed else job.stage,
                "progress": job.progress, "error": job.error,
                "created": job.created, "finished": job.finished,
                "filename": job.filename, "detected_language": job.detected_language,
                "audio_only": getattr(job, "audio_only", False), "output_extension": getattr(job, "output_extension", "mp4"),
                "output_mime": getattr(job, "output_mime", "video/mp4"),
                "transcript": [] if removed else job.transcript,
                "correction_used": job.correction_used, "correction_of": job.correction_of,
                "priority": job.priority,
                "african_access": job.african_access,
                "confirmed_multiplier": job.confirmed_multiplier,
                "providers_used": sorted(job.providers_used),
                "voice_provider": job.voice_provider, "add_subtitles": job.add_subtitles,
                "subtitles_only": job.subtitles_only,
                "subtitle_position": job.subtitle_position,
                "subtitle_size": job.subtitle_size,
                "stop_requested": job.stop_requested, "partial": job.partial,
                "completed_lines": job.completed_lines,
                "completed_duration_sec": job.completed_duration_sec,
                "stop_completed_lines": job.stop_completed_lines,
                "stop_completed_duration_sec": job.stop_completed_duration_sec,
                "stop_dub_cursor_samples": job.stop_dub_cursor_samples,
                "stop_requested_at": job.stop_requested_at,
                "stop_stage": job.stop_stage,
                "consumed_minutes": job.consumed_minutes,
                "released_minutes": job.released_minutes,
                "billing_released": job.billing_released,
                "billing_checked": job.billing_checked,
                "billing_refunded": job.billing_refunded,
                "retry_job_id": job.retry_job_id,
                "dub_stats": job.dub_stats,
                "stage_timings": job.stage_timings,
                "preparation_timings": job.preparation_timings,
                "client_timings": job.client_timings,
                "performance_record": performance if performance["phases"] else job.performance_record,
            }
            self.client.upload_from_text(self.key(job.id, "state.json"), json.dumps(state, allow_nan=False))

    def upload(self, job, path):
        with self.job_lock(job.id):
            if job.cancelled.is_set():
                return
            self.client.upload_from_filename(self.key(job.id, path.name), str(path))

    def download(self, job, path):
        with self.job_lock(job.id):
            if path.exists():
                return
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_suffix(path.suffix + ".download")
            try:
                self.client.download_to_filename(self.key(job.id, path.name), str(temporary))
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)

    def delete(self, job):
        with self.job_lock(job.id):
            # A tombstone prevents resurrection after a crash midway through cleanup.
            self.save(job, removed=True)
            self._delete_objects(job.id, job.input_path.name)

    def _delete_objects(self, job_id, input_name):
        self.client.delete(self.key(job_id, input_name), ignore_not_found=True)
        self.client.delete(self.key(job_id, "output.mp4"), ignore_not_found=True)
        for name in ("captions.vtt", "subtitles.srt", "download.mp4",
                     "output.m4a", "output.mp3", "output.wav", "output.ogg", "output.opus",
                     "preview.m4a", "original-preview.m4a"):
            self.client.delete(self.key(job_id, name), ignore_not_found=True)
        self.client.delete(self.key(job_id, "state.json"), ignore_not_found=True)

    def purge_owner(self, owner_id, cache_root):
        # Include pre-registration uploads and failed-cleanup tombstones that
        # never entered the worker's JOBS registry. Any error blocks deletion.
        for state in self.snapshots():
            if state["owner_id"] != owner_id:
                continue
            with self.job_lock(state["id"]):
                state["stage"], state["transcript"] = "removed", []
                self.client.upload_from_text(self.key(state["id"], "state.json"), json.dumps(state))
                directory = cache_root / state["id"]
                if directory.exists():
                    shutil.rmtree(directory)
                self._delete_objects(state["id"], state["input_name"])
