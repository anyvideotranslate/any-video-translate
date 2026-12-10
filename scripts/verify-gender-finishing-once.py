"""Exactly one creator-authorized provider-paid run; no customer billing."""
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
import base64
import io
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"services/translation-worker"))
import pipeline as p
import video_jobs as j
import voice_gender
from job_storage import JobStorage

BASE = ROOT/"generated-artifacts/gender-finishing-diagnosis-2026-10-12"
SPEED = "--speed-verification" in sys.argv
OUT = ROOT/"generated-artifacts/gender-speed-verification-2026-10-12" if SPEED else BASE


def save(name, data):
    (OUT/name).write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False))


def main():
    assert os.getenv("NODE_ENV", "development") != "production"
    assert j._storage is None and j._history_loop is None and not j.JOBS
    baseline = json.loads((BASE/"diagnosis.json").read_text())
    source = BASE/"original.mp4"
    if SPEED:
        local = json.loads((OUT/"local-result.json").read_text())
        assert local["budget_met"] and local["identical_decisions"] and not local["fallback"]
    assert abs(j._probe_duration(source)-baseline["duration"]) < .01
    voice_gender.initialize()  # model download/warm-up is not paid inference
    # Use the exact baseline engine configuration, not an experimental model.
    os.environ.update(TRANSLATION_V2_ENABLED="true", TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped", TRANSLATION_V2_GROUP_SIZE="3-4")
    from translation_v2 import configured_group_size
    assert configured_group_size() == (3, 4)
    assert p.voice_provider("hi") == "gemini"
    with (OUT/"paid-run-started.json").open("x") as marker:
        json.dump({"source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                   "authorized_runs": 1, "started_epoch": time.time()}, marker)
    scratch = OUT/"paid-scratch"
    scratch.mkdir(exist_ok=True)
    shutil.copy2(source, scratch/"input.mp4")
    job = j.Job(uuid.uuid4().hex, scratch, scratch/"input.mp4", "hi", "auto", None,
                baseline["duration"], 0, audio_mode="mute", priority="paid")
    records, events = [], []
    lock = threading.Lock()
    original_http, original_set = p.HTTP.request, job.set
    started = time.monotonic()

    def stage(name, progress):
        events.append({"stage": name, "seconds": round(time.monotonic()-started, 4)})
        original_set(name, progress)

    def request(method, url, *args, **kwargs):
        kind = ("deepgram" if "api.deepgram.com" in url else
                "openai" if "api.openai.com" in url else
                "groq" if "api.groq.com" in url else
                "gemini_tts" if "texttospeech.googleapis.com" in url else None)
        if kind is None:
            return original_http(method, url, *args, **kwargs)
        begin = time.monotonic()
        record = {"provider": kind, "started_seconds": round(begin-started, 4)}
        body = kwargs.get("json") or {}
        record["model"] = body.get("model") or body.get("voice", {}).get("modelName") or (kwargs.get("data") or {}).get("model")
        if kind == "gemini_tts":
            record["input_characters"] = sum(len(value) for value in body.get("input", {}).values() if isinstance(value, str))
        try:
            response = original_http(method, url, *args, **kwargs)
            record["status"] = response.status_code
            if response.is_success:
                payload = response.json()
                record["usage"] = payload.get("usage") or payload.get("usageMetadata")
                if kind == "gemini_tts" and payload.get("audioContent"):
                    audio = base64.b64decode(payload["audioContent"])
                    if audio[:4] == b"RIFF":
                        with wave.open(io.BytesIO(audio), "rb") as wav:
                            record["generated_audio_seconds"] = wav.getnframes()/wav.getframerate()
                    elif body.get("audioConfig", {}).get("audioEncoding") == "LINEAR16":
                        record["generated_audio_seconds"] = len(audio)/(2*body.get("audioConfig", {}).get("sampleRateHertz", 24000))
                    else:
                        record["audio_encoding"] = body.get("audioConfig", {}).get("audioEncoding")
                        record["response_audio_bytes"] = len(audio)
                        record["duration_source"] = "pipeline length_checks ffprobe audit; compressed bytes are not PCM"
                if kind == "deepgram":
                    record["model"] = p.DEEPGRAM_MODEL
                    record["audio_seconds"] = baseline["duration"]
                    record["model_metadata"] = payload.get("metadata", {}).get("model_info")
                    record["diarization_metadata"] = payload.get("metadata", {}).get("diarize_info")
                    words = payload.get("results", {}).get("channels", [{}])[0].get("alternatives", [{}])[0].get("words", [])
                    record["word_count"] = len(words)
                    record["speaker_ids"] = sorted({str(w["speaker"]) for w in words if "speaker" in w})
                    save("paid-stt.json", {"metadata": payload.get("metadata"),
                                           "utterances": payload.get("results", {}).get("utterances", []),
                                           "words": words})
            return response
        finally:
            record["seconds"] = round(time.monotonic()-begin, 4)
            with lock:
                records.append(record)
                save("paid-provider-requests.json", records)

    job.set, p.HTTP.request = stage, request
    error = None
    try:
        j._process(job)
        job.record_stage_elapsed()
        job.stage = "settling"
        # Isolated media only: no worker startup/recovery, reservation or debit.
        j._storage = JobStorage(namespace="gender_speed_verification" if SPEED else "gender_finishing_verification")
        with j._finishing_measure(job, "media_upload"):
            j._storage.upload(job, scratch/"output.mp4")
        with j._finishing_measure(job, "state_persistence"):
            j._persist_job(job)
        job.stage, job.progress, job.finished = "done", 1.0, time.time()
        j._persist_job(job)
        job.dub_stats["finishing"]["billing_confirmation"] = "not_exercised_no_customer_billing"
    except Exception as exc:
        error = {"type": type(exc).__name__, "message": str(exc)[:1500]}
    finally:
        p.HTTP.request = original_http
        save("paid-result.json", {"status": "failed" if error else "done", "error": error,
              "elapsed_seconds": round(time.monotonic()-started, 4), "stages": events,
              "stage_timings": job.stage_timings, "performance": job.metrics.snapshot(),
              "dub_stats": job.dub_stats, "transcript": job.transcript,
              "provider_requests": records, "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
              "billing": "No customer credits reserved, debited or changed."})
    if error:
        raise RuntimeError("The single paid test failed; do not rerun it without new authorization.")
    print(json.dumps({"status": "done", "seconds": round(time.monotonic()-started, 3),
                      "finishing": job.dub_stats["finishing"]}, indent=2))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
