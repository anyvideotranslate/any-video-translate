"""Bounded sample transcription and conservative Indian-script evidence."""
from collections import Counter
import io
import unicodedata
import wave

SCRIPT_GROUPS = {
    "KANNADA": ("kn",), "TELUGU": ("te",), "TAMIL": ("ta",),
    "MALAYALAM": ("ml",), "GUJARATI": ("gu",), "GURMUKHI": ("pa",),
    "ORIYA": ("or",), "BENGALI": ("bn", "as"),
    "DEVANAGARI": ("hi", "mr", "ne", "sa"),
}
INDIAN_CODES = frozenset(code for group in SCRIPT_GROUPS.values() for code in group)


def script_evidence(text, probabilities):
    letters = [unicodedata.name(c, "") for c in text if c.isalpha()]
    counts = Counter(next((s for s in SCRIPT_GROUPS if name.startswith(s + " ")), "")
                     for name in letters)
    counts.pop("", None)
    if not counts:
        return {"language": None, "script": None}
    script, count = counts.most_common(1)[0]
    result = {"language": None, "script": script, "letter_count": count}
    # A name, stray glyph, or predominantly different script is not enough.
    if count < 4 or count / max(1, len(letters)) < .35 or count / sum(counts.values()) < .8:
        return result
    group = SCRIPT_GROUPS[script]
    if len(group) == 1:
        result["language"] = group[0]
        return result
    scores = sorted(((c, float(p)) for c, p in probabilities if c in group),
                    key=lambda row: row[1], reverse=True)
    total = sum(p for _, p in scores)
    # Shared script cannot distinguish Hindi/Marathi/Nepali/Sanskrit, or
    # Bengali/Assamese. Require strong relative acoustic evidence too.
    if scores and total >= .25 and scores[0][1] / total >= .85:
        result["language"] = scores[0][0]
    return result


def transcribe_sample(audio, check):
    """Reuse existing Whisper Large STT, auto language, at most 20 speech seconds."""
    import numpy as np
    import pipeline
    from processing_deadlines import timeout
    check()
    pcm = (np.clip(audio[:20 * 16000], -1, 1) * 32767).astype("<i2")
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(pcm.tobytes())
    response = pipeline._request(
        "POST", "https://api.groq.com/openai/v1/audio/transcriptions",
        headers={"Authorization": f"Bearer {pipeline.GROQ_KEY}"},
        files={"file": ("language-sample.wav", data.getvalue(), "audio/wav")},
        data={"model": pipeline.WHISPER_MODEL, "response_format": "verbose_json"},
        timeout=timeout(20), check_cancelled=check,
    )
    check()
    return str(response.json().get("text") or "")
