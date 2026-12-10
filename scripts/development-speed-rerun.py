"""One creator-authorized fresh EN->TA rerun, isolated from credits and live jobs."""
import base64
from collections import Counter
from dataclasses import asdict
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
import translation_v2_jobs as bridge
from job_storage import JobStorage

OUT = ROOT / "generated-artifacts/development-speed-rerun"
SOURCE = Path("/tmp/avt_jobs/2def4033ad724f6badac102123fba655/input.mp4")
OLD_ID = "2def4033ad724f6badac102123fba655"
if "--verify-performance" in sys.argv:
    SOURCE = OUT / "scratch/input.mp4"
    OUT = ROOT / "generated-artifacts/development-speed-verification"
    if "--final-speed-check" in sys.argv:
        OUT = ROOT / "generated-artifacts/development-speed-final"


def save(name, data):
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=2))


def main():
    if os.getenv("NODE_ENV", "development") == "production":
        raise RuntimeError("This benchmark is development only.")
    prior = None
    if (OUT / "evidence.json").exists():
        if "--continue-existing" not in sys.argv:
            raise RuntimeError("The authorized single rerun already has evidence; do not repeat it.")
        prior = json.loads((OUT / "evidence.json").read_text())
        assert prior["status"] == "failed" and prior["error"]["message"] == "file does not start with RIFF id"
        shutil.copy2(OUT / "evidence.json", OUT / "interrupted-meter-evidence.json")
    os.environ.update(TRANSLATION_V2_ENABLED="true", TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped", TRANSLATION_V2_GROUP_SIZE="3-4",
                      TRANSLATION_V2_MAX_TEMPO="1.4", TRANSLATION_V2_STREAMING="true")
    assert j._storage is None and j._history_loop is None and not j.JOBS
    storage = JobStorage(namespace="development")
    old = (json.loads((ROOT / "generated-artifacts/development-speed-rerun/baseline.json").read_text())
           if "--verify-performance" in sys.argv else
           json.loads(storage.client.download_as_text(storage.key(OLD_ID, "state.json"))))
    assert old["stage"] == "done" and abs(old["duration"]-211.5439) < .01
    assert not any(r["stage"] not in ("done", "failed", "removed") for r in storage.snapshots())
    OUT.mkdir(parents=True, exist_ok=True)
    save("baseline.json", {k: old.get(k) for k in (
        "stage", "duration", "source_lang", "target_lang", "audio_mode", "created", "finished",
        "completed_lines", "dub_stats", "transcript")})
    scratch = OUT / "scratch"
    scratch.mkdir(exist_ok=True)
    started = time.monotonic()
    transfer = time.monotonic()
    shutil.copy2(SOURCE, scratch / "input.mp4")
    local_copy_seconds = time.monotonic()-transfer
    assert old["target_lang"] == "ta" and old["source_lang"] == "en"
    job = j.Job(uuid.uuid4().hex, scratch, scratch / "input.mp4", "ta", "en", None,
                old["duration"], 0, audio_mode=old["audio_mode"], priority="paid")
    # No account admission, credit reservation, customer history or media storage.
    job.owner_id = ""
    if prior:
        job.prepared_utterances = prior["asr_utterances"]
        job.detected_language = "en"
    lock = threading.Lock()
    requests, voice_calls, events, asr = [], [], [], []
    translation_span = []
    original_http, original_synth = p.HTTP.request, p.synthesize_speech
    original_prepare, original_asr = bridge.prepare, j.transcribe_utterances
    original_set = job.set

    def mark(stage, progress):
        with lock:
            events.append({"stage": stage, "at": time.monotonic()-started})
        print(f"STAGE {stage} elapsed={time.monotonic()-started:.2f}s", flush=True)
        return original_set(stage, progress)

    def observe_http(method, url, *args, **kwargs):
        body = kwargs.get("json") or {}
        kind = ("openai" if "api.openai.com" in str(url) else
                "gemini_tts" if "texttospeech.googleapis.com/v1/text:synthesize" in str(url) else
                "groq_stt" if "api.groq.com" in str(url) else None)
        begin = time.monotonic()
        response = original_http(method, url, *args, **kwargs)
        if kind:
            record = {"kind": kind, "status": response.status_code,
                      "start": begin-started, "end": time.monotonic()-started}
            record["rate_headers"] = {k: v for k, v in response.headers.items()
                                      if k.startswith("x-ratelimit") or k == "retry-after"}
            if response.is_success:
                try:
                    data = response.json()
                    record["usage"] = data.get("usage", data.get("usageMetadata"))
                    if kind == "openai":
                        record["model"] = body["model"]
                        record["purpose"] = body.get("response_format", {}).get("json_schema", {}).get("name")
                        record["response_content"] = data["choices"][0]["message"].get("content")
                    elif kind == "groq_stt":
                        record["model"] = kwargs.get("data", {}).get("model", p.WHISPER_MODEL)
                    elif kind == "gemini_tts":
                        assert body["voice"]["modelName"] == "gemini-2.5-flash-tts"
                        assert set(body["input"]) == {"text"}
                        record["input_characters"] = len(body["input"]["text"])
                        record["input_utf8_bytes"] = len(body["input"]["text"].encode())
                        raw = base64.b64decode(data["audioContent"])
                        audio_folder = OUT / "metered-audio"
                        audio_folder.mkdir(exist_ok=True)
                        audio_path = audio_folder / f"{uuid.uuid4().hex}.mp3"
                        audio_path.write_bytes(raw)
                        record["audio_seconds"] = j._probe_duration(audio_path)
                        record["input_text"] = body["input"]["text"]
                        record["audio_path"] = str(audio_path.relative_to(ROOT))
                        if record["audio_seconds"] is None:
                            record["metering_error"] = "audio_duration_unavailable"
                except Exception as measurement_error:
                    # Observation must never discard a successful paid response.
                    record["metering_error"] = type(measurement_error).__name__
            with lock:
                requests.append(record)
        return response

    def voices(*args, **kwargs):
        begin = time.monotonic()
        path = original_synth(*args, **kwargs)
        with lock:
            voice_calls.append({"path": path.name, "start": begin-started, "end": time.monotonic()-started})
        return path

    def translations(*args, **kwargs):
        begin = time.monotonic()
        try:
            if prior:
                kwargs["request"] = reuse_accepted
            return original_prepare(*args, **kwargs)
        finally:
            translation_span.extend([begin-started, time.monotonic()-started])

    def speech(*args, **kwargs):
        rows = original_asr(*args, **kwargs)
        asr.extend(asdict(u) for u in rows)
        return rows

    def reuse_accepted(model, payload, check):
        from translation_v2 import first_words
        cached = {r["line_id"]: r for r in prior["transcript"]
                  if r["steps"]["translation"]["status"] == "translated"}
        pending = [r for r in payload["target_lines"] if r["id"] not in cached]
        replies = []
        for row in payload["target_lines"]:
            if row["id"] in cached:
                accepted = cached[row["id"]]
                assert row["text"] == accepted["original"]
                replies.append({"line_id": row["id"], "source_first_words": first_words(row["text"]),
                                "translation": accepted["text"],
                                "delivery_note": accepted["steps"]["translation"]["delivery_note"]})
        if pending:
            response = bridge.request_group(model, {**payload, "target_lines": pending}, check)
            if response.get("_error"):
                return response
            replies.extend(response.get("translations", []))
        return {"translations": replies}

    p.HTTP.request, p.synthesize_speech = observe_http, voices
    bridge.prepare, j.transcribe_utterances, job.set = translations, speech, mark
    error = None
    logging.basicConfig(level=logging.INFO)
    print("START single fresh English->Tamil benchmark; customer credits unchanged", flush=True)
    try:
        j._process(job)
        timing = [row["timing"] for row in job.transcript]
        assert all(b["start"] >= a["end"]+.149 for a, b in zip(timing, timing[1:]))
        assert all(row["tempo"] <= 1.4+1e-9 and row["shortening_attempts"] <= 1 for row in timing)
        assert job.completed_lines == len(job.transcript)
        assert j._probe_duration(scratch / "output.mp4") <= job.duration+2
        shutil.copy2(scratch / "output.mp4", OUT / "translated.mp4")
    except Exception as exc:
        error = {"type": type(exc).__name__, "message": str(exc)}
        print("FAILED", error, flush=True)
    finally:
        elapsed = time.monotonic()-started
        p.HTTP.request, p.synthesize_speech = original_http, original_synth
        bridge.prepare, j.transcribe_utterances = original_prepare, original_asr
    stage_start = {event["stage"]: event["at"] for event in events}
    stages = {"upload_network_seconds": None, "saved_file_copy_seconds": local_copy_seconds}
    if "transcribing" in stage_start:
        stages["extraction_seconds"] = stage_start["transcribing"]-stage_start["extracting"]
    if "translating" in stage_start:
        stages["speech_to_text_seconds"] = stage_start["translating"]-stage_start["transcribing"]
    if translation_span:
        stages["translation_elapsed_seconds"] = translation_span[1]-translation_span[0]
    if voice_calls:
        stages["voice_elapsed_seconds"] = max(r["end"] for r in voice_calls)-min(r["start"] for r in voice_calls)
        stages["first_voice_started_seconds"] = min(r["start"] for r in voice_calls)
    if "mixing" in stage_start:
        stages["mixing_seconds"] = elapsed-stage_start["mixing"]
        stages["translation_voices_and_placement_overlap_seconds"] = stage_start["mixing"]-stage_start["translating"]
    timings = [r.get("timing", {}) for r in job.transcript]
    rewrite_lines = [i+1 for i, r in enumerate(job.transcript)
                     if r.get("steps", {}).get("translation", {}).get("timing_retry")]
    revoiced_lines = [i+1 for i, r in enumerate(job.transcript)
                     if sum(len(c["attempts"]) for c in r.get("steps", {}).get("speech", {}).get("length_checks", [])) > 1]
    all_requests = (prior["requests"] if prior else []) + requests
    successful = [r for r in all_requests if r["status"] == 200]
    openai = [r for r in successful if r["kind"] == "openai" and r.get("usage")]
    token_cost = 0
    for record in openai:
        usage = record["usage"]
        cached = usage.get("prompt_tokens_details", {}).get("cached_tokens", 0)
        token_cost += ((usage["prompt_tokens"]-cached)*2+cached*.5+usage["completion_tokens"]*8)/1e6
    gemini = [r for r in successful if r["kind"] == "gemini_tts"]
    audio_seconds = sum(r.get("audio_seconds") or 0 for r in gemini)
    approximate_text_tokens = sum(r.get("input_utf8_bytes", 0)/4 for r in gemini)
    google_estimate = audio_seconds*25*10/1e6 + approximate_text_tokens*.5/1e6
    stt_rate = .04 if p.WHISPER_MODEL == "whisper-large-v3-turbo" else .111
    stt_estimate = max(10, job.duration)*stt_rate/3600 if asr or (prior and prior["asr_utterances"]) else 0
    total_processing = elapsed+(prior["total_elapsed_seconds"] if prior else 0)
    if prior:
        stages["initial_interrupted_attempt"] = prior["stages"]
        stages["continuation_seconds"] = elapsed
        stages["speech_to_text_seconds"] = prior["stages"]["speech_to_text_seconds"]
        stages["translation_elapsed_seconds"] += prior["stages"].get("translation_elapsed_seconds", 0)
    lost_successes = 0
    if prior:
        initial_log = Path("/tmp/replit-background-tasks/298c8e28-c583-4a77-93d3-f772715f5315.log").read_text()
        lost_successes = initial_log.count('POST https://texttospeech.googleapis.com/v1/text:synthesize "HTTP/1.1 200 OK"')
    report = {
        "status": "failed" if error else "completed", "error": error, "source_duration_seconds": job.duration,
        "total_elapsed_seconds": total_processing, "goal_met": not error and total_processing <= job.duration,
        "baseline_elapsed_seconds": old["finished"]-old["created"], "stages": stages,
        "stage_note": "Translation and voices overlap: do not sum their elapsed windows. Upload reuses the saved input; browser/network upload was not remeasured.",
        "continuation_note": "Recorder mistakenly expected WAV instead of MP3. Continued same case with retained ASR and accepted translations; no full translation/STT rerun. Total processing includes interrupted attempt but excludes human repair time." if prior else None,
        "source_lines": len(job.transcript), "completed_lines": job.completed_lines,
        "output_duration_seconds": j._probe_duration(OUT / "translated.mp4") if not error else None,
        "rewrite_lines": rewrite_lines, "rewrite_line_count": len(rewrite_lines),
        "revoiced_lines": revoiced_lines, "revoiced_line_count": len(revoiced_lines),
        "request_counts": dict(Counter(r["kind"] for r in all_requests)),
        "http_429_counts": dict(Counter(r["kind"] for r in all_requests if r["status"] == 429)),
        "unmetered_gemini_successes_in_interrupted_attempt": lost_successes,
        "metering_errors": [r for r in requests if r.get("metering_error")],
        "local_timing_flags": sum(r.get("flagged", False) for r in timings),
        "maximum_local_drift_seconds": max((r.get("max_drift_seconds", 0) for r in timings), default=0),
        "cost_usd": {"openai_metered_token_cost": token_cost, "gemini_estimate": google_estimate,
                     "groq_stt_estimate": stt_estimate, "estimated_total": token_cost+google_estimate+stt_estimate,
                     "unmetered_interruption_note": f"Excluded {lost_successes} successful MP3 responses discarded by the broken recorder; their actual audio duration/charge is unavailable. Estimated total is a lower bound, not the full invoice." if lost_successes else None,
                     "note": f"Google audio tokens: 25/s at $10/M; text tokens estimated from UTF8 bytes/4 at $0.50/M because Cloud TTS does not return token usage. Groq {p.WHISPER_MODEL} ${stt_rate}/h. OpenAI GPT-4.1 $2/M input, $0.50/M cached, $8/M output. Taxes, infrastructure and final provider invoices excluded."},
        "google_generated_seconds_including_retries": audio_seconds,
        "quota_confirmation": "Configured account cannot read quota APIs (403). Approved 200/min is user-reported, not independently verified; development gate 180/min with 10 shared slots.",
        "customer_credit_charge": 0, "billing_note": "Isolated creator-authorized development benchmark. Original regular job was 4 credits; billing code unchanged.",
        "output": str((OUT / "translated.mp4").relative_to(ROOT)) if not error else None,
        "source_sha256": hashlib.sha256((scratch/"input.mp4").read_bytes()).hexdigest(),
        "transcript": job.transcript, "asr_utterances": asr or (prior["asr_utterances"] if prior else []),
        "requests": all_requests, "events": events,
    }
    save("evidence.json", report)
    save("summary.json", {k: v for k, v in report.items() if k not in ("transcript", "asr_utterances", "requests")})
    print(json.dumps({k: report[k] for k in ("status", "total_elapsed_seconds", "stages", "rewrite_line_count",
                                           "revoiced_line_count", "cost_usd", "goal_met", "http_429_counts")}), flush=True)
    return 0 if report["goal_met"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
