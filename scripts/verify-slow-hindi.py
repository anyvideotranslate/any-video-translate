"""Translate the supplied slow-speaking recording with the current pipeline.

Real provider usage is billable. No customer jobs, balances, worker startup or
shared storage are involved. Existing recordings and test runs are never replaced.
"""
import hashlib
import importlib.util
import json
import logging
import math
import os
from pathlib import Path
import shutil
import statistics
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
PIPELINE = ROOT / "services/translation-worker"
CLIP = ROOT / "attached_assets/Praveen_Kumar_Sreedharan_-_SAM's_PERSPECTIVE_(480p,_h264)_1791551256119.mp4"
DEST = ROOT / "verification/slow-speaking-hindi"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(report):
    temporary = DEST / "report.json.tmp"
    temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    temporary.replace(DEST / "report.json")


def main():
    if DEST.exists():
        raise SystemExit("This recording run already exists; do not overwrite its evidence.")
    DEST.mkdir(parents=True)
    snapshot = DEST / "source"
    snapshot.mkdir()
    paths = sorted([*PIPELINE.glob("*.py"), *PIPELINE.glob("*.json")])
    hashes = {p.name: digest(p) for p in paths}
    for path in paths:
        shutil.copy2(path, snapshot / path.name)
    report = {
        "status": "running", "input": str(CLIP.relative_to(ROOT)),
        "input_sha256": digest(CLIP), "target": "hi-IN", "source_language": "auto",
        "audio_mode": "overlay", "started_at": time.time(), "source_hashes": hashes,
        "billing": "Real provider usage; no customer balances or shared jobs touched.",
        "listening_quality": "Not independently approved.",
    }
    save(report)
    os.environ["JOBS_DIR"] = str(DEST / "isolated-history")
    sys.path.insert(0, str(PIPELINE))
    import video_jobs as jobs
    from translation_policy import voice_provider
    assert jobs._storage is None and jobs._history_loop is None
    assert voice_provider("hi-IN") == "gemini"
    duration = jobs._probe_duration(CLIP)
    if not duration:
        raise SystemExit("The recording duration could not be read.")
    # Use the complete supplied recording, not a fast/short excerpt.
    media = DEST / "media"
    media.mkdir()
    job = jobs.Job(
        "slow-speaking-hindi-verification", media, CLIP, "hi-IN", "auto", None,
        duration, max(1, math.ceil(duration / 60)), audio_mode="overlay",
    )
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    spec = importlib.util.spec_from_file_location("regression_helpers", ROOT / "scripts/translation-regression.py")
    helpers = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helpers)
    report["duration_sec"] = duration
    save(report)
    started = time.monotonic()
    try:
        jobs._process(job)
        output = media / "output.mp4"
        timings = [line["timing"] for line in job.transcript if "timing" in line]
        gaps = [b["start"] - a["end"] for a, b in zip(timings, timings[1:])]
        ratios = []
        detail = []
        for index, line in enumerate(job.transcript):
            placed = line.get("timing")
            if not placed:
                continue
            source_span = max(0, line["end"] - line["start"])
            voice_span = placed["end"] - placed["start"]
            ratio = voice_span / source_span if source_span else None
            if ratio is not None:
                ratios.append(ratio)
            detail.append({
                "line": index + 1, "source_start": line["start"],
                "source_end": line["end"], "source_span_sec": source_span,
                "hindi_start": placed["start"], "hindi_end": placed["end"],
                "hindi_voice_sec": voice_span, "hindi_to_source_span_ratio": ratio,
                "remaining_slot_sec": placed["available_seconds"] - voice_span,
                "tempo": placed["tempo"], "onset_drift_sec": placed["drift_seconds"],
                "shortening_attempts": placed["shortening_attempts"],
            })
        speech_providers = sorted({
            line.get("steps", {}).get("speech", {}).get("provider", "unknown")
            for line in job.transcript
        })
        report.update({
            "status": "completed", "output": str(output.relative_to(ROOT)),
            "output_sha256": digest(output), "output_duration_sec": jobs._probe_duration(output),
            "voice_overlaps": sum(gap < -1 / jobs.SR for gap in gaps),
            "minimum_voice_gap_sec": min(gaps) if gaps else None,
            "timed_lines": len(timings), "speech_providers": speech_providers,
            "median_hindi_to_source_span_ratio": statistics.median(ratios) if ratios else None,
            "pacing": detail,
            "pacing_policy": (
                "Current fitting only accelerates lines that exceed their slots. "
                "It does not slow shorter Hindi speech to match a slow original, "
                "or reproduce pauses within a source utterance. Source utterance "
                "onsets are preserved unless an earlier voice needs more time."
            ),
        })
        assert speech_providers == ["gemini"]
        assert report["voice_overlaps"] == 0
        assert report["output_duration_sec"] + .1 >= duration
    except Exception as error:
        report.update(status="failed", error=helpers.public_error(error))
    report.update({
        "elapsed_sec": round(time.monotonic() - started, 3),
        "detected_source": job.detected_language, "providers_used": sorted(job.providers_used),
        "timing_stats": job.dub_stats, "transcript": job.transcript,
        "finished_at": time.time(),
        "pipeline_unchanged_during_run": hashes == {p.name: digest(p) for p in paths},
    })
    save(report)
    print(json.dumps({k: v for k, v in report.items()
                      if k not in {"transcript", "source_hashes", "pacing"}}, indent=2), flush=True)
    if report["status"] != "completed" or not report["pipeline_unchanged_during_run"]:
        raise SystemExit("Recording verification did not pass; inspect the retained report.")


if __name__ == "__main__":
    main()
