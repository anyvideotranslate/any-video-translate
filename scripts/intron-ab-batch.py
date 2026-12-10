"""One explicitly approved private batch; no live routes, billing or provider changes."""
from collections import Counter
from dataclasses import asdict
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import spitch_api
import video_jobs as j
import translation_v2_jobs as bridge
from translation_v2_voice import expected_seconds, shorter_line
from intron_comparison_provider import IntronComparison
from comparison_media import fit, render, review

OUT = ROOT / "generated-artifacts/intron-ab"
CLIPS = [
    ("Mel Robbins", "0_Mel_Robbins_Message_Will_Change_Your_LIFE_Motivational_Video_1791659907996.mp4"),
    ("Denzel Washington", "1_Denzel_Washington_On_Achieving_Your_Dreams_Motivational_Vide_1791659907997.mp4"),
    ("24 Hours", "2_Best_Short_Motivational_Speech_Video_-_24_HOURS_-_1-Minute_M_1791659907997.mp4")]
LANGUAGES = {"yo": "Yorùbá", "ha": "Hausa", "ig": "Igbo"}


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2))


def marked(text, lang):
    # Exactly one common diacritics step; do not independently mark either voice.
    return p._spitch_text("diacritics", {"text": text, "language": "yo"}) if lang == "yo" else text


def voice(client, provider, text, lang, gender, directory, phase, audit, checkpoint):
    checks = audit.setdefault("attempts", [])
    threshold = 1.6 * expected_seconds(text)
    audit.update(expected_seconds=expected_seconds(text),
                 input_sha256=hashlib.sha256(text.encode()).hexdigest())
    length, path = None, None
    for check in reversed(checks):
        cached = directory / check["path"] if check.get("path") else None
        if check.get("status") == "decoded" and cached and cached.exists():
            length, path = j._probe_duration(cached), cached
            if length and (length <= threshold or len(checks) == 2):
                audit["length_flagged"] = length > threshold
                return path, audit
            break
    for attempt in range(len(checks), 2):
        path = directory / f"{provider}-{phase}-{attempt + 1}.wav"
        check = {"attempt": attempt + 1, "seconds": None, "path": path.name, "status": "submitted"}
        checks.append(check)
        checkpoint()
        if provider == "intron":
            client.tts(text, lang, gender, path)
        else:
            voice_id = p._spitch_voice_for(str(directory), lang, gender, "0")
            path.write_bytes(spitch_api.synthesize(
                text, lang, voice_id, sleep=time.sleep, check=lambda: None))
        length = j._probe_duration(path)
        if length is None or length <= 0:
            raise RuntimeError("Comparison voice could not be decoded.")
        check.update(seconds=length, status="decoded")
        checkpoint()
        if length <= threshold:
            break
    if length is None or path is None:
        raise RuntimeError("Voice attempt budget exhausted; no automatic regeneration made.")
    audit["length_flagged"] = length > threshold
    return path, audit


