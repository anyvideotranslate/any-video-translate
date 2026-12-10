"""Exactly one authorized development benchmark; never reserve/debit customer credits."""
import base64
from collections import Counter
import hashlib
import json
import logging
import os
from pathlib import Path
import shutil
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j
from job_storage import JobStorage

OUT = ROOT / "generated-artifacts/parallel-speed-213"


def save(name, value):
    (OUT/name).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False))


def main():
    if os.getenv("NODE_ENV", "development") == "production":
        raise RuntimeError("Development only.")
    old = json.loads((OUT/"baseline-storage.json").read_text())
    source = OUT/"source.mp4"
    assert abs(old["duration"]-133.974422) < .00001
    assert old["target_lang"] == "ta" and old["source_lang"] == "auto"
    assert abs(j._probe_duration(source)-old["duration"]) < .01
    assert source.stat().st_size == 6690694
    assert j._storage is None and j._history_loop is None and not j.JOBS
    assert not any(s["stage"] not in {"done", "failed", "removed"}
                   for s in JobStorage(namespace="development").snapshots())
    # Exclusive creation precedes every paid call. No continuation/rerun option.
    with (OUT/"paid-run-started.json").open("x") as marker:
        json.dump({"started_epoch": time.time(), "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                   "source_seconds": old["duration"], "runs_authorized": 1}, marker)
    os.environ.update(TRANSLATION_V2_ENABLED="true", TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped", TRANSLATION_V2_GROUP_SIZE="3-4",
                      TRANSLATION_V2_MAX_TEMPO="1.4", TRANSLATION_V2_STREAMING="true")
    scratch = OUT/"scratch"
    scratch.mkdir(exist_ok=True)
    transfer = time.monotonic()
    shutil.copy2(source, scratch/"input.mp4")
    copy_seconds = time.monotonic()-transfer
    job = j.Job(uuid.uuid4().hex, scratch, scratch/"input.mp4", "ta", "auto", None,
                old["duration"], 0, audio_mode=old["audio_mode"], priority="paid")
    # Fresh STT; no prepared transcript, account admission, billing or history.
    requests, events, active, peaks = [], [], Counter(), Counter()
    lock = threading.Lock()
    original_http, original_set = p.HTTP.request, job.set
    started = time.monotonic()

    def stage(stage, progress):
        events.append({"stage": stage, "seconds": time.monotonic()-started})
        print("Stage:", stage, round(time.monotonic()-started, 2), flush=True)
        return original_set(stage, progress)

    def observe(method, url, *args, **kwargs):
        kind = ("openai" if "api.openai.com" in str(url) else
                "gemini_tts" if "texttospeech.googleapis.com/v1/text:synthesize" in str(url) else
                "groq" if "api.groq.com" in str(url) else
                "deepgram" if "api.deepgram.com" in str(url) else None)
        if kind is None:
            return original_http(method, url, *args, **kwargs)
        begin = time.monotonic()
        body = kwargs.get("json") or {}
        record = {"kind": kind, "start": begin-started, "status": 0}
        with lock:
            active[kind] += 1
            peaks[kind] = max(peaks[kind], active[kind])
        try:
            response = original_http(method, url, *args, **kwargs)
            record["status"] = response.status_code
            if response.is_success:
                try:
                    data = response.json()
                    record["usage"] = data.get("usage", data.get("usageMetadata"))
                    if kind == "openai":
                        record["model"] = body["model"]
                        record["purpose"] = body.get("response_format", {}).get("json_schema", {}).get("name")
                        record["request_body"] = body
                    elif kind == "gemini_tts":
                        assert body["voice"]["modelName"] == "gemini-2.5-flash-tts"
                        record["input_text"] = body["input"]["text"]
                        audio_folder = OUT/"metered-audio"
                        audio_folder.mkdir(exist_ok=True)
                        audio_path = audio_folder/f"{uuid.uuid4().hex}.mp3"
                        audio_path.write_bytes(base64.b64decode(data["audioContent"]))
                        record["audio_seconds"] = j._probe_duration(audio_path)
                        record["audio_file"] = audio_path.name
                    elif kind == "groq":
                        record["model"] = (kwargs.get("data") or body).get("model")
                except Exception as error:
                    # Metering never interrupts provider work; no exception
                    # text, URLs or headers (which could expose credentials).
                    record["metering_error"] = type(error).__name__
            return response
        finally:
            record["end"] = time.monotonic()-started
            with lock:
                active[kind] -= 1
                requests.append(record)
                save("requests-live.json", requests)

    job.set = stage
    p.HTTP.request = observe
    error = None
    try:
        j._process(job)
        assert job.detected_language == "en"
        assert job.completed_lines == len(job.transcript)
        assert all(r.get("text") and r["timing"]["tempo"] <= 1.4+1e-9 for r in job.transcript)
        shutil.copy2(scratch/"output.mp4", OUT/"translated.mp4")
    except Exception as exc:
        error = {"type": type(exc).__name__, "stage": job.stage}
        print("Failed:", error, flush=True)
    finally:
        elapsed = time.monotonic()-started
        p.HTTP.request = original_http
    rewrites = [i+1 for i,r in enumerate(job.transcript)
                if r.get("steps", {}).get("translation", {}).get("timing_retry")]
    attempts = sum(r.get("steps", {}).get("translation", {}).get("timing_retry", {}).get("attempts", 0)
                   for r in job.transcript)
    voice = [r for r in requests if r["kind"] == "gemini_tts"]
    evidence = {
        "status": "failed" if error else "completed", "error": error,
        "source_seconds": job.duration, "processing_seconds": elapsed,
        "local_staging_copy_seconds": copy_seconds, "network_upload_seconds": None,
        "price_visible_seconds": None, "price_timing_note": "No authenticated browser was used; not measured.",
        "total_lines": len(job.transcript), "completed_lines": job.completed_lines,
        "rewritten_lines": rewrites, "rewrite_attempts": attempts,
        "voice_generations": len(voice), "voice_successes": sum(r["status"] == 200 for r in voice),
        "http_429s": sum(r["status"] == 429 for r in requests),
        "peak_http_concurrency": dict(peaks), "stage_events": events,
        "stage_timings": job.stage_timings, "performance": job.metrics.snapshot(),
        "dub_stats": job.dub_stats, "transcript": job.transcript, "requests": requests,
        "baseline_processing_seconds": 520.31676,
        "speed_target_met": error is None and elapsed < job.duration,
        "rewrite_target_met": error is None and len(rewrites) < 10,
        "output_seconds": j._probe_duration(OUT/"translated.mp4") if not error else None,
        "customer_credits_mutated": False, "paid_runs": 1,
    }
    save("evidence.json", evidence)
    print(json.dumps({k:v for k,v in evidence.items()
                      if k not in {"requests", "transcript", "performance", "stage_events"}}, indent=2), flush=True)
    if error:
        raise SystemExit(1)


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    main()
