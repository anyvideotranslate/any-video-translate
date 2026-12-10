"""Private, durable preparation state. No provider calls or customer debits."""
import json
import time
from pathlib import Path

from job_storage import JobStorage


class PreparationStorage(JobStorage):
    def __init__(self, client=None):
        super().__init__(client)
        self.prefix = self.prefix.replace("avt-jobs/", "avt-preparations/", 1)

    def save(self, preview, upload=False):
        with self.job_lock(preview.id):
            if preview.cancelled.is_set() or preview.claimed:
                return
            self.remember(preview.id)
            original = next(preview.directory.glob("input.*"), None)
            name = original.name if original else preview.input_name
            if not name:
                raise ValueError("Prepared input is missing")
            if upload:
                if original is None:
                    raise ValueError("Prepared input is missing")
                self.client.upload_from_filename(self.key(preview.id, original.name), str(original))
            preview.input_name = name
            state = {name: getattr(preview, name) for name in (
                "id", "owner", "filename", "duration", "detected", "source", "utterances",
                "created", "last_seen", "fingerprint", "device", "admitted", "has_video", "has_audio", "detection")}
            state.update(input_name=name, providers=sorted(preview.providers),
                         phase="ready" if preview.phase == "ready" else "uploaded")
            self.client.upload_from_text(self.key(preview.id, "state.json"), json.dumps(state, allow_nan=False))

    def remove(self, preview):
        with self.job_lock(preview.id):
            # A retained tombstone never restores a cancelled or consumed copy.
            self.client.upload_from_text(self.key(preview.id, "state.json"),
                                         json.dumps({"id": preview.id, "cancelled": True}))
            for obj in self.client.list(prefix=self.key(preview.id, "state.json").rsplit("/", 1)[0] + "/"):
                if not obj.name.endswith("/state.json"):
                    self.client.delete(obj.name, ignore_not_found=True)

    def restore(self, root, ttl):
        from translation_previews import Preview
        candidates = []
        for state in self.snapshots():
            if state.get("cancelled"):
                continue
            directory = root / state["id"]
            value = Preview(state["id"], state["owner"], directory, state["filename"])
            for key in ("duration", "detected", "source", "utterances", "created", "last_seen",
                        "fingerprint", "device", "admitted", "phase", "has_video", "has_audio", "detection"):
                setattr(value, key, state.get(key, getattr(value, key)))
            value.providers = set(state.get("providers", []))
            value.active = False
            if time.time() - value.last_seen >= ttl:
                self.remove(value)
                continue
            name = state["input_name"]
            if Path(name).name != name or not name.startswith("input."):
                raise ValueError("Invalid prepared input name")
            directory.mkdir(parents=True, exist_ok=True)
            value.input_name = name
            candidates.append(value)
        # A crash during replacement can leave two snapshots; newest wins.
        owners = {}
        for value in sorted(candidates, key=lambda item: item.created, reverse=True):
            if value.owner in owners:
                self.remove(value)
            else:
                owners[value.owner] = value
        return list(owners.values())

    def ensure_file(self, preview):
        with self.job_lock(preview.id):
            original = preview.directory / preview.input_name
            if not original.exists():
                temporary = original.with_suffix(original.suffix + ".download")
                try:
                    self.client.download_to_filename(self.key(preview.id, original.name), str(temporary))
                    temporary.replace(original)
                finally:
                    temporary.unlink(missing_ok=True)
