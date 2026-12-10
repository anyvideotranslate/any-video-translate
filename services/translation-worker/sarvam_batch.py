"""Small, cancellation-aware Sarvam Speech-to-Text Batch API client."""
import time
from pathlib import Path
from urllib.parse import quote

import httpx


API_BASE = "https://api.sarvam.ai/speech-to-text/job/v1"
POLL_INTERVAL_SECONDS = 5.0
POLL_TIMEOUT_SECONDS = 600.0
MAX_AUDIO_SECONDS = 2 * 60 * 60


class _FileBody(httpx.SyncByteStream):
    """Re-open the file for every HTTP retry instead of buffering large audio."""

    def __init__(self, path: Path):
        self.path = path
        self.size = path.stat().st_size

    def __iter__(self):
        with self.path.open("rb") as audio:
            while chunk := audio.read(1024 * 1024):
                yield chunk

    def get_content_length(self):
        return self.size

    def close(self):
        pass


def _check_cancelled(check_cancelled):
    if check_cancelled is not None:
        check_cancelled()


def _json_response(response, step: str) -> dict:
    try:
        payload = response.json()
    except (ValueError, TypeError):
        raise RuntimeError(f"Sarvam batch {step} returned invalid JSON.") from None
    if not isinstance(payload, dict):
        raise RuntimeError(f"Sarvam batch {step} returned an invalid response.")
    return payload


def _provider_request(request, method, url, *, check_cancelled, step, **kwargs):
    try:
        response = request(
            method,
            url,
            check_cancelled=check_cancelled,
            **kwargs,
        )
    except (httpx.HTTPError, httpx.InvalidURL, httpx.StreamError) as error:
        _check_cancelled(check_cancelled)
        # Do not include request URLs or provider response bodies: upload and
        # download URLs are signed credentials.
        cause = error
        certificate_failure = False
        while cause is not None:
            certificate_failure |= "CERTIFICATE_VERIFY_FAILED" in str(cause)
            cause = cause.__cause__
        category = "TLS certificate verification" if certificate_failure else type(error).__name__
        raise RuntimeError(f"Sarvam batch {step} request failed ({category}).") from None
    _check_cancelled(check_cancelled)
    return response


def _audio_upload_url(payload, filename: str) -> str:
    signed = (payload.get("upload_urls") or {}).get(filename)
    url = signed.get("file_url") if isinstance(signed, dict) else None
    if not isinstance(url, str) or not url:
        raise RuntimeError("Sarvam batch did not provide an audio upload URL.")
    return url


def _audio_download_url(payload, filename: str) -> str:
    signed = (payload.get("download_urls") or {}).get(filename)
    url = signed.get("file_url") if isinstance(signed, dict) else None
    if not isinstance(url, str) or not url:
        raise RuntimeError("Sarvam batch did not provide a transcript download URL.")
    return url


def _successful_output_files(status: dict) -> list[str]:
    filenames = []
    for detail in status.get("job_details") or []:
        if not isinstance(detail, dict):
            continue
        state = str(detail.get("state") or "").lower()
        if state and state != "success":
            continue
        for output in detail.get("outputs") or []:
            if isinstance(output, dict) and output.get("file_name"):
                filenames.append(str(output["file_name"]))
    return filenames


def _wait_for_completion(
    job_id: str,
    *,
    request,
    headers,
    sleep_with_cancellation,
    check_cancelled,
) -> dict:
    deadline = time.monotonic() + POLL_TIMEOUT_SECONDS
    status_url = f"{API_BASE}/{quote(job_id, safe='')}/status"
    while True:
        _check_cancelled(check_cancelled)
        if time.monotonic() >= deadline:
            raise TimeoutError("Sarvam batch transcription timed out while waiting for the job.")
        response = _provider_request(
            request,
            "GET",
            status_url,
            headers=headers,
            check_cancelled=check_cancelled,
            step="status",
        )
        status = _json_response(response, "status")
        state = str(status.get("job_state") or "").lower()
        if state == "failed":
            raise RuntimeError("Sarvam batch transcription job failed.")
        if state in {"completed", "partiallycompleted"}:
            return status
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Sarvam batch transcription timed out while waiting for the job.")
        sleep_with_cancellation(min(POLL_INTERVAL_SECONDS, remaining), check_cancelled)


