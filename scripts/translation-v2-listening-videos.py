"""Run the real dub/mix pipeline with retained, validated GPT-4.1 text only."""
from dataclasses import asdict
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/translation-v2-listening"
# This affects this offline process only, never the managed web worker.
os.environ["TRANSLATION_V2_ENABLED"] = "true"
os.environ["TRANSLATION_V2_MODEL"] = "gpt-6.1-terra"
os.environ["JOBS_DIR"] = str(OUT / "scratch")
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j
import translation_v2 as v
import translation_v2_jobs as bridge

spec = importlib.util.spec_from_file_location("comparison", ROOT / "scripts/translation-v2-compare.py")
comparison = importlib.util.module_from_spec(spec)
spec.loader.exec_module(comparison)
DATA = ROOT / "generated-artifacts/translation-v2-comparison"
CASES = [("short-1", "en-US"), ("short-1", "ta-IN"),
         ("short-3", "en-US"), ("short-3", "ta-IN"), ("slow-hindi", "hi-IN")]


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2))


def probe(path):
    return float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1", str(path)], text=True).strip())


def main():
    assert j._storage is None and j._history_loop is None
    original_prepare = bridge.prepare
    summaries = []
    for case, target in CASES:
        name = f"{case}-{target}"
        folder = OUT / name
        evidence = OUT / "evidence" / f"{name}.json"
        if evidence.exists():
            prior = json.loads(evidence.read_text())
            if prior["status"] == "completed" and (ROOT / prior["output"]).exists():
                summaries.append(prior)
                continue
            raise RuntimeError("A previous incomplete listening run needs inspection before retrying.")
        snapshot = json.loads((DATA / "before" / case / "stt.json").read_text())
        before = json.loads((DATA / "before" / case / "report.json").read_text())
        accepted = json.loads((DATA / "verified" / case / target / "gpt-6.1-terra.json").read_text())
        assert accepted["model"] == "gpt-6.1-terra" and accepted["needs_review"] == 0
        utterances = comparison.timestamped_utterances(snapshot)
        sources = v.rebuild_lines(utterances)
        cached = {row["source"]["id"]: row for row in accepted["lines"]}
        assert set(cached) == {source.id for source in sources}
        for source in sources:
            assert cached[source.id]["source"]["text"] == source.text
            assert cached[source.id]["result"]["status"] == "translated"
        folder.mkdir(parents=True, exist_ok=True)
        clip = ROOT / before["clip"]
        source_copy = folder / "input.mp4"
        shutil.copy2(clip, source_copy)
        seconds = probe(clip)
        job = j.Job(id=uuid.uuid4().hex, dir=folder, input_path=source_copy,
                    target_lang=target, source_lang="hi" if case.startswith("short") else "en",
                    email=None, duration=seconds, minutes=0, audio_mode="overlay",
                    filename=clip.name, priority="paid")
        job.detected_language = job.source_lang
        job.prepared_utterances = [vars(u) for u in utterances]
        # Reuse already accepted text; no fresh model call, billing or storage.
        def cached_request(model, payload, check):
            check()
            assert model == "gpt-6.1-terra"
            replies = []
            for source in payload.get("target_lines", [payload.get("target_line")]):
                row = cached[source["id"]]
                assert source["text"] == row["source"]["text"]
                replies.append({"line_id": source["id"], "source_first_words": v.first_words(source["text"]),
                                "translation": row["result"]["text"],
                                "delivery_note": row["result"]["delivery_note"]})
            return {"translations": replies} if "target_lines" in payload else replies[0]
        def cached_prepare(job, utts, check):
            return original_prepare(job, utts, check, request=cached_request)
        bridge.prepare = cached_prepare
        started = time.time()
        print(f"START {name}: {len(sources)} accepted GPT-4.1 lines", flush=True)
        status, error = "completed", None
        try:
            j._process(job)
            timing = [row["timing"] for row in job.transcript]
            assert len(timing) == len(sources)
            assert all(t["tempo"] <= 1.3 + 1e-9 and t["shortening_attempts"] == 0 for t in timing)
            assert all(b["start"] >= a["end"] for a, b in zip(timing, timing[1:]))
            assert all(row["text"] == cached[row["line_id"]]["result"]["text"] for row in job.transcript)
            output = folder / "output.mp4"
            output_seconds = probe(output)
            assert output_seconds + .1 >= max(t["end"] for t in timing)
        except Exception as exc:
            status, error = "failed", type(exc).__name__
            output = folder / "output.mp4"
            output_seconds = None
            print(f"FAILED {name}: {error}", flush=True)
        finally:
            bridge.prepare = original_prepare
        report = {"clip": case, "target": target, "status": status, "error_type": error,
                  "output": str(output.relative_to(ROOT)) if output.exists() else None,
                  "source_duration_seconds": seconds, "output_duration_seconds": output_seconds,
                  "elapsed_seconds": round(time.time()-started, 2),
                  "source_lines": len(sources), "completed_lines": job.completed_lines,
                  "providers_used": sorted(job.providers_used), "voice_provider": job.voice_provider,
                  "timing_stats": job.dub_stats,
                  "max_tempo": max((row.get("timing", {}).get("tempo", 1) for row in job.transcript), default=1),
                  "voice_overlaps": sum(b.get("timing", {}).get("start", 0) < a.get("timing", {}).get("end", 0)
                                        for a, b in zip(job.transcript, job.transcript[1:])),
                  "transcript": job.transcript,
                  "translation_provenance": "Previously validated verified/gpt-6.1-terra text, frozen ASR; "
                                            "reused without any new OpenAI calls because quota is exhausted.",
                  "scope": "Real extraction, voice synthesis, placement and mix. Offline only; "
                           "no customer billing, history, object storage, live flags or provider changes.",
                  "listening_quality": "Awaiting creator listening approval",
                  "source_sha256": hashlib.sha256(clip.read_bytes()).hexdigest(),
                  "output_sha256": hashlib.sha256(output.read_bytes()).hexdigest() if output.exists() else None}
        save(evidence, report)
        summaries.append({k: value for k, value in report.items() if k != "transcript"})
        save(OUT / "summary.json", summaries)
        print(f"END {name}: {status}, tempo={report['max_tempo']}, "
              f"completed={report['completed_lines']}/{len(sources)}", flush=True)
    assert j._storage is None and j._history_loop is None


if __name__ == "__main__":
    main()
