"""Shared, explicit voice capabilities and per-video prices. No provider calls."""
import json
import math
from pathlib import Path

from google_speech import gemini_locale

INDIAN = frozenset({"hi", "bn", "ta", "te", "gu", "kn", "ml", "mr", "pa", "or",
                    "ur", "as", "ne", "kok", "ks", "sd", "sa", "sat", "mni", "brx", "mai", "doi"})
BULBUL_LOCALES = {"hi":"hi-IN", "bn":"bn-IN", "ta":"ta-IN", "te":"te-IN", "gu":"gu-IN",
                 "kn":"kn-IN", "ml":"ml-IN", "mr":"mr-IN", "pa":"pa-IN", "or":"od-IN", "en":"en-IN"}


def policy():
    value = json.loads(Path(__file__).with_name("translation_policy.json").read_text())
    for rate in value["rates"].values():
        if not isinstance(rate, (int, float)) or not math.isfinite(rate) or rate <= 0:
            raise ValueError("Invalid translation rate configuration")
    return value


def base(code):
    return code.lower().replace("_", "-").split("-")[0]


def voice_provider(code):
    from african_languages import AFRICAN_CODES, language_config
    code = base(code)
    config = policy()
    if code in config["disabled_voices"]:
        return None
    if code in AFRICAN_CODES:
        entry = language_config(code)
        return "spitch" if entry["voice_enabled"] and entry["tts"] == "spitch" else None
    override = config["voice_overrides"].get(code)
    if override:
        if override == "gemini" and gemini_locale(code):
            return override
        if override == "sarvam" and code in BULBUL_LOCALES:
            return override
        if override == "google" and code in config["google_locales"]:
            return override
        raise ValueError("Invalid configured voice provider")
    # Preserve the expressive Before preference, including non-Indian languages.
    # Explicit overrides, disabled voices and African routing take precedence.
    if gemini_locale(code):
        return "gemini"
    if code in INDIAN and code in BULBUL_LOCALES:
        return "sarvam"
    return "google" if code in config["google_locales"] else None


def quote(duration, source, target, add_subtitles=False, subtitles_only=False):
    from african_languages import AFRICAN_CODES
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Invalid video duration")
    config = policy()
    rates = config["rates"]
    provider = voice_provider(target)
    only = bool(subtitles_only or provider is None)
    multiplier = rates["subtitles_only"] if only else max(
        rates["voice"], rates["african_source"] if base(source) in AFRICAN_CODES else rates["voice"],
        rates["spitch_voice"] if provider == "spitch" else rates["voice"])
    billable = max(5, math.ceil(duration))
    translation = billable * multiplier
    subtitles = billable * rates["subtitles"] if add_subtitles and not only else 0
    return {"minutes": max(5, math.ceil(translation + subtitles)),
            "unit_version": 2, "billable_source_seconds": billable,
            "minimum_applied": duration < 5,
            "translation_minutes": translation, "subtitle_minutes": subtitles,
            "subtitles_only": only, "add_subtitles": bool(add_subtitles or only),
            "voice_provider": provider, "multiplier": multiplier,
            "reason": ("Subtitles only" if only else
                       f"Target voices use {multiplier:g} minutes per minute of video." if provider == "spitch" else
                       f"African speech recognition uses {multiplier:g} minutes per minute of video."
                       if base(source) in AFRICAN_CODES else "Standard translation")}
