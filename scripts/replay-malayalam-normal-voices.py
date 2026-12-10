"""Free final-guard replay of the ONE paid run. Never calls a provider."""
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import shutil
import sys
import time
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j
from translation_v2_shortening_review import filler_only

OUT = ROOT / "generated-artifacts/normal-first-malayalam"


def main():
    started = time.monotonic()
    evidence = json.loads((OUT / "evidence.json").read_text())
    assert evidence["status"] == "completed" and evidence["paid_runs"] == 1
    scratch = OUT / "scratch"
    rows = deepcopy(evidence["transcript"])
    sources = [p.Utterance(row["start"], row["end"], row["original"],
                          row["speaker"], row["gender"]) for row in rows]
    duration = evidence["source_seconds"]
    job = j.Job("c" * 32, scratch, scratch / "input.mp4", "ml", "en", None,
                duration, 0, transcript=rows, audio_mode="mute")
    # Final-guard replay deliberately performs NO request, including reviews.
    def forbidden(*args, **kwargs):
        raise AssertionError("Free replay attempted a provider call.")
    p.HTTP.request = forbidden
    track = np.zeros(math.ceil(max(duration, evidence["voiced_end_seconds"]) * j.SR), dtype=np.float32)
    vetoes, shortened = [], []
    for i, (source, row) in enumerate(zip(sources, rows)):
        translation = row["steps"]["translation"]
        normal = translation["normal_translation"]
        original_final = row["text"]
        if original_final != normal and not filler_only(normal, original_final, "ml"):
            vetoes.append({
                "line": i + 1, "english_source": row["original"],
                "normal_translation": normal, "rejected_short_translation": original_final,
                "reason": "Removed grammar, time or quality words, not allowed filler.",
                "paid_reviewer_verdict": translation.get("shortening_meaning_review")})
            # First length-check is the retained normal voice, including any
            # provider quality retry already paid for in the original test.
            speech = row["steps"]["speech"]
            normal_check = speech["length_checks"][0]
            normal_path = scratch / normal_check["accepted_path"]
            speech["length_checks"] = [normal_check]
            speech["input"] = normal
            row["text"] = normal
            translation.update(output=normal, short_version_used=False,
                               timing_retry={**translation.get("timing_retry", {}), "kept": False})
            translation["final_filler_guard"] = {"accepted": False, "normal_restored": True}
        if row["text"] != normal:
            shortened.append({"line": i + 1, "english_source": row["original"],
                              "normal_translation": normal, "short_translation": row["text"]})
        translation["independent_fitting_complete"] = True
        voice_check = row["steps"]["speech"]["length_checks"][-1]
        path = scratch / voice_check["accepted_path"]
        if not path.is_file():
            # Successful jobs clean scratch takes; the benchmark retained the
            # actual provider audio separately before that cleanup.
            matches = [request for request in evidence["requests"]
                       if request["kind"] == "gemini_tts"
                       and request.get("input_text") == voice_check["input"]
                       and abs(request["audio_seconds"] -
                               voice_check["attempts"][-1]["seconds"]) < .002]
            assert len(matches) == 1, "Cannot identify the exact retained accepted voice."
            shutil.copy2(OUT / "metered-audio" / matches[0]["audio_file"], path)
        j._place_line(track, source, row["text"], i, sources, job,
                      lambda: j._check_cancelled(job), tts_path=path)
    length = max(duration, job.dub_cursor_samples / j.SR)
    track = track[:math.ceil(length * j.SR)]
    j._write_wav(scratch / "normal-final.wav", np.clip(track, -1, 1))
    # Same moving-frame extension policy; all complete voiced words retained.
    output = OUT / "normal-final.mp4"
    j._ffmpeg("-i", scratch / "input.mp4", "-i", scratch / "normal-final.wav",
              "-map", "0:v:0", "-map", "1:a:0", "-vf",
              f"setpts={max(1, length/duration):.10f}*PTS",
              "-t", f"{length:.8f}", "-c:v", "libx264", "-preset", "veryfast",
              "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
              "-movflags", "+faststart", output, job=job)
    actual = j._probe_duration(output)
    timings = [row["timing"] for row in rows]
    assert all(t["tempo"] <= 1.4 for t in timings)
    assert all(a["end"] + .15 <= b["start"] + 1 / j.SR for a, b in zip(timings, timings[1:]))
    seconds = time.monotonic() - started
    report = {
        "paid_runs": 1, "additional_provider_calls": 0,
        "paid_processing_seconds": evidence["processing_seconds"],
        "free_final_guard_render_seconds": seconds,
        "paid_cost_usd": evidence["cost"]["estimated_provider_usd"],
        "cost_per_source_minute": evidence["cost"]["estimated_provider_usd"] / (duration / 60),
        "source_seconds": duration, "final_output_seconds": actual,
        "allowed_output_seconds": duration + max(3, duration * .08),
        "completed_lines": len(rows), "final_shortened_lines": len(shortened),
        "initial_paid_output_seconds": evidence["output_seconds"],
        "initial_paid_shortened_lines": len(vetoes) + len(shortened),
        "final_shortened_comparisons": shortened, "vetoed_comparisons": vetoes,
        "final_transcript": rows, "final_timing_counters": job.dub_stats,
        "final_guard_sha256": hashlib.sha256(
            (ROOT / "services/translation-worker/translation_v2_shortening_review.py").read_bytes()).hexdigest(),
        "cost_note": evidence["cost"]["note"],
        "meaning_review_requests_in_paid_run": sum(r.get("purpose") == "shortening_meaning_check"
                                                 for r in evidence["requests"]),
        "final_file": str(output.relative_to(ROOT)),
        "limitation": "Paid run reviewed four non-filler deletions incorrectly; final local guard vetoed them using cached original voices. This is a free replay, NOT another live paid run."}
    (OUT / "final-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    text = [
        "ONE ENGLISH -> MALAYALAM PAID TEST — FINAL FILLER-GUARDED REPLAY",
        "NOT PUBLISHED. No second paid run; raw evidence/output retained.",
        f"Cost: ${report['paid_cost_usd']:.6f}; ${report['cost_per_source_minute']:.6f}/source minute",
        f"Paid processing: {report['paid_processing_seconds']:.3f}s; free final render: {seconds:.3f}s",
        f"Source: {duration:.3f}s; final output: {actual:.3f}s; allowance ceiling: {report['allowed_output_seconds']:.3f}s",
        f"Final shortened lines: {len(shortened)}; completed lines: {len(rows)}",
        report["limitation"], report["cost_note"],
        "\nEVERY FINAL SHORTENED LINE",
        json.dumps(shortened, ensure_ascii=False, indent=2) if shortened else "None. All final lines use the normal translation.",
        "\nREJECTED PAID-RUN SHORTENINGS (NOT USED IN FINAL OUTPUT)",
    ]
    for row in vetoes:
        text.extend([f"\nLine {row['line']}", "English: " + row["english_source"],
                     "Normal: " + row["normal_translation"],
                     "Rejected short: " + row["rejected_short_translation"], row["reason"]])
    text.append("\nCOMPLETE FINAL ENGLISH / MALAYALAM TRANSCRIPT")
    for i, row in enumerate(rows):
        text.extend([f"\nLine {i+1}", "English: " + row["original"], "Malayalam: " + row["text"]])
    (OUT / "final-report.txt").write_text("\n".join(text))
    print(json.dumps({k: v for k, v in report.items()
                      if k not in {"final_transcript", "vetoed_comparisons"}}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
