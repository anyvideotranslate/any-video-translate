"""Google Cloud Storage adapter matching the minimal object-store contract used by JobStorage and voice_gender."""
from __future__ import annotations

from types import SimpleNamespace


class GcsObjectClient:
    """Keyless ADC Google Cloud Storage client with the same 6 methods as Replit Object Storage."""

    def __init__(self, bucket_name: str, *, client=None):
        if not bucket_name or not isinstance(bucket_name, str):
            raise ValueError("GCS bucket name is required.")
        self.bucket_name = bucket_name
        if client is None:
            from google.cloud import storage
            client = storage.Client()
        self._client = client
        self._bucket = client.bucket(bucket_name)

    def exists(self, key: str) -> bool:
        return bool(self._bucket.blob(key).exists())

    def list(self, prefix: str = ""):
        return [SimpleNamespace(name=blob.name) for blob in self._client.list_blobs(self.bucket_name, prefix=prefix)]

    def upload_from_text(self, key: str, text: str) -> None:
        self._bucket.blob(key).upload_from_string(text, content_type="application/json; charset=utf-8")

    def download_as_text(self, key: str) -> str:
        return self._bucket.blob(key).download_as_text(encoding="utf-8")

    def upload_from_filename(self, key: str, filename: str) -> None:
        self._bucket.blob(key).upload_from_filename(filename)

    def download_to_filename(self, key: str, filename: str) -> None:
        self._bucket.blob(key).download_to_filename(filename)

    def delete(self, key: str, ignore_not_found: bool = True) -> None:
        blob = self._bucket.blob(key)
        if ignore_not_found:
            try:
                blob.delete()
            except Exception as exc:
                if getattr(exc, "code", None) == 404 or "NotFound" in type(exc).__name__:
                    return
                raise
        else:
            blob.delete()