def case(client, name, source, source_duration, utterances, lang, mapping, directory):
    directory.mkdir(exist_ok=True)
    state = directory / "evidence.json"
    if state.exists():
        record = json.loads(state.read_text())
        if record["clip"] != name or record["code"] != lang or record["source_seconds"] != source_duration:
            raise RuntimeError("Saved comparison does not match the approved source.")
        if record.get("status") == "generated_with_automated_review":
            return record
        rebuilt = [p.Utterance(r["start"], r["end"], r["original"],
                              r.get("speaker", "0"), r.get("gender", "female"))
                   for r in record["source_lines"]]
        raw_text = "\n".join(r["steps"]["translation"]["output"] for r in record["source_lines"])
        text = record["common_text"]
        print("REUSE saved translation and common tone-marked text", flush=True)
    else:
        job = j.Job(secrets.token_hex(16), directory, source, lang, "en", None, source_duration, 0)
        rebuilt, lines, _ = bridge.prepare(job, utterances, lambda: None)
        raw_text = "\n".join(lines)
        text = marked(raw_text, lang)
        record = {"clip": name, "language": LANGUAGES[lang], "code": lang,
                  "source_seconds": source_duration, "source_lines": job.transcript,
                  "common_text": text, "shared_timing_rewrite": False, "voices": {}, "outputs": {}}
    save(state, record)
    start = max(0, rebuilt[0].start)
    genders = Counter(u.gender for u in rebuilt if u.gender in ("male", "female"))
    gender = genders.most_common(1)[0][0] if genders else "female"
    record["gender"] = gender
    save(state, record)
    paths = {}
    # Intron goes first so a denied Intron endpoint does not waste Spitch voices.
    for provider in ("intron", "spitch"):
        audit = record["voices"].setdefault(provider, {})
        phase = "shared-retry" if record["shared_timing_rewrite"] else "initial"
        if record["shared_timing_rewrite"]:
            audit = audit.setdefault("shared_retry", {})
        paths[provider], _ = voice(
            client, provider, text, lang, gender, directory, phase, audit, lambda: save(state, record))
        save(state, record)
    if any(fit(path, source_duration, start)[1]["flagged"] for path in paths.values()):
        if record["shared_timing_rewrite"]:
            raise RuntimeError("The one shared timing rewrite still exceeds the limit; no further rewrite made.")
        # One shared retry, never independently rewritten provider scripts.
        english = " ".join(u.text for u in rebuilt)
        aggregate = p.Utterance(start, rebuilt[-1].end, english, "0", gender)
        retry_job = j.Job(secrets.token_hex(16), directory, source, lang, "en", None, source_duration, 0)
        retry_job.transcript = [{"line_id": "shared-clip", "original": english,
            "steps": {"translation": {"version": "v2"}}}]
        candidate = shorter_line(retry_job, 0, aggregate, raw_text,
                                 (source_duration + 2 - start) * 1.4, lambda: None)
        # Keep the ordinary minimum-length guard as well as the helper's script validation.
        if len("".join(candidate.split())) < .5 * len("".join(english.split())):
            raise RuntimeError("Shared timing retry failed the existing minimum-length guard.")
        text = marked(candidate, lang)
        record.update(common_text=text, shared_timing_rewrite=True,
                      shared_retry=retry_job.transcript[0]["steps"]["translation"]["timing_retry"])
        save(state, record)
        for provider in ("intron", "spitch"):
            audit = record["voices"][provider].setdefault("shared_retry", {})
            path, audit = voice(client, provider, text, lang, gender, directory, "shared-retry",
                                audit, lambda: save(state, record))
            paths[provider] = path
            record["voices"][provider]["shared_retry"] = audit
            save(state, record)
    transcripts = {}
    for label, provider in mapping.items():
        output = OUT / "videos" / f"{name} - {LANGUAGES[lang]} - {label}.mp4"
        wav = output.with_suffix(".wav")
        if label in record["outputs"] and output.exists() and wav.exists():
            timing = record["outputs"][label]["timing"]
            length = record["outputs"][label]["seconds"]
        else:
            wav, timing, length = render(source, paths[provider], source_duration, start, output)
        record["outputs"][label] = {"file": output.name, "seconds": length, "timing": timing}
        save(state, record)
        listen_state = directory / f"listen-back-{label}.json"
        if listen_state.exists():
            transcripts[label] = json.loads(listen_state.read_text())["transcript"]
        else:
            transcripts[label] = client.stt(wav, lang, j._probe_duration(wav))
            save(listen_state, {"transcript": transcripts[label]})
    record["listen_back"] = review(" ".join(u.text for u in rebuilt), text, LANGUAGES[lang], transcripts)
    record["intron_usage"] = client.usage()
    record["status"] = "generated_with_automated_review"
    record["release_to_testers"] = "blocked_pending_owner_review"
    save(state, record)
    return record