def transcribe_batch(
    wav_path: Path,
    *,
    language_code: str,
    model: str,
    api_key: str,
    request,
    sleep_with_cancellation,
    check_cancelled=None,
) -> list:
    """Upload one WAV file, poll its Sarvam job, and return timestamped utterances."""
    from pipeline import _audio_duration, _sarvam_utterances

    duration = _audio_duration(wav_path)
    if duration > MAX_AUDIO_SECONDS:
        raise ValueError("Sarvam supports audio up to 2 hours; this recording is longer.")
    _check_cancelled(check_cancelled)

    headers = {"api-subscription-key": api_key}
    filename = "audio.wav"
    created = _provider_request(
        request,
        "POST",
        API_BASE,
        headers=headers,
        json={
            "job_parameters": {
                "model": model,
                "mode": "transcribe",
                "language_code": language_code,
                "with_timestamps": True,
                "with_diarization": True,
            },
        },
        check_cancelled=check_cancelled,
        step="job creation",
    )
    create_payload = _json_response(created, "job creation")
    job_id = create_payload.get("job_id")
    if not isinstance(job_id, str) or not job_id:
        raise RuntimeError("Sarvam batch job creation returned no job ID.")
    _check_cancelled(check_cancelled)

    upload_response = _provider_request(
        request,
        "POST",
        f"{API_BASE}/upload-files",
        headers=headers,
        json={"job_id": job_id, "files": [filename]},
        check_cancelled=check_cancelled,
        step="upload URL generation",
    )
    upload_payload = _json_response(upload_response, "upload URL generation")
    upload_url = _audio_upload_url(upload_payload, filename)
    _check_cancelled(check_cancelled)

    upload_headers = {
        "Content-Type": "audio/wav",
        "Content-Length": str(wav_path.stat().st_size),
    }
    storage_type = str(
        upload_payload.get("storage_container_type")
        or create_payload.get("storage_container_type")
        or ""
    ).lower()
    if storage_type in {"azure", "azure_v1"}:
        # Azure's Put Blob contract requires this even for signed SAS URLs.
        # Google's signed uploads must not receive an Azure-specific header.
        upload_headers["x-ms-blob-type"] = "BlockBlob"
    _provider_request(
        request,
        "PUT",
        upload_url,
        headers=upload_headers,
        content=_FileBody(wav_path),
        timeout=900,
        check_cancelled=check_cancelled,
        step="audio upload",
    )
    _check_cancelled(check_cancelled)

    _provider_request(
        request,
        "POST",
        f"{API_BASE}/{quote(job_id, safe='')}/start",
        headers=headers,
        check_cancelled=check_cancelled,
        step="job start",
    )
    _check_cancelled(check_cancelled)

    status = _wait_for_completion(
        job_id,
        request=request,
        headers=headers,
        sleep_with_cancellation=sleep_with_cancellation,
        check_cancelled=check_cancelled,
    )
    output_files = _successful_output_files(status)
    if not output_files:
        raise RuntimeError("Sarvam batch completed without a successful transcript output.")
    output_filename = output_files[0]
    _check_cancelled(check_cancelled)

    download_response = _provider_request(
        request,
        "POST",
        f"{API_BASE}/download-files",
        headers=headers,
        json={"job_id": job_id, "files": output_files},
        check_cancelled=check_cancelled,
        step="download URL generation",
    )
    download_payload = _json_response(download_response, "download URL generation")
    download_url = _audio_download_url(download_payload, output_filename)
    _check_cancelled(check_cancelled)

    result_response = _provider_request(
        request,
        "GET",
        download_url,
        check_cancelled=check_cancelled,
        step="transcript download",
    )
    result_payload = _json_response(result_response, "transcript download")
    _check_cancelled(check_cancelled)
    return _sarvam_utterances(result_payload, duration)