"""Versioned raw-TTS duration profiles; no provider calls or mutable global state."""
import math
import re
import unicodedata

PROFILE_VERSION = "plain-gemini-saved-audio-1"
# Fitted from retained plain-text Gemini 2.5 Flash TTS recordings, not mixed
# videos. Features: overhead, orthographic syllables, Latin words, numbers, pauses.
# Tamil validation groups repeated text together. Other languages deliberately
# retain the existing heuristic until comparable raw audio is available.
PROFILES = {
    "ta": {"coefficients": (.529129, .165930, .432920, .443573, .189139),
           "margin": .20, "characters": (.620707, .074614),
           "samples": 159, "status": "same-clip-calibrated"},
    # No ML digit samples: retain the existing 150-words/min digit-token prior.
    "ml": {"coefficients": (.375640, .169738, .963641, .4, .210355),
           "margin": .35, "characters": (.520567, .071562),
           "samples": 122, "status": "provisional-calibrated"},
}


def syllables(text):
    return sum(c.isalpha() and "\u0900" <= c <= "\u0dff"
               and not "\u0d7a" <= c <= "\u0d7f"
               and not (i + 1 < len(text)
                        and "VIRAMA" in unicodedata.name(text[i + 1], ""))
               for i, c in enumerate(text))


def profile(language):
    return PROFILES.get((language or "").lower().replace("_", "-").split("-")[0])


def estimate(text, language):
    data = profile(language)
    if not data:
        return None
    features = (1, syllables(text), len(re.findall(r"[A-Za-z]+", text)),
                len(re.findall(r"\d+", text)), len(re.findall(r"[,;.!?।]", text)))
    return max(.5, sum(c * x for c, x in zip(data["coefficients"], features)))


def window(sources, index, duration, gap=.15):
    """Disjoint source-derived window; never borrow the same silence twice."""
    end = sources[index + 1].start if index + 1 < len(sources) else duration
    return max(1 / 24000, end - sources[index].start - gap)


def budget(source, seconds, language, ceiling, ratio=1.0):
    from translation_v2_numbers import source_digits
    data = profile(language)
    natural = seconds * ceiling
    text = source_digits(source.text)
    number_count = len(re.findall(r"\d+", text))
    if data:
        overhead, rate, _, number_rate, punctuation_rate = data["coefficients"]
        allowance = overhead + data["margin"] + number_count * number_rate + punctuation_rate
        syllable_limit = max(1, math.floor((natural - allowance) / rate))
        intercept, char_rate = data["characters"]
        character_limit = max(1, math.floor((natural - intercept - data["margin"]) / char_rate))
    else:
        syllable_limit = max(1, math.floor(natural * 4.5))
        character_limit = None
    # Before target wording exists, source word rate is only a conservative
    # projection. Request a backup for uncertain/tight lines, not audio for both.
    projected = .55 + len(text.split()) / 2.5 * 1.25
    return {
        "available_video_seconds": round(seconds, 5),
        "maximum_natural_spoken_seconds": round(natural, 5),
        "maximum_approximate_syllables": syllable_limit,
        "maximum_approximate_non_whitespace_characters": character_limit,
        "minimum_translation_non_whitespace_characters": math.ceil(
            .5 * ratio * len(re.sub(r"\s+", "", text))),
        # Normal-first placement uses silence and the overall allowance before
        # any optional filler deletion. Do not buy/generate speculative backups.
        "request_short_version": False,
        "duration_profile": PROFILE_VERSION if data else "existing-unmeasured-heuristic",
        "duration_profile_status": data["status"] if data else "uncalibrated",
    }