def main():
    continuation = "--approved-continuation" in sys.argv
    if ("--approved-batch" not in sys.argv and not continuation) or os.getenv("NODE_ENV") == "production":
        raise RuntimeError("Explicit approval and a development operator are required.")
    sources = [(name, ROOT / "attached_assets" / filename) for name, filename in CLIPS]
    lengths = [j._probe_duration(path) for _, path in sources]
    assert all(length is not None and 0 < length < 120 for length in lengths)
    # Atomic one-use guard is written before the first provider request.
    OUT.mkdir(parents=True, exist_ok=True)
    hashes = [hashlib.sha256(path.read_bytes()).hexdigest() for _, path in sources]
    if continuation:
        original = json.loads((OUT / "one-approved-batch.json").read_text())
        if original["source_sha256"] != hashes:
            raise RuntimeError("Continuation sources differ from the approved batch.")
        mappings = json.loads((OUT / "ADMIN-ONLY-provider-key.json").read_text())
        marker = "one-approved-continuation.json"
    else:
        marker = "one-approved-batch.json"
    with open(OUT / marker, "x") as f:
        json.dump({"created": time.time(), "source_seconds": lengths,
                   "third_clip_full_length_explicitly_approved": True,
                    "source_sha256": hashes}, f)
    (OUT / "videos").mkdir(exist_ok=True)
    os.environ.update(TRANSLATION_V2_ENABLED="true", TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped", TRANSLATION_V2_GROUP_SIZE="3-4",
                      TRANSLATION_V2_MAX_TEMPO="1.4")
    p.AFRICAN_ACCESS.set(True)
    p.AFRICAN_PRICE.set(4)
    client = IntronComparison(ROOT / "generated-artifacts/intron-usage/usage.sqlite")
    if not continuation:
        mappings = {}
        for name, _ in sources:
            order = ["spitch", "intron"]
            secrets.SystemRandom().shuffle(order)
            mappings[name] = dict(zip(("A", "B"), order))
        save(OUT / "ADMIN-ONLY-provider-key.json", mappings)
    summary = {"status": "running", "intron_enabled_for_live": False, "cases": [],
                "paid_batch_limit": 1, "approved_continuation_limit": 1 if continuation else 0,
                "release_to_testers": "blocked_pending_owner_review"}
    try:
        for (name, source), duration in zip(sources, lengths):
            scratch = OUT / name.replace(" ", "-")
            scratch.mkdir(exist_ok=True)
            wav = scratch / "source.wav"
            source_state = scratch / "source.json"
            if source_state.exists():
                utterances = [p.Utterance(**row) for row in json.loads(source_state.read_text())]
                print(f"REUSE saved English transcript: {name}", flush=True)
            else:
                p._ffmpeg("-i", source, "-vn", "-ac", "1", "-ar", "16000", wav)
                utterances = p.transcribe_utterances(wav, "en")
            if not utterances:
                raise RuntimeError("No English source dialogue was recognized.")
            save(source_state, [asdict(u) for u in utterances])
            for lang in LANGUAGES:
                print(f"START {name} / {LANGUAGES[lang]}", flush=True)
                if continuation and name == "Mel Robbins" and lang == "yo":
                    evidence = scratch / lang / "evidence.json"
                    prior = json.loads(evidence.read_text())
                    if not prior["voices"].get("intron"):
                        prior["voices"]["intron"] = {"attempts": [{
                            "attempt": 1, "seconds": 7.0, "path": None,
                            "status": "generated_download_failed",
                            "duration_provenance": "provider-reported, original approved attempt"}]}
                        save(evidence, prior)
                result = case(client, name, source, duration, utterances, lang,
                              mappings[name], scratch / lang)
                summary["cases"].append(result)
                summary["intron_usage"] = client.usage()
                save(OUT / "summary.json", summary)
                print(f"CASE COMPLETE {name} / {LANGUAGES[lang]}", flush=True)
        summary["status"] = "completed"
    except Exception as error:
        summary.update(status="failed", error=f"{type(error).__name__}: {error}")
        print("BATCH STOPPED:", summary["error"], flush=True)
    finally:
        summary["intron_usage"] = client.usage()
        save(OUT / "summary.json", summary)
        client.client.close()
    print("BATCH FINAL", summary["status"], flush=True)
    return 0 if summary["status"] == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
