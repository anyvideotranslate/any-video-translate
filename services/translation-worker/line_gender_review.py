"""Shared line-vote resolver and offline full-line diagnostic.

The diagnostic measures every line. The fast job path uses the same resolver
and retains completed evidence when its non-fatal timing target is exceeded.
"""
import time

import numpy as np

import voice_gender as v

CONFIDENT = .8
MIX_FRACTION = .25
MIX_LINES = 3


def sample_plan(rows):
    """Cap each line at 3s and each ID at 60s, without skipping late lines."""
    plan = {}
    for speaker in {str(r["speaker"]) for r in rows}:
        indices = [i for i, r in enumerate(rows) if str(r["speaker"]) == speaker]
        lengths = [min(3., max(0., rows[i]["end"]-rows[i]["start"])) for i in indices]
        scale = min(1., 60./sum(lengths)) if sum(lengths) else 1.
        plan.update({i: length*scale for i, length in zip(indices, lengths)})
    return plan


def _pitch_decision(samples, sr, start, end, limit):
    from pipeline import _median_pitch
    x, _, _ = v.sample_spans(samples, sr, [(start, end)], limit)
    pitch = _median_pitch(x, sr)
    # Same boundary as the previous method. No artificial model confidence.
    return ("male" if pitch < 165 else "female", pitch) if pitch else ("unknown", None)


def resolve_groups(lines):
    """Duration-weighted votes, supported minority clusters and stable voice IDs."""
    groups = {}
    for speaker in sorted({r["speaker_id"] for r in lines}):
        rows = [r for r in lines if r["speaker_id"] == speaker]
        votes = {g: sum(r["speaking_seconds"] for r in rows if r["predicted_gender"] == g)
                 for g in ("male", "female")}
        counts = {g: sum(r["predicted_gender"] == g for r in rows) for g in votes}
        total = sum(r["speaking_seconds"] for r in rows)
        majority = max(votes, key=votes.get) if sum(votes.values()) else "unknown"
        minority = "female" if majority == "male" else "male"
        mixed = (majority != "unknown" and total > 0
                 and votes[minority]/total >= MIX_FRACTION
                 and counts[minority] >= MIX_LINES)
        for row in rows:
            # A single anomalous line cannot split an otherwise consistent ID.
            # Mixed IDs reuse just two global gender voices, never a per-line voice.
            assigned = row["predicted_gender"] if mixed else majority
            if assigned == "unknown":
                assigned = majority
            row["assigned_gender"] = assigned
            row["voice_id"] = f"{speaker}:{assigned}" if mixed else speaker
            row["group_is_mixed"] = mixed
        groups[speaker] = {"majority_gender": majority, "mixed": mixed,
                           "speaking_seconds": round(total, 4),
                           "votes_seconds": {g: round(t, 4) for g, t in votes.items()},
                           "line_counts": counts,
                           "minority_fraction": round(votes[minority]/total, 4) if total else 0.,
                           "sample_seconds": round(sum(r["sample_seconds"] for r in rows), 4)}
    return groups


def legacy_result(samples, sr, rows, error):
    """Previous per-ID first-20s pitch method, including its legacy default."""
    from pipeline import _median_pitch
    decisions = {}
    for speaker in {str(r["speaker"]) for r in rows}:
        parts, total = [], 0.
        for row in rows:
            if str(row["speaker"]) != speaker:
                continue
            parts.append(samples[int(row["start"]*sr):int(row["end"]*sr)])
            total += row["end"]-row["start"]
            if total > 20:
                break
        pitch = _median_pitch(np.concatenate(parts), sr) if parts else None
        decisions[speaker] = ("male" if pitch is not None and pitch < 165 else "female", pitch)
    lines = []
    for i, row in enumerate(rows):
        speaker = str(row["speaker"])
        gender, pitch = decisions[speaker]
        lines.append({"line": i+1, "start": row["start"], "end": row["end"],
                      "speaker_id": speaker, "text": row["original"],
                      "speaking_seconds": max(0., row["end"]-row["start"]),
                      "predicted_gender": gender, "model_gender": None, "confidence": None,
                      "method": "legacy_pitch_model_unavailable", "pitch_hz": pitch,
                      "sample_seconds": 0., "model_error": str(error)})
    return lines, resolve_groups(lines)


def analyze(wav_path, rows):
    """Warm-model, local diagnostic; wall time includes reading and aggregation."""
    from pipeline import _read_wav
    started = time.monotonic()
    samples, sr = _read_wav(wav_path)
    plan = sample_plan(rows)
    if v._session is None:
        lines, groups = legacy_result(samples, sr, rows, "model_not_loaded")
    else:
        lines = []
        for i, row in enumerate(rows):
            speaker = str(row["speaker"])
            try:
                result = v.predict(samples, sr, [(row["start"], row["end"])],
                                   time.monotonic()+30, plan[i])
            except Exception as error:
                lines, groups = legacy_result(samples, sr, rows, error)
                break
            gender = result["gender"]
            model_gender = gender
            pitch = None
            method = "ecapa_line"
            if result["confidence"] < CONFIDENT or gender == "unknown":
                gender, pitch = _pitch_decision(samples, sr, row["start"], row["end"], plan[i])
                method = "line_pitch_fallback" if pitch else "insufficient_evidence"
            lines.append({"line": i+1, "start": row["start"], "end": row["end"],
                          "speaker_id": speaker, "text": row["original"],
                          "speaking_seconds": max(0., row["end"]-row["start"]),
                          "predicted_gender": gender, "model_gender": model_gender,
                          "confidence": result["confidence"], "method": method,
                          "pitch_hz": pitch, "sample_seconds": result["sample_seconds"],
                          "sample_spans": result.get("sample_spans", [])})
        else:
            groups = resolve_groups(lines)
    elapsed = time.monotonic()-started
    return {"lines": lines, "groups": groups, "analysis_seconds": round(elapsed, 4),
            "budget_seconds": 3., "budget_met": elapsed <= 3.,
            "production_enabled": False,
            "confidence_note": "Uncalibrated model posterior for model_gender; pitch has no probability.",
            "thresholds": {"model_confidence": CONFIDENT, "minority_fraction": MIX_FRACTION,
                           "minority_lines": MIX_LINES}}
