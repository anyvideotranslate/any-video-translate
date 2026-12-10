"""Exactly two isolated development pipeline runs; no billing, history or live storage."""
from dataclasses import asdict
import argparse
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import time
import uuid
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/v2-number-length-development"
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import httpx
import pipeline as p
import video_jobs as j
import translation_v2 as v
from translation_v2_numbers import numbers_match, digit_values, source_digits


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2))


def duration(path):
    return float(subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(path)], text=True))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--recover-short", action="store_true",
                        help="Reuse retained fresh ASR, accepted translations and Gemini audio after optional-repair failure.")
    parser.add_argument("--prove-overlength", action="store_true",
                        help="Free negative-path proof with retained speech and intentionally rejected optional rewrites.")
    args = parser.parse_args()
    assert os.getenv("NODE_ENV", "development") != "production"
    assert v.enabled() and v.configured_model() == "gpt-6.1-terra"
    assert v.configured_mode() == "grouped" and v.configured_group_size() == (3, 4)
    assert j._storage is None and j._history_loop is None and not j.JOBS
    OUT.mkdir(parents=True, exist_ok=True)
    long_clip = OUT / "input-3min.mp4"
    if not long_clip.exists():
        original = next((ROOT / "attached_assets").glob("Praveen*.mp4"))
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(original), "-t", "180",
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
                        "-c:a", "aac", str(long_clip)], check=True)
    p.HTTP.close()
    p.HTTP = httpx.Client(timeout=httpx.Timeout(180, connect=20), verify=ssl.create_default_context())
    cases = [("short-20s", ROOT / "generated-artifacts/live-backend-smoke/input.mp4"),
             ("long-3min", long_clip)]
    if args.prove_overlength:
        cases = [("overlength-proof", cases[0][1])]
    actual_asr = j.transcribe_utterances
    results = []
    for name, clip in cases:
        report_path = OUT / f"{name}.json"
        previous = None
        if args.prove_overlength:
            previous = json.loads((OUT / "attempts/short-20s-original-failure.json").read_text())
        if report_path.exists():
            previous = json.loads(report_path.read_text())
            if args.recover_short and previous["status"] == "completed":
                results.append({k:value for k,value in previous.items() if k not in ("transcript", "asr", "number_checks")})
                continue
            if not args.recover_short or name != "short-20s":
                raise RuntimeError("Existing evidence must be inspected before authorizing another paid run: " + name)
            retained = OUT / "attempts" / "short-20s-original-failure.json"
            if retained.exists():
                previous = json.loads(retained.read_text())
            else:
                save(retained, previous)
        cached_directory = OUT / "scratch" / ("short-20s" if args.prove_overlength else name)
        if args.prove_overlength:
            scratch = OUT / "scratch/overlength-proof"
        else:
            scratch = cached_directory / "recovery" if previous else cached_directory
        scratch.mkdir(parents=True, exist_ok=True)
        source = scratch / "input.mp4"
        shutil.copy2(clip, source)
        seconds = duration(source)
        job = j.Job(uuid.uuid4().hex, scratch, source, "ml", "en", None,
                    seconds, 0, audio_mode="mute", filename=clip.name, priority="paid")
        if previous:
            job.prepared_utterances = previous["asr"]
        asr, stages = [], []
        def capture_asr(*args, **kwargs):
            utterances = actual_asr(*args, **kwargs)
            asr.extend(asdict(u) for u in utterances)
            return utterances
        j.transcribe_utterances = capture_asr
        started = time.monotonic()
        original_set = job.set
        def capture_stage(stage, progress):
            stages.append({"stage": stage, "elapsed_seconds": round(time.monotonic()-started, 3)})
            original_set(stage, progress)
        job.set = capture_stage
        status, error, output = "completed", None, None
        print("START", name, "source_seconds", seconds, flush=True)
        replay = ExitStack()
        if previous:
            import translation_v2_jobs as bridge
            import translation_v2_client as client
            cached_lines = {row["line_id"]: row for row in previous["transcript"]}
            def original_text(row):
                history = row["steps"]["translation"].get("timing_retry", {}).get("history", [])
                return history[0]["input"]["previous_translation"] if history else row["text"]
            def groups(model, payload, check):
                check()
                return {"translations": [{"line_id": row["id"],
                    "source_first_words": row["source_first_words"],
                    "translation": original_text(cached_lines[row["id"]]),
                    "delivery_note": ""} for row in payload["target_lines"]]}
            original_request = client._request
            used_rewrites = set()
            def requests(model, payload, check, system, schema, schema_name):
                line_id = payload.get("target_line", {}).get("id")
                history = cached_lines.get(line_id, {}).get("steps", {}).get("translation", {}).get("timing_retry", {}).get("history", [])
                if schema_name == "timing_shortening" and history and line_id not in used_rewrites:
                    used_rewrites.add(line_id)
                    return deepcopy(history[0]["output"])
                return original_request(model, payload, check, system, schema, schema_name)
            original_speech = p.synthesize_speech
            def voices(text, target, speaker, gender, out_base, **kwargs):
                for row in previous["transcript"]:
                    speech = row["steps"].get("speech", {})
                    for audit in speech.get("length_checks", []):
                        path = cached_directory / audit["accepted_path"]
                        if audit["input"] == text and path.exists():
                            destination = job.dir / path.name
                            if destination != path:
                                shutil.copy2(path, destination)
                            details = kwargs.get("step_details")
                            if details is not None:
                                details["steps"]["speech"] = {k:deepcopy(value) for k,value in speech.items()
                                    if k not in ("length_checks", "length_flagged")}
                                details["steps"]["speech"]["input"] = text
                            return destination
                if args.prove_overlength:
                    raise RuntimeError("Free proof cannot request new speech.")
                return original_speech(text, target, speaker, gender, out_base, **kwargs)
            replay.enter_context(patch.object(bridge, "request_group", side_effect=groups))
            replay.enter_context(patch.object(client, "_request", side_effect=requests))
            replay.enter_context(patch.object(p, "synthesize_speech", side_effect=voices))
            if args.prove_overlength:
                replay.enter_context(patch("translation_v2_voice.shorter_line",
                    side_effect=p.TranslationError("Intentionally rejected optional rewrite for free overlength proof")))
                replay.enter_context(patch.object(j, "prepare_speech_voices"))
        try:
            j._process(job)
            output = OUT / f"{name}-malayalam.mp4"
            shutil.copy2(scratch / "output.mp4", output)
        except Exception as exc:
            status, error = "failed", type(exc).__name__
            print("FAILED", name, error, flush=True)
            import traceback
            print("TRACE", [(f.name,f.lineno) for f in traceback.extract_tb(exc.__traceback__)], flush=True)
        finally:
            replay.close()
            j.transcribe_utterances = actual_asr
        elapsed = time.monotonic()-started
        numeric = [{"source": row["original"], "text": row["text"],
                    "source_digits": digit_values(source_digits(row["original"])),
                    "translation_digits": digit_values(row["text"]),
                    "passed": numbers_match(row["original"], row["text"])}
                   for row in job.transcript]
        report = {
            "case": name, "status": status, "error_type": error,
            "source_seconds": seconds, "output_seconds": duration(output) if output else None,
            "processing_seconds": round(elapsed + (previous["processing_seconds"] if previous else 0), 3),
            "recovery_seconds": round(elapsed, 3) if previous else None,
            "stages": stages, "transcript": job.transcript, "asr": previous["asr"] if previous else asr,
            "number_checks": numeric, "all_numbers_passed": bool(numeric) and all(r["passed"] for r in numeric),
            "over_length": bool(job.dub_stats.get("over_length")), "timing_stats": job.dub_stats,
            "max_tempo": max((r.get("timing", {}).get("tempo", 1) for r in job.transcript), default=1),
            "voice_overlaps": sum(b["timing"]["start"] < a["timing"]["end"] for a,b in
                zip(job.transcript, job.transcript[1:]) if "timing" in a and "timing" in b),
            "source_sha256": hashlib.sha256(clip.read_bytes()).hexdigest(),
            "output": str(output.relative_to(ROOT)) if output else None,
            "scope": "Fresh development extraction, English STT, GPT-4.1 grouped 3-4, Gemini voice and FFmpeg. No billing/history/storage; no Intron; numeric correctness from text only, not spoken ASR.",
        }
        if previous:
            report["scope"] = "Retained fresh English ASR, accepted GPT-4.1 grouped translations and Gemini audio. Rechecked numeric guard, remaining optional repairs, ordered placement and full moving-video mux. Processing time includes the failed original attempt plus recovery. No billing/history/storage or Intron."
        if args.prove_overlength:
            report["scope"] = "Free negative-path proof: retained original source/text/Gemini speech, optional rewrites intentionally rejected. No new ASR, translation, speech or Intron calls. Proves complete >source+2 output, moving-video stretch and admin overlength metadata; not a fresh benchmark."
        save(report_path, report)
        results.append({k: value for k,value in report.items() if k not in ("transcript", "asr", "number_checks")})
        save(OUT / ("overlength-summary.json" if args.prove_overlength else "summary.json"), results)
        print("END", name, status, "processing_seconds", round(elapsed,2),
              "output_seconds", report["output_seconds"], "numbers", report["all_numbers_passed"], flush=True)
    assert all(r["status"] == "completed" and r["all_numbers_passed"] and
               r["max_tempo"] <= 1.4 and r["voice_overlaps"] == 0 for r in results)
    assert j._storage is None and j._history_loop is None and not j.JOBS
    if args.prove_overlength:
        assert results[0]["over_length"] and results[0]["output_seconds"] > results[0]["source_seconds"] + 2


if __name__ == "__main__":
    main()
