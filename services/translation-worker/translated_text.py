"""Plain translated dialogue, independent of caption wrapping and timing."""
import re

_END = re.compile(r"""(?:[.!?]+[”’"'»)\]]*(?:\s+|$)|[。！？।॥؟።။]+[”’"'»)\]]*\s*)""")
_ABBREVIATION = re.compile(r"\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)\.$", re.I)


def translated_text(transcript):
    paragraphs, pending, speaker = [], "", None
    for row in transcript:
        text = " ".join(str(row.get("text") or "").split())
        if not text:
            continue
        current = row.get("speaker", row.get("speaker_id"))
        if pending and current is not None and speaker is not None and current != speaker:
            paragraphs.append(pending)
            pending = ""
        # Do not insert spaces between caption fragments in unspaced scripts.
        separator = "" if pending and re.search(r"[\u3040-\u30ff\u3400-\u9fff]$", pending) and re.match(r"[\u3040-\u30ff\u3400-\u9fff]", text) else " "
        pending = (pending + separator + text).strip()
        speaker = current
    if pending:
        paragraphs.append(pending)
    sentences = []
    for paragraph in paragraphs:
        start = 0
        for match in _END.finditer(paragraph):
            candidate = paragraph[start:match.end()].strip()
            if _ABBREVIATION.search(candidate) or re.search(r"\b[A-Z]\.$", candidate):
                continue
            sentences.append(candidate)
            start = match.end()
        tail = paragraph[start:].strip()
        if tail:
            sentences.append(tail)
    return "\n".join(sentences) + ("\n" if sentences else "")
