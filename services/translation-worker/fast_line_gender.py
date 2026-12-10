"""Adaptive sampling and exact batching; approved gender decisions unchanged."""
import subprocess
import time
import wave
import logging

import numpy as np

import voice_gender as v
from line_gender_review import CONFIDENT, _pitch_decision, legacy_result, resolve_groups

ENGINE = "final_turn_batched_ecapa_v2"
POOL_SECONDS = 20.
INITIAL_LINES = 3
MIX_SCREEN = .15
EVIDENCE_SECONDS = 6.
MIN_AUDIO_SECONDS = 3.


def owned_spans(row):
    """Only this line's timestamped words, with a small turn-edge guard."""
    spans = sorted((max(row["start"], float(a)), min(row["end"], float(b)))
                   for a, b in row.get("audio_spans", [(row["start"], row["end"])]) if float(b) > float(a))
    merged = []
    for a, b in spans:
        if b <= a:
            continue
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    if merged:
        guard = min(.04, sum(b-a for a, b in merged)/10)
        merged[0] = (merged[0][0]+guard, merged[0][1])
        merged[-1] = (merged[-1][0], merged[-1][1]-guard)
    return [(a, b) for a, b in merged if b > a]


def middle_spans(row, seconds):
    spans = owned_spans(row)
    total = sum(b-a for a, b in spans)
    left, right = max(0., (total-seconds)/2), min(total, (total+seconds)/2)
    selected, offset = [], 0.
    for a, b in spans:
        lo, hi = max(left, offset), min(right, offset+b-a)
        if hi > lo:
            selected.append((a+lo-offset, a+hi-offset))
        offset += b-a
    return selected


def decode_once(path):
    """Prepared job audio is already mono 16kHz PCM; other inputs decode once."""
    from pipeline import _read_wav
    try:
        with wave.open(str(path), "rb") as stream:
            ready = (stream.getframerate() == 16000 and stream.getnchannels() == 1
                     and stream.getsampwidth() == 2)
    except (wave.Error, EOFError):
        ready = False
    if ready:
        return _read_wav(path)
    result = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn",
                             "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"],
                            capture_output=True, check=True)
    return np.frombuffer(result.stdout, dtype="<f4"), 16000


def pilot_plan(rows):
    """Three evenly spaced long lines per ID: start, middle and end."""
    plan = {}
    for speaker in sorted({str(r["speaker"]) for r in rows}):
        eligible = [i for i, r in enumerate(rows) if str(r["speaker"]) == speaker
                    and r["end"]-r["start"] >= .6]
        preferred = [i for i in eligible if sum(b-a for a, b in owned_spans(rows[i])) >= 2.01]
        broad = [i for i in eligible if sum(b-a for a, b in owned_spans(rows[i])) >= 1.01]
        if len(broad) >= 6:
            # Prefer full long turns when six are available: a one-second
            # middle excerpt there is less dominated by a turn boundary.
            candidates, count, limit = preferred if len(preferred) >= 6 else broad, 6, 1.01
        else:
            candidates, count, limit = preferred if len(preferred) >= INITIAL_LINES else broad or eligible, INITIAL_LINES, 2.01
        if candidates:
            positions = np.rint(np.linspace(0, len(candidates)-1, min(count, len(candidates)))).astype(int)
            plan.update({candidates[p]: min(limit if candidates[p] in preferred else 1.01,
                                           sum(b-a for a, b in owned_spans(rows[candidates[p]])))
                         for p in positions})
            # Short speakers use all eligible own speech. Add distinct lines
            # until the ideal six seconds is reached (when available).
            remaining = [i for i in broad+eligible if i not in plan]
            for i in remaining:
                if i in plan:
                    continue
                used = sum(limit for j, limit in plan.items() if str(rows[j]["speaker"]) == speaker)
                if used >= EVIDENCE_SECONDS:
                    break
                plan[i] = min(2.01 if i in preferred else 1.01,
                              sum(b-a for a, b in owned_spans(rows[i])))
    return plan


def screened_groups(lines):
    """Look for >=15% minority among measured evidence, not inherited lines."""
    measured = [r for r in lines if r["method"] not in {"inherited_short_line", "not_sampled"}]
    groups = resolve_groups(measured)
    return {speaker for speaker, group in groups.items() if group["minority_fraction"] >= MIX_SCREEN}


