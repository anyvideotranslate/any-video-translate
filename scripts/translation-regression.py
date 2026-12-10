"""Run real recordings through the pipeline without touching customer billing.

This uses real, billable speech/translation services. It does not start another
worker, submit a customer job, recover jobs, or initialize shared media storage.
Baseline outputs are retained for comparison instead of the app's normal TTL.
"""
import argparse
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import traceback

ROOT = Path(__file__).resolve().parents[1]
PIPELINE = ROOT / "services/translation-worker"
DEFAULT_CLIPS = [
    "attached_assets/0__15-02-2017_21-20-52_1791540505383.mp4",
    "attached_assets/0_VID-20170205-WA0002_1791540664449.mp4",
]


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save_json(path, data):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def public_error(error):
    # HTTP exception URLs can contain credentials in query strings. Never write
    # them, request headers, or environment values into a test deliverable.
    response = getattr(error, "response", None)
    if response is not None:
        if response.status_code == 400:
            try:
                message = str(response.json().get("error", {}).get("message", ""))
                message = re.sub(r"https?://\S+", "[service URL omitted]", message)
                message = re.sub(r"(?:AIza[\w-]+|ya29\.[\w.-]+)", "[REDACTED]", message)
                return f"{type(error).__name__}: provider returned HTTP 400: {message[:800]}"
            except (ValueError, AttributeError):
                pass
        return f"{type(error).__name__}: provider returned HTTP {response.status_code}"
    message = re.sub(r"https?://\S+", "[service URL omitted]", str(error))
    return f"{type(error).__name__}: {message[:800]}"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", choices=["baseline", "after", "corrected", "corrected-retry"], required=True)
    parser.add_argument("--root", type=Path, default=ROOT / "verification/translation-regression")
    parser.add_argument("--targets", nargs="+", default=["en-US", "ta-IN"])
    parser.add_argument("--clips", nargs="+", default=DEFAULT_CLIPS)
    parser.add_argument("--cases", nargs="+", help="Run only named cases; use a separate phase to retain failures.")
    args = parser.parse_args()
    valid_cases = {f"clip-{index}-{target}" for index in range(1, len(args.clips) + 1)
                   for target in args.targets}
    if args.cases and (args.phase == "baseline" or not set(args.cases) <= valid_cases):
        raise SystemExit("Select valid comparison cases; a baseline must include every case.")
    root = args.root.resolve()
    destination = root / args.phase
    destination.mkdir(parents=True, exist_ok=True)
    if (destination / "manifest.json").exists():
        raise SystemExit("This run already exists; use a new --root. Baselines must not be overwritten.")
    paths = sorted([*PIPELINE.glob("*.py"), *PIPELINE.glob("*.json")])
    source_hashes = {path.name: sha256(path) for path in paths}
    inputs = [{"path": clip, "sha256": sha256(ROOT / clip)} for clip in args.clips]
    if args.phase == "baseline":
        snapshot = destination / "source"
        snapshot.mkdir()
        for path in paths:
            shutil.copy2(path, snapshot / path.name)
    else:
        baseline = json.loads((root / "baseline/manifest.json").read_text())
        if baseline["inputs"] != inputs or baseline["targets"] != args.targets:
            raise SystemExit("The comparison must use the same clips and targets as the baseline.")
        if args.phase.startswith("corrected"):
            snapshot = destination / "source"
            snapshot.mkdir()
            for path in paths:
                shutil.copy2(path, snapshot / path.name)
    manifest = {
        "phase": args.phase, "started_at": time.time(), "inputs": inputs,
        "targets": args.targets, "source_language": "auto", "audio_mode": "overlay",
        "selected_cases": args.cases,
        "source_hashes": source_hashes, "results": [],
        "billing": "No customer balances or shared jobs touched; real provider usage is billable.",
    }
    save_json(destination / "manifest.json", manifest)
    os.environ["JOBS_DIR"] = str(destination / "isolated-history")
    sys.path.insert(0, str(PIPELINE))
    import video_jobs as jobs

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    assert jobs._storage is None and jobs._history_loop is None
    for index, clip in enumerate(args.clips, 1):
        for target in args.targets:
            name = f"clip-{index}-{target}"
            if args.cases and name not in args.cases:
                continue
            directory = destination / name
            directory.mkdir()
            original = directory / "input.mp4"
            shutil.copy2(ROOT / clip, original)
            duration = jobs._probe_duration(original)
            if not duration:
                raise SystemExit(f"Unreadable recording: {clip}")
            job = jobs.Job(
                hashlib.sha256(name.encode()).hexdigest()[:32], directory, original,
                target, "auto", None, duration, max(1, math.ceil(duration / 60)),
                audio_mode="overlay",
            )
            print(f"START {name}: {duration:.3f}s, auto → {target}", flush=True)
            started = time.monotonic()
            result = {"case": name, "clip": clip, "target": target, "duration_sec": duration}
            try:
                jobs._process(job)
                output = directory / "output.mp4"
                timings = [line["timing"] for line in job.transcript if "timing" in line]
                gaps = [b["start"] - a["end"] for a, b in zip(timings, timings[1:])]
                result.update({
                    "status": "completed", "output": str(output.relative_to(ROOT)),
                    "output_sha256": sha256(output),
                    "output_duration_sec": jobs._probe_duration(output),
                    "voice_overlaps": sum(gap < -1 / jobs.SR for gap in gaps),
                    "minimum_voice_gap_sec": min(gaps) if gaps else None,
                    "timed_lines": len(timings),
                })
            except Exception as error:
                result.update({
                    "status": "failed", "error": public_error(error),
                    "failure_location": [
                        {"file": Path(frame.filename).name, "function": frame.name, "line": frame.lineno}
                        for frame in traceback.extract_tb(error.__traceback__)[-5:]
                    ],
                })
                if getattr(error, "translation_issue", None):
                    result["diagnosis"] = error.translation_issue
            result.update({
                "elapsed_sec": round(time.monotonic() - started, 3),
                "detected_source": job.detected_language,
                "providers_used": sorted(job.providers_used),
                "timing_stats": job.dub_stats,
                "transcript": job.transcript,
            })
            # Record successful and failed cases alike, including partial
            # transcripts. A failed baseline must never be reported as a pass.
            save_json(directory / "report.json", result)
            manifest["results"].append({k: v for k, v in result.items() if k != "transcript"})
            save_json(destination / "manifest.json", manifest)
            print(json.dumps({k: v for k, v in result.items()
                               if k not in {"transcript", "failure_location", "diagnosis"}}, ensure_ascii=False), flush=True)
    manifest["finished_at"] = time.time()
    manifest["pipeline_unchanged_during_run"] = source_hashes == {
        path.name: sha256(path) for path in paths
    }
    save_json(destination / "manifest.json", manifest)
    if not manifest["pipeline_unchanged_during_run"]:
        raise SystemExit("Pipeline changed during the run; this is not a valid frozen-version comparison.")
    if any(result["status"] != "completed" for result in manifest["results"]):
        raise SystemExit("Some real-provider cases failed; inspect the saved reports.")


if __name__ == "__main__":
    main()
