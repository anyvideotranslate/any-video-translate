"""Seven fresh development media runs, real ASR/translation/TTS, no customer state."""
from collections import Counter
from dataclasses import asdict
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/translation-reviews/gpt41-grouped-development-2026-10-10"
BASE = ROOT / "generated-artifacts/translation-v2-comparison/before"
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j
import translation_v2 as v

CASES = [("short-1", "en-US"), ("short-1", "ta-IN"),
         ("short-3", "en-US"), ("short-3", "ta-IN"),
         ("interview", "hi"), ("interview", "ml"), ("slow-hindi", "hi-IN")]


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False))


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
        text=True))


def placed_voice_overlaps(transcript):
    # Untimed future lines in a failed job are not scheduled at time zero.
    timed = [row["timing"] for row in transcript if
             isinstance(row.get("timing"), dict) and {"start", "end"} <= row["timing"].keys()]
    return sum(b["start"] < a["end"] for a, b in zip(timed, timed[1:]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--retry-failed", action="store_true",
                        help="Archive inspected failed evidence; rerun only failed cases with fresh media.")
    args = parser.parse_args()
    assert v.enabled(), "Enable v2 in DEVELOPMENT only before running."
    assert v.configured_model() == "gpt-6.1-terra"
    assert v.configured_mode() == "grouped" and v.configured_group_size() == (3, 4)
    # Do not start a second server, recover jobs, enter customer billing, or use live storage.
    assert j._storage is None and j._history_loop is None
    assert not j.JOBS
    hashes = {name: hashlib.sha256((ROOT / "services/translation-worker" / name).read_bytes()).hexdigest()
              for name in ("pipeline.py", "video_jobs.py", "translation_v2.py",
                           "translation_v2_client.py", "translation_v2_grouped.py", "translation_v2_jobs.py")}
    summaries = []
    actual_transcribe = j.transcribe_utterances
    for case, target in CASES:
        name = f"{case}-{target}"
        evidence = OUT / "evidence" / f"{name}.json"
        attempt = 1
        if evidence.exists():
            previous = json.loads(evidence.read_text())
            if previous["status"] == "completed" and (ROOT / previous["output"]).exists():
                summaries.append({k: val for k, val in previous.items() if k not in ("transcript", "asr_utterances")})
                continue
            if not args.retry_failed:
                raise RuntimeError("Inspect the previous failed evidence before authorizing a retry.")
            attempt = previous.get("attempt", 1) + 1
            save(OUT / "attempts" / f"{name}-{uuid.uuid4().hex}.json", previous)
        before = json.loads((BASE / case / "report.json").read_text())
        clip = ROOT / before["clip"]
        assert clip.is_file() and "MJ_Wacko" not in clip.name and "clip-2" not in str(clip)
        folder = OUT / "scratch" / name / f"attempt-{uuid.uuid4().hex}"
        folder.mkdir(parents=True, exist_ok=True)
        source_copy = folder / "input.mp4"
        shutil.copy2(clip, source_copy)
        seconds = float(probe(clip)["format"]["duration"])
        job = j.Job(id=uuid.uuid4().hex, dir=folder, input_path=source_copy,
                    target_lang=target, source_lang="auto", email=None, duration=seconds,
                    minutes=0, audio_mode="overlay", filename=clip.name, priority="paid")
        asr = []
        def observe_asr(*args, **kwargs):
            # Call the unchanged real detector/STT once; capture its output, never replace it.
            utterances = actual_transcribe(*args, **kwargs)
            asr.extend(asdict(u) for u in utterances)
            return utterances
        j.transcribe_utterances = observe_asr
        print(f"START fresh voiced pipeline {name}", flush=True)
        started = time.time()
        status, error_type, error_message, output_metadata = "completed", None, None, None
        destination = OUT / "videos" / f"{name}.mp4"
        try:
            assert not job.prepared_utterances
            j._process(job)
            assert asr, "Fresh recognition was not observed"
            source_lines = v.rebuild_lines([p.Utterance(**u) for u in asr])
            assert len(source_lines) == len(job.transcript) == job.completed_lines
            assert [s.id for s in source_lines] == [row["line_id"] for row in job.transcript]
            assert all(row["steps"]["translation"]["version"] == "v2" and
                       row["steps"]["translation"]["mode"] == "grouped" and
                       row["steps"]["translation"]["group_size"] == [3, 4] and
                       row["steps"]["translation"]["status"] == "translated" and
                       row["steps"]["translation"]["provider"] == "openai/gpt-6.1-terra"
                       for row in job.transcript)
            timing = [row["timing"] for row in job.transcript]
            assert all(t["tempo"] <= 1.3 + 1e-9 and t["shortening_attempts"] == 0 for t in timing)
            assert all(b["start"] >= a["end"] + .149 for a, b in zip(timing, timing[1:]))
            output = folder / "output.mp4"
            output_metadata = probe(output)
            assert {"video", "audio"} <= {s["codec_type"] for s in output_metadata["streams"]}
            assert float(output_metadata["format"]["duration"]) + .1 >= max(t["end"] for t in timing)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(output, destination)
        except Exception as exc:
            status, error_type, error_message = "failed", type(exc).__name__, str(exc)
            print(f"FAILED {name}: {error_type}", flush=True)
        finally:
            j.transcribe_utterances = actual_transcribe
        report = {
            "case": case, "target": target, "status": status,
            "attempt": attempt,
            "error_type": error_type, "error": error_message,
            "source_duration_seconds": seconds,
            "output_duration_seconds": float(output_metadata["format"]["duration"]) if output_metadata else None,
            "elapsed_seconds": round(time.time() - started, 2), "detected_language": job.detected_language,
            "fresh_asr": bool(asr), "asr_utterances": asr, "source_sha256": hashlib.sha256(clip.read_bytes()).hexdigest(),
            "transcript": job.transcript, "source_lines": len(job.transcript), "completed_lines": job.completed_lines,
            "needs_review": sum(row.get("steps", {}).get("translation", {}).get("status") == "needs_review"
                                for row in job.transcript),
            "needs_review_reasons": dict(Counter(row["steps"]["translation"].get("reason")
                                        for row in job.transcript if
                                        row.get("steps", {}).get("translation", {}).get("status") == "needs_review")),
            "speaker_genders": dict(Counter(f"{row.get('speaker')}:{row.get('gender')}" for row in job.transcript)),
            "max_tempo": max((row.get("timing", {}).get("tempo", 1) for row in job.transcript), default=1),
            "voice_overlaps": placed_voice_overlaps(job.transcript),
            "full_timing_validated": status == "completed",
            "providers_used": sorted(job.providers_used), "voice_provider": job.voice_provider,
            "timing_stats": job.dub_stats, "output": str(destination.relative_to(ROOT)) if destination.exists() else None,
            "output_sha256": hashlib.sha256(destination.read_bytes()).hexdigest() if destination.exists() else None,
            "translation_model": v.configured_model(), "translation_mode": v.configured_mode(),
            "group_size": list(v.configured_group_size()), "source_hashes": hashes,
            "scope": "Fresh real extraction, auto language detection, ASR, grouped translation, voices and mix. "
                     "Same development job pipeline; no customer billing/history or App Storage state. "
                     "Not an authenticated website/browser test; that is gated on publication approval.",
            "listening_and_meaning_quality": "Awaiting creator review; structural checks do not prove meaning",
        }
        save(evidence, report)
        summaries.append({k: val for k, val in report.items() if k not in ("transcript", "asr_utterances")})
        save(OUT / "summary.json", summaries)
        print(f"END {name}: {status}, voices {job.completed_lines}/{len(job.transcript)}", flush=True)
    save(OUT / "summary.json", summaries)
    assert j._storage is None and j._history_loop is None and not j.JOBS


if __name__ == "__main__":
    main()
