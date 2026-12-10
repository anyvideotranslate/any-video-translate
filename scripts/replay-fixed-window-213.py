"""Free 64-line replay on retained Tamil voices; never import the paid harness."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
import os
from pathlib import Path
import shutil
import socket
import sys
import threading
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import numpy as np
import pipeline as p
import video_jobs as j
from translation_v2 import SourceLine, first_words, response_reason
from translation_v2_fitting import fit_line

OUT = ROOT / "generated-artifacts/fixed-window-free-213"
OLD = ROOT / "generated-artifacts/parallel-speed-213"


def denied(*args, **kwargs):
    raise AssertionError("Network forbidden in saved-audio replay")


def main():
    socket.socket.connect = denied
    socket.create_connection = denied
    OUT.mkdir(parents=True, exist_ok=True)
    evidence = json.loads((OLD / "evidence.json").read_text())
    requests = [r for r in evidence["requests"] if r["kind"] == "gemini_tts"]
    rows = deepcopy(evidence["transcript"])
    candidates = {}
    for i, row in enumerate(rows):
        source = SourceLine(row["line_id"], row["start"], row["end"], row["original"],
                            row["speaker"], row["gender"], "saved", "punctuation")
        checks = row["steps"]["speech"]["length_checks"]
        initial = checks[0]["input"]
        valid = []
        for audit in checks[1:]:
            response = {"line_id": source.id, "source_first_words": first_words(source.text),
                        "translation": audit["input"], "delivery_note": ""}
            if (audit["input"] != initial and not response_reason(source, response)):
                p._validate_translation_text(audit["input"], "ta")
                valid.append(audit)
        candidates[i] = sorted(valid, key=lambda c: c["attempts"][-1]["seconds"])
        row["text"] = initial
        row["steps"]["translation"] = {
            "version": "v2", "normal_translation": initial, "output": initial,
            "short_translation": candidates[i][0]["input"] if candidates[i] else "",
            "short_version_used": False, "line_id": source.id,
        }
        row["steps"]["speech"] = {"length_checks": []}
    sources = [p.Utterance(r["start"], r["end"], r["original"], r["speaker"], r["gender"])
               for r in rows]
    job = j.Job("f" * 32, OUT, OLD / "source.mp4", "ta", "en", None,
                evidence["source_seconds"], 0)
    job.transcript = rows
    lock = threading.Lock()
    voice_calls, rewrite_calls = [], []

    def voice(text, lang, speaker, gender, path, **kwargs):
        index = int(path.name.split("_")[1])
        candidates_for_text = [r for r in requests if r["input_text"] == text]
        if not candidates_for_text:
            raise p.TranslationError("No cached voice exists; no provider fallback is permitted.")
        # Use the audited accepted duration for the initial generation.
        preferred = evidence["transcript"][index]["steps"]["speech"]["length_checks"][0]
        if text == preferred["input"]:
            duration = preferred["attempts"][-1]["seconds"]
            match = next(r for r in candidates_for_text if abs(r["audio_seconds"] - duration) < .0001)
        else:
            match = min(candidates_for_text, key=lambda r: r["audio_seconds"])
        output = path.with_suffix(".mp3")
        shutil.copy2(OLD / "metered-audio" / match["audio_file"], output)
        row = kwargs["step_details"]
        row["steps"]["speech"]["length_checks"].append({
            "input": text, "accepted_path": output.name,
            "attempts": [{"seconds": match["audio_seconds"]}]})
        with lock:
            voice_calls.append({"line": index + 1, "path": output.name})
        return output

    def rewrite(job, index, source, text, seconds, check, **kwargs):
        with lock:
            rewrite_calls.append(index + 1)
        audit = job.transcript[index]["steps"]["translation"].setdefault(
            "timing_retry", {"attempts": 0})
        audit["attempts"] += 1
        # A cache miss is an optional rejected candidate, not a network request.
        alternatives = [c for c in candidates[index] if c["input"] != text]
        if not alternatives:
            raise p.TranslationError("No distinct validated saved candidate is available.")
        return alternatives[0]["input"]

    def generate(index):
        row = rows[index]
        source = sources[index]
        path = voice(row["text"], "ta", source.speaker, source.gender,
                     OUT / f"tts_{index:04d}", step_details=row)
        return fit_line(job, index, source, sources, row["text"], path, "", lambda: None)

    with (patch("translation_v2_voice.checked_voice", side_effect=voice),
          patch("translation_v2_voice.shorter_line", side_effect=rewrite),
          ThreadPoolExecutor(max_workers=10) as pool):
        futures = [pool.submit(generate, i) for i in range(64)]
        track = np.zeros(round(job.duration * j.SR), dtype=np.float32)
        for i, future in enumerate(futures):
            path, text = future.result()
            j._place_line(track, sources[i], text, i, sources, job, tts_path=path)
    timings = [r["timing"] for r in rows]
    assert job.completed_lines == 64
    assert all(t["tempo"] <= 1.4 for t in timings)
    assert all(a["end"] + .15 <= b["start"] + 1 / j.SR
               for a, b in zip(timings, timings[1:]))
    report = {
        "scope": "Free cached replay, not a prediction of newly generated wording.",
        "provider_calls": 0, "total_lines": 64, "completed_lines": job.completed_lines,
        "max_tempo": max(t["tempo"] for t in timings), "voice_overlaps": 0,
        "source_seconds": job.duration, "voiced_end_seconds": job.dub_cursor_samples / j.SR,
        "source_plus_two_bound_met": job.dub_cursor_samples / j.SR <= job.duration + 2,
        "short_version_lines": sum(r["steps"]["translation"].get("short_version_used", False) for r in rows),
        "further_rewrite_lines": sorted(set(rewrite_calls)),
        "cached_voice_copies": len(voice_calls), "transcript": rows,
    }
    if not report["source_plus_two_bound_met"]:
        # Old wording is not promised to fit. The free invariant check is that
        # the production guard rejects it rather than rendering forbidden media.
        with (patch.object(j, "_has_audio", return_value=True),
              patch.object(j, "_ffmpeg"),
              patch.object(j, "_write_wav"),
              patch.object(j, "transcribe_utterances", return_value=sources),
              patch("translation_v2_streaming.enabled", return_value=False),
              patch("translation_v2_jobs.prepare", return_value=(
                  sources, [r["text"] for r in rows], [""] * 64)),
              patch.object(j, "_dub_lines"),
              patch.dict(os.environ, {"TRANSLATION_V2_ENABLED": "true"})):
            try:
                j._process_inner(job)
            except p.TranslationError as error:
                assert "plus 2 seconds" in str(error)
                report["output_guard_rejected_cached_overflow"] = True
            else:
                raise AssertionError("Forbidden cached overflow was not rejected")
    (OUT / "evidence.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps({k: v for k, v in report.items() if k != "transcript"}, indent=2))


if __name__ == "__main__":
    main()
