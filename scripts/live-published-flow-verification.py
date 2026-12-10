"""Manual, bounded guest flow check; credentials stay in memory, never in reports."""
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path


def main(origin, source, output, staged_key=None):
    output.mkdir(parents=True, exist_ok=True)
    headers = {"X-Billing-Unit-Version": "2"}
    measurements = {}

    def request(path, method="GET", body=None, content_type=None, timeout=120):
        req_headers = {**headers, "Accept": "application/json"}
        if content_type:
            req_headers["Content-Type"] = content_type
        req = urllib.request.Request(origin + path, data=body, method=method, headers=req_headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            try:
                payload = json.loads(error.read())
                detail = payload.get("detail") or payload.get("error") or "Request rejected"
            except Exception:
                detail = "Non-JSON response"
            raise RuntimeError(f"{method} {path}: HTTP {error.code}: {detail}") from None

    def api(path, method="GET", value=None, timeout=120):
        body = json.dumps(value).encode() if value is not None else None
        return json.loads(request(path, method, body, "application/json" if body else None, timeout))

    def multipart(path, fields, media=None):
        boundary = uuid.uuid4().hex
        chunks = []
        for name, value in fields.items():
            chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        if media:
            chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="verification.mp4"\r\nContent-Type: video/mp4\r\n\r\n'.encode())
            chunks.extend([media.read_bytes(), b"\r\n"])
        chunks.append(f"--{boundary}--\r\n".encode())
        return json.loads(request(path, "POST", b"".join(chunks), f"multipart/form-data; boundary={boundary}"))

    languages = api("/api/languages")["languages"]
    assert len(languages) >= 50, "The target server did not return the full language catalog"
    target = "es-ES"
    assert any(language["code"] == target for language in languages), "Smoke target missing from catalog"
    source_duration = float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(source),
    ]))
    assert 9.9 <= source_duration <= 10.1, "Release smoke checks require a ten-second source clip"
    session = api("/api/guest/session", "POST", {"deviceId": "avt-postpublish-smoke-v1"})
    headers["x-guest-token"] = session["token"]
    before = session["available"]
    print("TEST_GUEST_AVAILABLE", before, flush=True)
    if before < 1:
        raise RuntimeError("The reusable test guest has no trial credits; do not create another device to bypass eligibility.")
    total_started = time.monotonic()
    if staged_key:
        key = staged_key
    else:
        started = time.monotonic()
        stage = multipart("/api/translation/previews", {
            "stage_only": "true", "preparation_id": uuid.uuid4().hex,
            "target_lang": target, "source_lang": "auto",
        }, source)
        measurements["upload_and_probe_sec"] = round(time.monotonic() - started, 3)
        key = stage["preview_id"]
        (output / "stage-checkpoint.json").write_text(json.dumps({"preview_id": key, "timings": measurements}))
    status = api(f"/api/translation/previews/{key}/status")
    assert status["stage"] in (("uploaded", "ready") if staged_key else ("uploaded",)), status["stage"]
    assert api("/api/guest/credits")["available"] == before, "Staging charged credits"
    print("STAGING_ONLY_PASSED", measurements.get("upload_and_probe_sec", "reused staged upload"), flush=True)
    started = time.monotonic()
    quote = api(f"/api/translation/previews/{key}/prepare", "POST", {
        "target_lang": target, "source_lang": "auto", "add_subtitles": False, "audio_mode": "mute",
    })
    measurements["preparation_sec"] = round(time.monotonic() - started, 3)
    assert quote["can_translate"] and quote["minutes"] <= before
    assert api("/api/guest/credits")["available"] == before, "Preparation charged credits"
    print("PREPARATION", {k: quote.get(k) for k in ("minutes", "multiplier", "detected_language")}, measurements["preparation_sec"], flush=True)
    # Repricing a ready preview does not transcribe again. This is NOT the signed-in website's instant-cost endpoint.
    started = time.monotonic()
    repeated_quote = api(f"/api/translation/previews/{key}/quote", "POST", {
        "target_lang": target, "source_lang": "auto", "add_subtitles": False, "audio_mode": "mute",
    })
    measurements["prepared_requote_sec"] = round(time.monotonic() - started, 3)
    assert repeated_quote["minutes"] == quote["minutes"]
    intent = api("/api/translation/upload-intents", "POST")
    timing = {"preparation_ms": round(measurements["preparation_sec"] * 1000), "ext": "mp4"}
    if "upload_and_probe_sec" in measurements:
        timing["upload_ms"] = round(measurements["upload_and_probe_sec"] * 1000)
    attempt = output / "submission-attempt.json"
    if attempt.exists():
        raise RuntimeError("This check already attempted a job submission. Inspect its result; never automatically resubmit.")
    attempt.write_text(json.dumps({"preview_id": key, "target": target}))
    started = time.monotonic()
    job = multipart("/api/translation/jobs", {
        "preview_id": key, "upload_id": intent["upload_id"], "target_lang": target,
        "source_lang": "auto", "audio_mode": "mute", "add_subtitles": "false",
        "confirmed_minutes": quote["minutes"], "confirmed_multiplier": quote["multiplier"],
        "client_timing": json.dumps(timing),
    })
    measurements["job_submit_sec"] = round(time.monotonic() - started, 3)
    job_id = job["job_id"]
    (output / "job-checkpoint.json").write_text(json.dumps({"job_id": job_id}))
    print("JOB_ACCEPTED_WITH_CLIENT_TIMING", flush=True)
    last_stage = None
    while time.monotonic() - total_started < 480:
        job = api(f"/api/translation/jobs/{job_id}")
        if job.get("stage") != last_stage:
            last_stage = job.get("stage")
            print("STAGE", last_stage, flush=True)
        if last_stage == "done":
            break
        if last_stage in ("failed", "error", "cancelled"):
            raise RuntimeError(f"Translation did not complete: {job.get('error', last_stage)}")
        time.sleep(2)
    else:
        raise RuntimeError("Translation did not finish within the bounded eight-minute check")
    measurements["resume_through_completion_sec" if staged_key else "through_completion_sec"] = round(time.monotonic() - total_started, 3)
    result = output / "spanish-verification.mp4"
    result.write_bytes(request(f"/api/translation/jobs/{job_id}/result"))
    probe = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name",
        "-of", "json", str(result),
    ]))
    assert any(s["codec_type"] == "video" for s in probe["streams"])
    assert any(s["codec_type"] == "audio" for s in probe["streams"])
    after = api("/api/guest/credits")["available"]
    assert before - after == quote["minutes"], "Final trial debit does not match the confirmed quote"
    assert result.stat().st_size > 1000, "Downloaded output is empty"
    report = {"origin": origin, "completed": True, "target": target,
              "language_count": len(languages), "source_duration_sec": source_duration,
              "detected_language": quote.get("detected_language"), "confirmed_minutes": quote["minutes"],
              "test_guest_before": before, "test_guest_after": after, "timings": measurements,
              "output": probe, "reused_staged_upload": bool(staged_key),
              "signed_in_web_instant_quote_verified": False}
    (output / "report.json").write_text(json.dumps(report, indent=2))
    print("COMPLETED", json.dumps(report), flush=True)


if __name__ == "__main__":
    main(sys.argv[1].rstrip("/"), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4] if len(sys.argv) > 4 else None)
