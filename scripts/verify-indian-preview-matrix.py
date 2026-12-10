"""Bounded real-media checks, isolated from customer jobs and billing.

Baseline preserves speech-recognition failures on all four unchanged sources.
After runs ten-second full-pipeline matrix cases plus the full Kannada regression.
Existing results are never overwritten or automatically retried.
"""
import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("phase", choices=["baseline", "after"])
parser.add_argument("--root", type=Path, default=ROOT / "generated-artifacts/indian-preview-fix")
args = parser.parse_args()
dest = args.root.resolve() / args.phase
dest.mkdir(parents=True, exist_ok=True)
os.environ["JOBS_DIR"] = str(dest / "isolated-history")
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline
import video_jobs as jobs
from translation_policy import quote

sources = json.loads((ROOT / "generated-artifacts/build21/detection/before.json").read_text())
inputs = {lang: ROOT / sources[key]["source"] for lang, key in
          [("kn", "uploaded-1"), ("te", "te"), ("ta", "ta"), ("hi", "hi")]}


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2))


def safe_error(error):
    # Never retain provider request URLs, headers or response bodies.
    chain = error
    certificate = False
    while chain:
        certificate |= "CERTIFICATE_VERIFY_FAILED" in str(chain)
        chain = chain.__cause__
    return {"type": type(error).__name__, "certificate_verify_failed": certificate,
            "message": str(error)[:200] if isinstance(error, RuntimeError) else "Provider transport failure"}


inputs_path = dest / "inputs.json"
if inputs_path.exists():
    raise SystemExit("This phase already exists. Keep its evidence and select a new --root.")
save(inputs_path, {
    "sources": {lang: {"path": str(path.relative_to(ROOT)),
                      "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
                for lang, path in inputs.items()},
    "worker_hashes": {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                      for p in (ROOT / "services/translation-worker").glob("*.py")},
    "billing": "Isolated jobs only; no customer ledger or worker recovery; provider usage is billable",
})


async def run():
    assert jobs._storage is None and jobs._history_loop is None
    if args.phase == "baseline":
        for lang, source in inputs.items():
            folder = dest / lang
            folder.mkdir(exist_ok=True)
            if (folder / "result.json").exists():
                continue
            wav = folder / "source.wav"
            # Kannada uses the entire user-supplied recording (batch STT path).
            command = ["ffmpeg", "-v", "error", "-i", str(source)]
            if lang != "kn":
                command += ["-t", "10"]
            subprocess.run(command + ["-vn", "-ac", "1", "-ar", "16000", "-y", str(wav)], check=True)
            started = time.monotonic()
            try:
                utterances = await asyncio.to_thread(pipeline.transcribe_utterances, wav, lang)
                result = {"passed": bool(utterances), "utterances": [vars(u) for u in utterances]}
            except Exception as error:
                result = {"passed": False, "error": safe_error(error)}
            result["elapsed_sec"] = round(time.monotonic() - started, 3)
            save(folder / "result.json", result)
            print("BASELINE", lang, result["passed"], result.get("error", ""), flush=True)
        return

    cases = [(source, target, subs, False) for source in inputs
             for target in ["as-IN", "bn-IN", "hi-IN", "en-US"] for subs in [True, False]]
    cases.insert(0, ("kn", "as-IN", True, True))
    for source_lang, target, subs, full in cases:
        name = f"{source_lang}-{target}-{'subtitles' if subs else 'dub'}" + ("-full-regression" if full else "")
        folder = dest / name
        folder.mkdir(exist_ok=True)
        result_path = folder / "result.json"
        if result_path.exists():
            continue
        job_id = hashlib.sha256(name.encode()).hexdigest()[:32]
        source = folder / "input.mp4"
        command = ["ffmpeg", "-v", "error", "-i", str(inputs[source_lang])]
        if not full:
            command += ["-t", "10"]
        subprocess.run(command + ["-c", "copy", "-y", str(source)], check=True)
        duration = jobs._probe_duration(source)
        cost = quote(duration, source_lang, target, True, subs)
        if not subs and cost["subtitles_only"]:
            save(result_path, {"case": name, "source": source_lang, "target": target,
                               "mode": "dub", "full_recording": full, "passed": None,
                               "skipped": True, "reason": "No enabled target dubbing voice"})
            print("SKIP", name, "No enabled target dubbing voice", flush=True)
            continue
        job = jobs.Job(job_id, folder, source, target, source_lang, None, duration,
                       cost["minutes"], audio_mode="overlay" if subs else "mute",
                       add_subtitles=True, subtitles_only=subs,
                       confirmed_multiplier=cost["multiplier"])
        jobs.JOBS[job_id] = job
        print("BEGIN", name, flush=True)
        started = time.monotonic()
        result = {"case": name, "source": source_lang, "target": target,
                  "mode": "subtitles" if subs else "dub", "full_recording": full}
        try:
            await asyncio.to_thread(jobs._process, job)
            assert job.transcript, "No translated dialogue"
            assert (folder / "subtitles.srt").stat().st_size > 10, "No subtitle export"
            assert (folder / "download.mp4").stat().st_size > 1000, "No video export"
            assert job.subtitles_only == subs, "The requested mode silently changed"
            result.update(passed=True, actual_subtitles_only=job.subtitles_only, transcript=job.transcript,
                          voice_provider=job.voice_provider, providers_used=sorted(job.providers_used))
        except Exception as error:
            result.update(passed=False, error=safe_error(error), stage=job.stage,
                          transcript=job.transcript)
        result["elapsed_sec"] = round(time.monotonic() - started, 3)
        save(result_path, result)
        print("END", name, result["passed"], result.get("error", ""), flush=True)
        jobs.JOBS.pop(job_id, None)
    reports = [json.loads(p.read_text()) for p in dest.glob("*/result.json")]
    save(dest / "matrix.json", reports)


asyncio.run(run())