def analyze_fast(path, rows):
    started = time.monotonic()
    # Reserve a second for ONNX cancellation acknowledgement and bounded pitch.
    deadline = started+v.HARD_CEILING_SECONDS-1.
    samples, sr = decode_once(path)
    decoded = time.monotonic()-started
    lines = [{"line": i+1, "start": r["start"], "end": r["end"],
              "speaker_id": str(r["speaker"]), "text": r["original"],
              "speaking_seconds": max(0., r["end"]-r["start"]),
              "predicted_gender": "unknown", "model_gender": None, "confidence": None,
              "method": "inherited_short_line" if r["end"]-r["start"] < .6 else "not_sampled",
              "pitch_hz": None, "sample_seconds": 0.}
             for i, r in enumerate(rows)]
    batches, fallback, refined, phases = 0, None, [], {}
    sample_audit, budget_exhausted = [], False
    pool_used = {str(r["speaker"]): 0. for r in rows}

    def classify(plan):
        nonlocal batches
        if not plan:
            return
        begin = time.monotonic()
        requests = [(i, middle_spans(rows[i], limit), limit) for i, limit in plan.items() if limit > 0]
        interrupted = None
        try:
            predictions, count = v.predict_batch(samples, sr, requests, deadline)
        except TimeoutError as error:
            predictions, count = getattr(error, "predictions", {}), getattr(error, "batches", 0)
            interrupted = error
        batches += count
        phases["feature_and_inference_seconds"] = phases.get("feature_and_inference_seconds", 0.)+time.monotonic()-begin
        for i, prediction in predictions.items():
            gender, pitch, method = prediction["gender"], None, "ecapa_line"
            if prediction["confidence"] < CONFIDENT or gender == "unknown":
                from pipeline import _median_pitch
                x, _, _ = v.sample_spans(samples, sr, middle_spans(rows[i], plan[i]), plan[i])
                pitch = _median_pitch(x, sr)
                gender = ("male" if pitch < 165 else "female") if pitch else "unknown"
                method = "line_pitch_fallback" if pitch else "insufficient_evidence"
            lines[i].update({"predicted_gender": gender, "model_gender": prediction["gender"],
                             "confidence": prediction["confidence"], "pitch_hz": pitch,
                             "sample_seconds": prediction["sample_seconds"],
                             "sample_spans": prediction.get("sample_spans", []), "method": method,
                             "male_score": prediction.get("male_score"),
                             "female_score": prediction.get("female_score")})
            sample_audit.append(dict(lines[i]))
            pool_used[str(rows[i]["speaker"])] += prediction["sample_seconds"]
        if interrupted:
            raise interrupted

    try:
        if v._session is None:
            raise RuntimeError("model_not_loaded")
        initial = pilot_plan(rows)
        classify(initial)
        # Revisit individual uncertain lines BEFORE minority screening. A low
        # confidence short excerpt must not turn a pitch guess into a female
        # vote and trigger an expensive, misleading whole-group refinement.
        uncertain = {i for i in initial if (lines[i]["confidence"] or 0) < CONFIDENT
                     or lines[i]["model_gender"] == "unknown"}
        expansion = {}
        for speaker in sorted({str(rows[i]["speaker"]) for i in uncertain}):
            allowance = max(0., POOL_SECONDS-pool_used[speaker])
            for i in sorted(uncertain):
                if str(rows[i]["speaker"]) != speaker:
                    continue
                # A common next window batches exact, unpadded inference.
                # Longer uncertain lines can expand again below if necessary.
                limit = min(1.91 if initial[i] < 1.91 else 3.,
                            sum(b-a for a,b in owned_spans(rows[i])), allowance)
                if limit > initial[i]+.02:
                    expansion[i] = limit
                    allowance -= limit
        classify(expansion)
        extended = {}
        for i in expansion:
            if (lines[i]["confidence"] or 0) >= CONFIDENT and lines[i]["model_gender"] != "unknown":
                continue
            speaker = str(rows[i]["speaker"])
            limit = min(3., sum(b-a for a,b in owned_spans(rows[i])),
                        max(0., POOL_SECONDS-pool_used[speaker]))
            if limit > expansion[i]+.02:
                extended[i] = limit
        classify(extended)
        needs_evidence = set()
        for speaker in {r["speaker_id"] for r in lines}:
            measured = [r for r in lines if r["speaker_id"] == speaker and r["sample_seconds"] > 0]
            audio = sum(r["sample_seconds"] for r in measured)
            confidence = sum((r["confidence"] or 0)*r["sample_seconds"] for r in measured)/audio if audio else 0
            if audio < MIN_AUDIO_SECONDS or confidence < .8:
                needs_evidence.add(speaker)
        refined = sorted(screened_groups(lines) | needs_evidence)
        second = {}
        for speaker in refined:
            remaining = [i for i, r in enumerate(rows) if str(r["speaker"]) == speaker
                         and r["end"]-r["start"] >= .6 and lines[i]["sample_seconds"] == 0]
            used = pool_used[speaker]
            allowance = max(0., POOL_SECONDS-used)
            if remaining and allowance:
                for i in remaining:
                    second[i] = min(3., sum(b-a for a, b in owned_spans(rows[i])), allowance/len(remaining))
            elif allowance and speaker in needs_evidence:
                # All distinct eligible lines already measured: extend their
                # middle windows rather than inventing additional line votes.
                for i in initial:
                    if lines[i]["speaker_id"] == speaker:
                        second[i] = min(3., sum(b-a for a, b in owned_spans(rows[i])),
                                        initial[i]+allowance/max(1, len(initial)))
        classify(second)
        # This is the SAME approved 25% / three-line resolver, unchanged.
        groups = resolve_groups(lines)
    except Exception as error:
        fallback = f"{type(error).__name__}: {error}"
        budget_exhausted = isinstance(error, TimeoutError) or "terminate flag" in str(error)
        if budget_exhausted:
            # Preserve completed votes. Only undecided IDs need bounded pitch
            # evidence; never replace a measured group with a coarse guess.
            groups = resolve_groups(lines)
            from pipeline import _median_pitch
            for speaker, group in groups.items():
                if group["majority_gender"] != "unknown":
                    continue
                indices = [i for i in pilot_plan(rows) if str(rows[i]["speaker"]) == speaker]
                pitch = None
                for i in indices:
                    if time.monotonic() >= started+v.HARD_CEILING_SECONDS:
                        break
                    x, _, _ = v.sample_spans(samples, sr, middle_spans(rows[i], 1.01), 1.01)
                    pitch = _median_pitch(x, sr)
                    if pitch:
                        lines[i].update(predicted_gender="male" if pitch < 165 else "female",
                                        pitch_hz=pitch, method="deadline_pitch_fallback")
                        break
                if not pitch:
                    # Same legacy default when no voiced pitch can be measured.
                    for line in lines:
                        if line["speaker_id"] == speaker:
                            line.update(predicted_gender="female", method="deadline_legacy_default")
            groups = resolve_groups(lines)
        else:
            lines, groups = legacy_result(samples, sr, rows, fallback)
    elapsed = time.monotonic()-started
    if elapsed > v.TARGET_SECONDS or budget_exhausted:
        logging.getLogger("uvicorn.error.voice_gender").warning(
            "Gender target exceeded seconds=%.4f target=5 preferred=3 ceiling=10 exhausted=%s; job continues",
            elapsed, budget_exhausted)
    for speaker, group in groups.items():
        measured = [r for r in lines if r["speaker_id"] == speaker and r["sample_seconds"] > 0]
        audio = sum(r["sample_seconds"] for r in measured)
        group["sampled_distinct_lines"] = len(measured)
        group["sample_confidence"] = (sum((r["confidence"] or 0)*r["sample_seconds"] for r in measured)/audio
                                      if audio else None)
        group["evidence_exhausted"] = all(r["method"] != "not_sampled"
                                         for r in lines if r["speaker_id"] == speaker)
    return {"engine": ENGINE, "lines": lines, "groups": groups,
            "analysis_seconds": round(elapsed, 4), "decode_seconds": round(decoded, 4),
            "phases": {k: round(value, 4) for k, value in phases.items()},
             "budget_met": elapsed <= v.TARGET_SECONDS, "preferred_budget_met": elapsed <= 3.,
             "target_seconds": v.TARGET_SECONDS, "batches": batches, "refined_ids": refined,
            "sampled_lines": sum(r["sample_seconds"] > 0 for r in lines),
            "sample_audit": sample_audit, "budget_exhausted": budget_exhausted,
            "analysis_complete": not budget_exhausted,
            "fallback": fallback, "pool_limit_seconds": POOL_SECONDS,
            "cpu_threads": v._session.get_session_options().intra_op_num_threads if v._session else 0}
