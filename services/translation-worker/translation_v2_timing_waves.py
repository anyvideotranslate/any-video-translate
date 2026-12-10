"""Bounded timing repair ahead of ordered audio placement."""
import math
from copy import deepcopy


def plan(job, utterances, paths, indices):
    """Project one small wave without repairs; actual placement stays authoritative."""
    from video_jobs import SR, VOICE_GAP_SECONDS
    from translation_v2_voice import max_tempo
    cursor = job.dub_cursor_samples
    indices = tuple(indices)
    first_index = indices[0] if indices else None
    ceiling = max_tempo()
    repairs = {}
    for index in indices:
        source = utterances[index]
        row = job.transcript[index]
        checks = row["steps"]["speech"].get("length_checks", [])
        if not checks or checks[-1]["accepted_path"] != paths[index].name:
            raise RuntimeError("Timing planning requires the accepted voice duration audit.")
        needed = checks[-1]["attempts"][-1]["seconds"]
        if not math.isfinite(needed) or needed <= 0:
            raise RuntimeError("Timing planning requires a positive voice duration.")
        requested = max(0, round(source.start * SR))
        start = max(requested, cursor + round(VOICE_GAP_SECONDS * SR) if cursor else requested)
        end = utterances[index+1].start if index+1 < len(utterances) else job.duration
        deadline = min(job.duration+2, end+2)
        slot = max(1/SR, min(max(end-source.start-VOICE_GAP_SECONDS, 1/SR),
                            deadline-start/SR))
        tempo = min(needed/slot, ceiling) if needed > slot*1.02 else 1
        if start/SR-source.start > 2:
            tempo = ceiling
        projected_end = start/SR + needed/tempo
        # Earlier speculative repairs may shorten the projected cursor. Only
        # pre-repair a later line when its own audio intrinsically cannot fit;
        # ordered placement checks the real cursor and remaining budget.
        intrinsically_long = source.start + needed/ceiling > deadline
        actual_first_overflow = index == first_index and projected_end > deadline
        if (not row["steps"]["translation"].get("timing_retry")
                and (intrinsically_long or actual_first_overflow)):
            repairs[index] = max(0, deadline-start/SR)*ceiling
        cursor = round(projected_end*SR)
    return repairs


def repair(job, index, source, text, budget, note, check):
    from translation_v2_voice import shorter_line, checked_voice
    from pipeline import TranslationError, SpeechServiceError
    import httpx
    import subprocess
    check()
    row = job.transcript[index]
    if row["steps"]["translation"].get("timing_retry"):
        raise RuntimeError("A timing rewrite was already spent for this line.")
    accepted_speech = deepcopy(row["steps"]["speech"])
    audit = accepted_speech["length_checks"][-1]
    accepted_path = job.dir / audit["accepted_path"]
    accepted_seconds = audit["attempts"][-1]["seconds"]
    kept = False
    try:
        words = max(1, min(len(text.split()) - 1, int(max(.1, budget) * 2.5)))
        shortened = shorter_line(job, index, source, text, budget, check, word_budget=words)
        path = checked_voice(
            shortened, job.target_lang, source.speaker, source.gender,
            job.dir / f"tts_{index:04d}_short_1", check_cancelled=check,
            delivery_note=note, step_details=row)
        check()
        seconds = row["steps"]["speech"]["length_checks"][-1]["attempts"][-1]["seconds"]
        if seconds < accepted_seconds:
            row["text"] = shortened
            row["steps"]["translation"]["output"] = shortened
            kept = True
            return path, shortened
    except (TranslationError, ValueError, httpx.HTTPError, SpeechServiceError, subprocess.CalledProcessError):
        check()
    finally:
        retry = row["steps"]["translation"].setdefault(
            "timing_retry", {"attempts": 1, "history": [], "scheduling": "bounded_parallel_wave"})
        retry["attempts"] = max(1, retry["attempts"])
        retry["kept"] = kept
        if not kept:
            row["steps"]["speech"] = accepted_speech
    return accepted_path, text
