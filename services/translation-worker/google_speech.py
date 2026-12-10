"""Gemini TTS policy (Vertex AI generateContent, gemini-3.8-flash-lite-tts).

Preview locales are included; unsupported languages use the legacy Google path.
"""

import os
import re

GEMINI_TTS_MODEL = os.getenv("GEMINI_TTS_MODEL", "gemini-3.8-flash-lite-tts")
GEMINI_VOICES = {
    "female": ("Kore", "Aoede"),
    "male": ("Charon", "Fenrir"),
}

# Explicit locale allowlist, rather than assuming every Cloud TTS locale supports
# Gemini. Google lists both GA and Preview languages in the guide above.
GEMINI_LOCALES = (
    "ar-EG", "bn-BD", "nl-NL", "en-IN", "en-US", "fr-FR", "de-DE", "hi-IN",
    "id-ID", "it-IT", "ja-JP", "ko-KR", "mr-IN", "pl-PL", "pt-BR", "ro-RO",
    "ru-RU", "es-ES", "ta-IN", "te-IN", "th-TH", "tr-TR", "uk-UA", "vi-VN",
    "af-ZA", "sq-AL", "am-ET", "ar-001", "hy-AM", "az-AZ", "eu-ES", "be-BY",
    "bg-BG", "my-MM", "ca-ES", "ceb-PH", "cmn-CN", "cmn-TW", "hr-HR",
    "cs-CZ", "da-DK", "en-AU", "en-GB", "et-EE", "fil-PH", "fi-FI", "fr-CA",
    "gl-ES", "ka-GE", "el-GR", "gu-IN", "ht-HT", "he-IL", "hu-HU", "is-IS",
    "jv-JV", "kn-IN", "kok-IN", "lo-LA", "la-VA", "lv-LV", "lt-LT", "lb-LU",
    "mk-MK", "mai-IN", "mg-MG", "ms-MY", "ml-IN", "mn-MN", "ne-NP", "nb-NO",
    "nn-NO", "or-IN", "ps-AF", "fa-IR", "pt-PT", "pa-IN", "sr-RS", "sd-IN",
    "si-LK", "sk-SK", "sl-SI", "es-419", "es-MX", "sw-KE", "sv-SE", "ur-PK",
)
_LOCALES_BY_CODE = {code.lower(): code for code in GEMINI_LOCALES}
_DEFAULT_BY_LANGUAGE: dict[str, str] = {}
for _locale in GEMINI_LOCALES:
    _DEFAULT_BY_LANGUAGE.setdefault(_locale.split("-")[0], _locale)
_DEFAULT_BY_LANGUAGE.update({"en": "en-US", "zh": "cmn-CN", "no": "nb-NO", "tl": "fil-PH"})


def gemini_locale(code: str) -> str | None:
    code = code.strip().replace("_", "-").lower()
    exact = _LOCALES_BY_CODE.get(code)
    if exact:
        return exact
    # For instance Bengali is bn-BD and Urdu is ur-PK in Gemini; these are
    # supported languages even when the app asks for their Indian locale.
    return _DEFAULT_BY_LANGUAGE.get(code.split("-")[0])


def delivery_style(note: str) -> str:
    """Return a concise, ASCII, colon-free style string for Gemini 3.8 speech_metadata.style."""
    cleaned = re.sub(r"[^\x20-\x7e]", " ", note or "")
    cleaned = re.sub(r"[:;\"'`]+", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .,!?-")[:120]
    if not cleaned or cleaned.lower() in {
        "neutral", "none", "n/a", "unknown", "unclear", "no clear emotion",
    }:
        return ""
    return cleaned


def delivery_prompt(note: str) -> str:
    # Keep style instructions strictly ASCII, colon-free, and concise.
    cleaned = delivery_style(note)
    if not cleaned:
        return "Speak naturally and conversationally."
    return f"Speak naturally in a {cleaned} tone."


def gemini_tts_url(project_id: str, model: str = GEMINI_TTS_MODEL) -> str:
    """Vertex AI global generateContent endpoint for Gemini 3.8 TTS."""
    return (
        f"https://aiplatform.googleapis.com/v1/projects/{project_id}/locations/global/"
        f"publishers/google/models/{model}:generateContent"
    )


GOOGLE_GEMINI_SETUP = (
    "In the Google Cloud project named in GOOGLE_SERVICE_ACCOUNT_JSON, enable "
    "Vertex AI API (aiplatform.googleapis.com), with billing enabled. "
    "Authenticate with the downloaded service-account JSON in GOOGLE_SERVICE_ACCOUNT_JSON. "
    "If Google reports an IAM permission error, that service account needs aiplatform.endpoints.predict "
    "(Vertex AI User, roles/aiplatform.user)."
)