"""Real short-recording provider/subtitle matrix, isolated from customer jobs."""
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import argparse

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "verification/provider-subtitles"
DEST.mkdir(parents=True, exist_ok=True)
os.environ["JOBS_DIR"] = str(DEST / "isolated-history")
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import video_jobs as jobs
from subtitles import cues
from translation_policy import quote
import runpy
public_error = runpy.run_path(str(ROOT / "scripts/translation-regression.py"))["public_error"]
import numpy as np

original = ROOT / "attached_assets/0_VID-20170205-WA0002_1791540664449.mp4"
duration = jobs._probe_duration(original)
assert jobs._storage is None and jobs._history_loop is None
cases = [(lang, enabled) for lang in ("en", "hi", "ta", "ar", "ja", "yo") for enabled in (False, True)]
cases += [("kn", True), ("so", True)]
parser = argparse.ArgumentParser()
parser.add_argument("--retry-failed", action="store_true")
args = parser.parse_args()
previous = json.loads((DEST / "manifest.json").read_text()) if args.retry_failed else []
retry_names = {r["case"] for r in previous if not r.get("checks_passed")}
results = [r for r in previous if r.get("checks_passed")]


def rms(path):
    data = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn",
        "-ac", "1", "-ar", "24000", "-f", "f32le", "-"], check=True, capture_output=True).stdout
    samples = np.frombuffer(data, dtype="<f4")
    return float(np.sqrt(np.mean(samples ** 2)))


for target, enabled in cases:
    name = f"{target}-{'subtitles' if enabled else 'plain'}"
    if args.retry_failed and name not in retry_names:
        continue
    folder = DEST / name
    if folder.exists():
        if not args.retry_failed:
            raise SystemExit("Do not overwrite a real-provider test; archive it before retrying.")
        folder.rename(DEST / f"{name}-failed-{time.time_ns()}")
    folder.mkdir()
    input_path = folder / "input.mp4"
    shutil.copy2(original, input_path)
    cost = quote(duration, "hi", target, enabled)
    job = jobs.Job(hashlib.sha256(name.encode()).hexdigest()[:32], folder, input_path,
        target, "auto", None, duration, cost["minutes"], audio_mode="mute",
        add_subtitles=enabled, african_access=True, confirmed_multiplier=cost["multiplier"])
    print(f"START {name}", flush=True)
    result = {"case": name, "target": target, "quote": cost, "duration_sec": duration,
              "billing": "Provider usage only; no customer credits debited."}
    started = time.monotonic()
    try:
        jobs._process(job)
        result.update(status="completed", provider=job.voice_provider,
            providers_used=sorted(job.providers_used), transcript=job.transcript,
            subtitles_only=job.subtitles_only, add_subtitles=job.add_subtitles,
            output=str((folder / "output.mp4").relative_to(ROOT)))
        assert job.voice_provider == cost["voice_provider"]
        assert (folder / "subtitles.srt").exists() == job.add_subtitles
        if job.add_subtitles:
            assert (folder / "captions.vtt").read_text().startswith("WEBVTT")
            assert (folder / "download.mp4").stat().st_size > 1000
            pages = cues(job.transcript, job.subtitles_only)
            assert pages and all(len(p["text"].splitlines()) <= 2 for p in pages)
            result["caption_pages"] = pages
            result["download"] = str((folder / "download.mp4").relative_to(ROOT))
            at = pages[0]["start"] + min(.4, (pages[0]["end"] - pages[0]["start"]) / 2)
            subprocess.run(["ffmpeg", "-v", "error", "-ss", str(at), "-i",
                str(folder / "download.mp4"), "-frames:v", "1", "-y", str(folder / "caption-frame.png")],
                check=True, capture_output=True)
        if job.subtitles_only:
            ratio = rms(folder / "output.mp4") / rms(input_path)
            result["original_audio_level_change_db"] = 20 * math.log10(ratio)
            assert abs(result["original_audio_level_change_db"]) < .2
            assert not job.voice_provider and cost["multiplier"] == .5 and cost["subtitle_minutes"] == 0
        else:
            intervals = [x["timing"] for x in job.transcript]
            assert all(b["start"] >= a["end"] + .149 for a, b in zip(intervals, intervals[1:]))
        result["checks_passed"] = True
    except Exception as error:
        result.update(status="failed", error=public_error(error), provider=job.voice_provider,
                      providers_used=sorted(job.providers_used), transcript=job.transcript)
    result["elapsed_sec"] = round(time.monotonic() - started, 2)
    (folder / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    results.append(result)
    (DEST / "manifest.json").write_text(json.dumps(results, ensure_ascii=False, indent=2))
    print(f"END {name}: {result['status']}", flush=True)

raise SystemExit(0 if all(r.get("checks_passed") for r in results) else 1)
