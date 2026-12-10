"""V2-only plain-text voices and up to two optional budgeted timing rewrites."""
import math
import os
import re
import unicodedata


def max_tempo():
    value = float(os.getenv("TRANSLATION_V2_MAX_TEMPO", "1.4"))
    if not math.isfinite(value) or not 1 <= value <= 1.4:
        raise ValueError("TRANSLATION_V2_MAX_TEMPO must be between 1.0 and 1.4")
    return value


def expected_seconds(text, target_lang=None):
    """Heuristic, not an ASR verdict: Indic syllables or 150 spoken words/min."""
    from translation_v2_duration import estimate
    measured = estimate(text, target_lang)
    if measured is not None:
        return measured
    indic = [c for c in text if "\u0900" <= c <= "\u0dff" and c.isalpha()]
    if indic:
        # Independent vowels/consonants carry syllables, except dead consonants
        # and Malayalam chillus. Combining vowel signs are not extra syllables.
        syllables = sum(
            c.isalpha() and "\u0900" <= c <= "\u0dff" and
            not "\u0d7a" <= c <= "\u0d7f" and
            not (i + 1 < len(text) and "VIRAMA" in unicodedata.name(text[i + 1], ""))
            for i, c in enumerate(text))
        seconds = syllables / 4.5
        seconds += len(re.findall(r"[A-Za-z0-9]+", text)) / 2.5
    else:
        seconds = len(re.findall(r"\w+", text)) / 2.5
    return max(.5, seconds + .12 * len(re.findall(r"[,;.!?।]", text)))


def checked_voice(text, target_lang, speaker, gender, out_base, check_cancelled=None,
                   *, delivery_note="", step_details=None, cache=None):
    from copy import deepcopy
    from pipeline import synthesize_speech
    from video_jobs import _probe_duration
    speech = step_details.setdefault("steps", {}).setdefault("speech", {}) if step_details is not None else {}
    expected = expected_seconds(text, target_lang)
    checks = list(speech.get("length_checks", []))
    key = (text, target_lang, speaker, gender)
    if cache is not None and key in cache:
        path, retained = cache[key]
        if path.is_file() and not retained["flagged"]:
            if check_cancelled:
                check_cancelled()
            audit = deepcopy(retained)
            audit["reused"] = True
            checks.append(audit)
            speech.update(delivery_note=delivery_note, text_only=True, length_checks=checks,
                          length_flagged=any(c["flagged"] for c in checks))
            return path
    attempts = []
    for attempt in range(2):
        path = synthesize_speech(
            text, target_lang, speaker, gender,
            out_base if attempt == 0 else out_base.with_name(out_base.name + "_length_retry"),
            check_cancelled=check_cancelled, delivery_note="", text_only=True,
            step_details=step_details)
        duration = _probe_duration(path)
        if duration is None or not math.isfinite(duration) or duration <= 0:
            raise RuntimeError("Generated speech duration could not be measured.")
        attempts.append({"attempt": attempt + 1, "seconds": duration})
        if duration <= 1.6 * expected:
            break
    check = {"input": text, "expected_seconds": expected, "threshold_ratio": 1.6,
             "attempts": attempts, "regenerated": len(attempts) == 2,
             "flagged": duration > 1.6 * expected, "accepted_path": path.name}
    checks.append(check)
    # The provider replaces its speech-details dict; reacquire it, then merge
    # our audit fields so notes and checks cannot disappear on that update.
    speech = step_details.setdefault("steps", {}).setdefault("speech", {}) if step_details is not None else {}
    speech.update(delivery_note=delivery_note, text_only=True, length_checks=checks,
                  length_flagged=any(c["flagged"] for c in checks))
    if cache is not None and not check["flagged"]:
        cache[key] = (path, deepcopy(check))
    return path


def shorter_line(job, index, source, text, playable_seconds, check, *, word_budget=None):
    from translation_v2_shortening import shorter_lines
    from pipeline import TranslationError
    words = word_budget if word_budget is not None else max(1, int(playable_seconds * 2.5))
    result = shorter_lines(job, [(index, source, text, playable_seconds, words)], check)[index]
    if isinstance(result, Exception):
        raise result
    return result
