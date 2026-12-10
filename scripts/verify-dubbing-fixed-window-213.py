"""Exactly ONE newly authorized paid test, separate from every earlier guard."""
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

OLD = ROOT / "generated-artifacts/parallel-speed-213"
OUT = ROOT / "generated-artifacts/dubbing-fixed-window-213"


def save(name, value):
    (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False))


def main(output_directory=None, soft_length_policy=False, source_path=None,
         target_lang="ta", source_lang="auto"):
    global OUT
    if output_directory is not None:
        OUT = Path(output_directory)
    if os.getenv("NODE_ENV", "development") == "production":
        raise RuntimeError("Development benchmark only; never publish.")
    assert (OLD / "paid-run-started.json").is_file()
    old = json.loads((OLD / "baseline-storage.json").read_text())
    source = Path(source_path) if source_path else OLD / "source.mp4"
    duration = j._probe_duration(source)
    if not source_path:
        assert source.stat().st_size == 6690694
        assert abs(duration - 133.974422) < .01
    assert j._storage is None and j._history_loop is None and not j.JOBS
    assert not any(s["stage"] not in {"done", "failed", "removed"}
                   for s in JobStorage(namespace="development").snapshots())
    if source_path:
        free = json.loads((OUT / "offline-verification.json").read_text())
        assert free["provider_calls"] == 0 and free["tests_passed"]
    else:
        free = json.loads((ROOT / "generated-artifacts/fixed-window-free-213/evidence.json").read_text())
        assert free["provider_calls"] == 0 and free["completed_lines"] == 64
        assert free["voice_overlaps"] == 0 and free["max_tempo"] <= 1.4
        assert free["source_plus_two_bound_met"] or free["output_guard_rejected_cached_overflow"]
    OUT.mkdir(parents=True, exist_ok=True)
    code_hashes = {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in (ROOT / "services/translation-worker").glob("translation_v2*.py")}
    code_hashes["video_jobs.py"] = hashlib.sha256((ROOT / "services/translation-worker/video_jobs.py").read_bytes()).hexdigest()
    # EXCLUSIVE guard precedes every paid call. There is NO resume/rerun option.
    with (OUT / "paid-run-started.json").open("x") as marker:
        json.dump({"started_epoch": time.time(), "runs_authorized": 1,
                   "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                    "source_seconds": duration, "target_language": target_lang,
                    "source_language": source_lang, "implementation_sha256": code_hashes}, marker)
    os.environ.update(TRANSLATION_V2_ENABLED="true", TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped", TRANSLATION_V2_GROUP_SIZE="3-4",
                      TRANSLATION_V2_MAX_TEMPO="1.4", TRANSLATION_V2_STREAMING="true")
    scratch = OUT / "scratch"
    scratch.mkdir(exist_ok=True)
    shutil.copy2(source, scratch / "input.mp4")
    job = j.Job(uuid.uuid4().hex, scratch, scratch / "input.mp4", target_lang, source_lang, None,
                duration, 0, audio_mode=old["audio_mode"], priority="paid")
    # No customer account, reservation, debit, worker takeover or history/storage.
    requests, stages, active, peaks = [], [], Counter(), Counter()
    lock = threading.Lock()
    original_http, original_set = p.HTTP.request, job.set
    started = time.monotonic()

    def stage(name, progress):
        stages.append({"stage": name, "seconds": time.monotonic() - started})
        print("Stage:", name, round(time.monotonic() - started, 3), flush=True)
        return original_set(name, progress)

    def observe(method, url, *args, **kwargs):
        kind = ("openai" if "api.openai.com" in str(url) else
                "gemini_tts" if "texttospeech.googleapis.com/v1/text:synthesize" in str(url) else
                "groq" if "api.groq.com" in str(url) else
                "deepgram" if "api.deepgram.com" in str(url) else None)
        if kind is None:
            return original_http(method, url, *args, **kwargs)
        record = {"kind": kind, "start": time.monotonic() - started, "status": 0}
        body = kwargs.get("json") or {}
        if kind == "openai":
            record["model"] = body["model"]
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
                        wire_payload = json.loads(body["messages"][-1]["content"])
                        record["purpose"] = wire_payload.get("operation") or body.get(
                            "response_format", {}).get("json_schema", {}).get("name")
                        record["request_body"] = body
                        # Retain returned normal/short wording for free audit.
                        record["response_content"] = data["choices"][0]["message"]["content"]
                    elif kind == "gemini_tts":
                        assert body["voice"]["modelName"] == "gemini-2.5-flash-tts"
                        folder = OUT / "metered-audio"
                        folder.mkdir(exist_ok=True)
                        path = folder / f"{uuid.uuid4().hex}.mp3"
                        path.write_bytes(base64.b64decode(data["audioContent"]))
                        record.update(input_text=body["input"]["text"],
                                      audio_seconds=j._probe_duration(path), audio_file=path.name)
                except Exception as error:
                    record["metering_error"] = type(error).__name__
            return response
        finally:
            record["end"] = time.monotonic() - started
            with lock:
                active[kind] -= 1
                requests.append(record)
                save("requests-live.json", requests)

    job.set, p.HTTP.request = stage, observe
    caught = None
    try:
        j._process(job)
        # _process performs media work only; the real queue marks done after
        # durable billing acknowledgement. This isolated test never bills.
        assert (scratch / "output.mp4").is_file()
        assert job.detected_language == "en" and job.completed_lines == len(job.transcript)
        assert job.completed_lines > 0
        if not source_path:
            assert job.completed_lines == 64
        assert all(r["timing"]["tempo"] <= 1.4 for r in job.transcript)
        timings = [r["timing"] for r in job.transcript]
        assert all(a["end"] + .15 <= b["start"] + 1 / j.SR
                   for a, b in zip(timings, timings[1:]))
        shutil.copy2(scratch / "output.mp4", OUT / "translated.mp4")
        if soft_length_policy:
            from translation_v2_overflow import allowance
            assert job.dub_stats["over_length"] == (
                j._probe_duration(OUT / "translated.mp4") > job.duration + allowance(job.duration))
        else:
            assert j._probe_duration(OUT / "translated.mp4") <= job.duration + 2
    except Exception as error:
        caught = {"type": type(error).__name__, "stage": job.stage}
        if isinstance(error, p.TranslationError):
            caught["message"] = str(error)
    finally:
        elapsed = time.monotonic() - started
        p.HTTP.request = original_http
    speech = [r for r in requests if r["kind"] == "gemini_tts"]
    short_lines = [i + 1 for i, row in enumerate(job.transcript)
                   if row["steps"]["translation"].get("short_version_used")]
    further = [i + 1 for i, row in enumerate(job.transcript)
               if row["steps"]["translation"].get("timing_retry")]
    tokens = {"input": 0, "cached": 0, "output": 0}
    model_tokens = {}
    for request in requests:
        if request["kind"] == "openai" and request.get("usage"):
            usage = request["usage"]
            tokens["input"] += usage.get("prompt_tokens", 0)
            tokens["cached"] += usage.get("prompt_tokens_details", {}).get("cached_tokens", 0)
            tokens["output"] += usage.get("completion_tokens", 0)
            model = request.get("model", "gpt-6.1-terra")
            metered = model_tokens.setdefault(model, {"input": 0, "cached": 0, "output": 0})
            metered["input"] += usage.get("prompt_tokens", 0)
            metered["cached"] += usage.get("prompt_tokens_details", {}).get("cached_tokens", 0)
            metered["output"] += usage.get("completion_tokens", 0)
    rates = {"gpt-6.1-terra": (2e-6, .5e-6, 8e-6),
             "gpt-6-luna": (.4e-6, .1e-6, 1.6e-6)}
    model_costs = {
        model: (usage["input"] - usage["cached"]) * rates[model][0] +
               usage["cached"] * rates[model][1] + usage["output"] * rates[model][2]
        for model, usage in model_tokens.items()}
    openai_usd = sum(model_costs.values())
    audio_seconds = sum(r.get("audio_seconds", 0) for r in speech)
    text_usd = sum(len(r.get("input_text", "").encode()) / 4 * .5e-6 for r in speech)
    probe_hourly_rate = {"whisper-large-v3": .111, "whisper-large-v3-turbo": .04}[p.WHISPER_MODEL]
    asr_usd = job.duration / 60 * .0043
    if any(r["kind"] == "groq" for r in requests):
        asr_usd += min(60, job.duration) / 3600 * probe_hourly_rate
    report = {
        "status": "failed" if caught else "completed", "error": caught,
        "source_seconds": job.duration, "processing_seconds": elapsed,
        "total_lines": len(job.transcript), "completed_lines": job.completed_lines,
        "short_version_lines": short_lines,
        "short_version_selected_at_any_point": [i + 1 for i, r in enumerate(job.transcript)
                                                if r["steps"]["translation"].get("short_version_selected_any")],
        "further_rewrite_lines": further,
        "further_rewrite_requests": sum(r["steps"]["translation"].get("timing_retry", {}).get("attempts", 0)
                                       for r in job.transcript),
        "voice_generations": len(speech),
        "voice_successes": sum(r["status"] == 200 for r in speech),
        "http_429s": sum(r["status"] == 429 for r in requests),
        "peak_http_concurrency": dict(peaks), "stage_events": stages,
        "stage_timings": job.stage_timings, "performance": job.metrics.snapshot(),
        "voiced_end_seconds": job.dub_cursor_samples / j.SR,
        "output_seconds": j._probe_duration(OUT / "translated.mp4") if not caught else None,
        "dub_stats": job.dub_stats, "transcript": job.transcript, "requests": requests,
        "voice_cache_hits": sum(bool(c.get("reused")) for row in job.transcript
                                for c in row["steps"]["speech"].get("length_checks", [])),
        "cost": {"estimated_provider_usd": openai_usd + audio_seconds * .00025 + text_usd + asr_usd,
                 "openai_actual_tokens": tokens, "openai_usd": openai_usd,
                  "openai_tokens_by_model": model_tokens, "openai_usd_by_model": model_costs,
                 "gemini_audio_seconds": audio_seconds, "gemini_audio_usd": audio_seconds * .00025,
                 "gemini_text_usd_estimated": text_usd, "asr_usd_estimated": asr_usd,
                 "note": "List-price estimate, not invoice; GPT actual usage, measured generated audio, "
                         "text tokens approximated as UTF-8 bytes/4; same rates as previous benchmark."},
        "customer_credits_mutated": False, "paid_runs": 1,
        "network_upload_seconds": None, "price_visible_seconds": None,
    }
    save("evidence.json", report)
    print(json.dumps({k: v for k, v in report.items()
                      if k not in {"requests", "transcript", "performance", "stage_events"}}, indent=2), flush=True)
    if caught:
        raise SystemExit(1)


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    main()
