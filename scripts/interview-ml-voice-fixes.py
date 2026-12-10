"""Only interview -> Malayalam, real voiced development run; no customer state."""
from collections import Counter
from dataclasses import asdict
import argparse
import copy
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j
import translation_v2 as v
import translation_v2_jobs as bridge
import translation_v2_voice as voice_tools
from translation_v2_voice import max_tempo

OUT = ROOT / "generated-artifacts/translation-reviews/interview-ml-voice-fixes"


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False))


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)], text=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--continue-existing", action="store_true",
                        help="Reuse this case's ASR, translations and already generated audio after a local fix.")
    args = parser.parse_args()
    assert v.enabled() and v.configured_model() == "gpt-6.1-terra"
    assert v.configured_group_size() == (3, 4) and v.configured_mode() == "grouped"
    assert max_tempo() == 1.4
    assert j._storage is None and j._history_loop is None and not j.JOBS
    prior = None
    if (OUT / "evidence.json").exists():
        if not args.continue_existing:
            raise RuntimeError("This single rerun already has evidence; do not regenerate it.")
        prior = json.loads((OUT / "evidence.json").read_text())
        assert prior["status"] == "failed" and not prior["output"]
        save(OUT / "attempts" / ("tail-limit-stopped.json" if prior["completed_lines"] == len(prior["transcript"])
                                else "initial-stopped.json"), prior)
    before = json.loads((ROOT / "generated-artifacts/translation-v2-comparison/before/interview/report.json").read_text())
    clip = ROOT / before["clip"]
    folder = OUT / "scratch"
    folder.mkdir(parents=True, exist_ok=True)
    source = folder / "input.mp4"
    shutil.copy2(clip, source)
    seconds = float(probe(source)["format"]["duration"])
    job = j.Job(id=uuid.uuid4().hex, dir=folder, input_path=source, target_lang="ml",
                source_lang="auto", email=None, duration=seconds, minutes=0,
                audio_mode="overlay", filename=clip.name, priority="paid")
    asr, requests = (copy.deepcopy(prior["asr_utterances"]), list(prior["actual_gemini_requests"])) if prior else ([], [])
    transcribe, synthesize, request = j.transcribe_utterances, p.synthesize_speech, p._request
    prepare = bridge.prepare
    checked = voice_tools.checked_voice
    reused_voices = []

    if prior:
        job.prepared_utterances = copy.deepcopy(prior["asr_utterances"])
        job.detected_language = "en"

        def reuse_prepare(job, utterances, check, request=None):
            check()
            sources = v.rebuild_lines(utterances)
            assert [s.id for s in sources] == [r["line_id"] for r in prior["transcript"]]
            job.transcript = copy.deepcopy(prior["transcript"])
            notes = []
            for row in job.transcript:
                row.pop("timing", None)
                speech, translation = row["steps"]["speech"], row["steps"]["translation"]
                note = translation.get("delivery_note", speech.get("delivery_note", ""))
                if "delivery_note" not in translation and "delivery_note" not in speech:
                    speech["delivery_note_unavailable_from_stopped_attempt"] = True
                translation["delivery_note"] = note
                speech.update(delivery_note=note, text_only=True)
                if not prior["completed_lines"] == len(prior["transcript"]):
                    speech.pop("length_checks", None)
                notes.append(note)
            return ([p.Utterance(s.start, s.end, s.text, s.speaker, s.gender, True, s.stt_provider)
                     for s in sources], [r["text"] for r in job.transcript], notes)
        bridge.prepare = reuse_prepare

        if prior["completed_lines"] == len(prior["transcript"]):
            def cached_checked(text, target, speaker, gender, out_base, check_cancelled=None,
                               *, delivery_note="", step_details=None):
                if check_cancelled:
                    check_cancelled()
                index = int(out_base.name.split("_")[1])
                previous = prior["transcript"][index]
                assert text == previous["text"], "A cached-only assembly cannot generate new dialogue"
                checks = previous["steps"]["speech"]["length_checks"]
                path = folder / checks[-1]["accepted_path"]
                shutil.copy2(OUT / "raw-voices" / path.name, path)
                reused_voices.append(index + 1)
                return path
            voice_tools.checked_voice = cached_checked

    def observe_asr(*args, **kwargs):
        utterances = transcribe(*args, **kwargs)
        asr.extend(asdict(u) for u in utterances)
        return utterances

    def observe_request(method, url, *args, **kwargs):
        body = kwargs.get("json", {})
        if "text:synthesize" in str(url) and body.get("voice", {}).get("modelName") == "gemini-2.5-flash-tts":
            assert set(body["input"]) == {"text"}, "Gemini received extra instruction text"
            requests.append({"input": body["input"], "voice": body["voice"]})
        return request(method, url, *args, **kwargs)

    def retain_voice(*args, **kwargs):
        base = args[4]
        if prior and base.name.startswith("tts_"):
            index = int(base.name.split("_")[1])
            previous = prior["transcript"][index]
            retry = previous["steps"]["translation"].get("timing_retry")
            cached_base = f"tts_{index:04d}_short_1" if retry else f"tts_{index:04d}"
            cached = list((OUT / "raw-voices").glob(cached_base + ".*"))
            if (cached and base.name == f"tts_{index:04d}" and
                    previous["steps"]["speech"].get("voice") and args[0] == previous["text"]):
                path = folder / cached[0].name
                shutil.copy2(cached[0], path)
                reused_voices.append(index + 1)
                return path
        path = synthesize(*args, **kwargs)
        destination = OUT / "raw-voices" / path.name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, destination)
        return path

    j.transcribe_utterances, p.synthesize_speech, p._request = observe_asr, retain_voice, observe_request
    start = time.monotonic()
    output, error, metadata = OUT / "interview-ml.mp4", None, None
    print("START only interview -> ml; " + ("continuing with retained ASR/text/audio" if prior else
          "fresh ASR, grouped GPT-4.1 and plain-text Gemini"), flush=True)
    try:
        j._process(job)
        assert asr and job.completed_lines == len(job.transcript)
        timings = [row["timing"] for row in job.transcript]
        assert all(t["tempo"] <= 1.4 + 1e-9 and t["shortening_attempts"] <= 1 for t in timings)
        assert all(b["start"] >= a["end"] + .149 for a, b in zip(timings, timings[1:]))
        metadata = probe(folder / "output.mp4")
        assert float(metadata["format"]["duration"]) <= seconds + 2
        assert requests and all(set(r["input"]) == {"text"} for r in requests)
        shutil.copy2(folder / "output.mp4", output)
    except Exception as exc:
        error = {"type": type(exc).__name__, "message": str(exc)}
        print("RUN FAILED:", error, flush=True)
    finally:
        j.transcribe_utterances, p.synthesize_speech, p._request = transcribe, synthesize, request
        bridge.prepare = prepare
        voice_tools.checked_voice = checked
    checks = [(i + 1, c) for i, row in enumerate(job.transcript)
              for c in row.get("steps", {}).get("speech", {}).get("length_checks", [])]
    evidence = {
        "status": "failed" if error else "completed", "error": error,
        "source_duration_seconds": seconds,
        "output_duration_seconds": float(metadata["format"]["duration"]) if metadata else None,
        "source_sha256": hashlib.sha256(clip.read_bytes()).hexdigest(),
        "asr_utterances": asr, "transcript": job.transcript,
        "continued_from_initial_stopped_pass": bool(prior),
        "reused_voice_lines": sorted(set(reused_voices)),
        "completed_lines": job.completed_lines, "timing_stats": job.dub_stats,
        "max_speed": max((r.get("timing", {}).get("tempo", 1) for r in job.transcript), default=1),
        "length_regenerated_lines": sorted({i for i, c in checks if c["regenerated"]}),
        "length_flagged_lines": sorted({i for i, c in checks if c["flagged"]}),
        "shortened_lines": [i + 1 for i, r in enumerate(job.transcript)
                            if r.get("timing", {}).get("shortening_attempts")],
        "timing_flagged_lines": [i + 1 for i, r in enumerate(job.transcript)
                                 if r.get("timing", {}).get("flagged")],
        "actual_gemini_requests": requests,
        "speaker_genders": dict(Counter((str(r["speaker"]) + ":" + r["gender"]) for r in job.transcript)),
        "elapsed_seconds": round(time.monotonic() - start, 2),
        "output": str(output.relative_to(ROOT)) if output.exists() else None,
        "scope": "Only interview -> ml; fresh real ASR/translation/voices. No billing, live storage, server startup or publication.",
        "source_hashes": {name: hashlib.sha256((ROOT / "services/translation-worker" / name).read_bytes()).hexdigest()
                          for name in ("pipeline.py", "video_jobs.py", "translation_v2.py",
                                       "translation_v2_jobs.py", "translation_v2_voice.py")},
    }
    save(OUT / "evidence.json", evidence)
    print(json.dumps({k: value for k, value in evidence.items()
                      if k not in ("asr_utterances", "transcript", "actual_gemini_requests", "source_hashes")},
                     ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
