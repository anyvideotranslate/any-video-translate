"""Automatic post-TTS transcription check to catch spoken delivery/style instructions."""
from __future__ import annotations

import logging
import os
from pathlib import Path
import re
import unicodedata

log = logging.getLogger(__name__)

_INSTRUCTION_STOPWORDS = frozenset({
    "the", "and", "for", "with", "this", "that", "from", "into", "not", "are",
    "was", "were", "have", "has", "had", "but", "you", "your", "our", "its",
    "tone", "voice", "text", "line", "read", "speak", "say", "very", "more",
    "like", "just", "only", "also", "then", "than", "when", "what", "will",
    "all", "any", "can", "may", "out", "off", "one", "two",
})

_KNOWN_LEAK_PHRASES = (
    "don't exaggerate",
    "do not exaggerate",
    "do not read these instructions",
    "read the supplied text",
    "do not translate it",
    "speak naturally",
    "matching this emotion",
)


def _normalize(text: str) -> str:
    text = unicodedata.normalize("NFKC", text or "").lower()
    text = re.sub(r"[^\w\s']", " ", text, flags=re.UNICODE)
    return re.sub(r"\s+", " ", text).strip()


def _words(text: str) -> list[str]:
    norm = _normalize(text)
    return [w.strip("'") for w in norm.split() if w.strip("'")]


def detect_extra_words(
    intended_text: str,
    spoken_text: str,
    *,
    delivery_note: str = "",
    prompt_text: str = "",
) -> dict:
    """Compare transcribed TTS audio against intended text to detect spoken instructions."""
    intended_norm = _normalize(intended_text)
    spoken_norm = _normalize(spoken_text)
    intended_words = _words(intended_text)
    spoken_words = _words(spoken_text)
    intended_set = set(intended_words)

    leaked: list[str] = []

    # 1. Explicit known instruction phrases that do not belong in intended text
    for phrase in _KNOWN_LEAK_PHRASES:
        p_norm = _normalize(phrase)
        if p_norm and p_norm in spoken_norm and p_norm not in intended_norm:
            leaked.append(phrase)

    # 2. Content words from delivery_note or prompt_text echoed into spoken audio
    note_words = [
        w for w in _words(delivery_note)
        if len(w) >= 3 and w not in _INSTRUCTION_STOPWORDS and w not in intended_set
    ]
    spoken_set = set(spoken_words)
    for w in note_words:
        if w in spoken_set and w not in leaked:
            leaked.append(w)

    if leaked:
        return {
            "flagged": True,
            "reason": "spoken_instruction_leak",
            "leaked_tokens": leaked,
            "intended_words": len(intended_words),
            "spoken_words": len(spoken_words),
            "spoken_text": spoken_text.strip(),
        }

    # 3. Unexpected extra words (catches transliterated/native-script leaked instructions)
    extra_count = len(spoken_words) - len(intended_words)
    if intended_words:
        if len(intended_words) <= 4 and extra_count >= 2:
            return {
                "flagged": True,
                "reason": "unexpected_extra_words_short_line",
                "leaked_tokens": [],
                "intended_words": len(intended_words),
                "spoken_words": len(spoken_words),
                "spoken_text": spoken_text.strip(),
            }
        if extra_count >= 4 and (len(spoken_words) / len(intended_words)) >= 1.30:
            return {
                "flagged": True,
                "reason": "unexpected_extra_words",
                "leaked_tokens": [],
                "intended_words": len(intended_words),
                "spoken_words": len(spoken_words),
                "spoken_text": spoken_text.strip(),
            }

    return {
        "flagged": False,
        "reason": "",
        "leaked_tokens": [],
        "intended_words": len(intended_words),
        "spoken_words": len(spoken_words),
        "spoken_text": spoken_text.strip(),
    }


def transcribe_voice_line(
    audio_path: Path,
    http_client,
    *,
    groq_key: str = "",
    check_cancelled=None,
) -> str | None:
    """Transcribe a synthesized TTS segment via Groq Whisper for leak verification."""
    if os.getenv("VOICE_LEAK_CHECK", "true").lower() == "false":
        return None
    key = groq_key or os.getenv("GROQ_API_KEY", "").strip()
    if not key or not audio_path.is_file():
        return None
    # Skip tiny synthetic mock byte fixtures in unit tests
    if audio_path.stat().st_size < 512:
        return None
    if check_cancelled:
        check_cancelled()
    mime = "audio/wav" if audio_path.suffix.lower() == ".wav" else "audio/mpeg"
    for attempt in range(2):
        try:
            with open(audio_path, "rb") as fh:
                resp = http_client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {key}"},
                    files={"file": (audio_path.name, fh, mime)},
                    data={"model": "whisper-large-v3-turbo", "response_format": "json"},
                    timeout=30,
                )
            if resp.is_success:
                return (resp.json().get("text") or "").strip()
            if resp.status_code in (429, 500, 502, 503, 504) and attempt == 0:
                if check_cancelled:
                    check_cancelled()
                import time
                time.sleep(1.0)
                continue
            log.warning("Voice leak check transcription failed status=%s path=%s", resp.status_code, audio_path.name)
            return None
        except Exception as exc:
            log.warning("Voice leak check transcription skipped path=%s err=%s", audio_path.name, exc)
            return None
    return None
