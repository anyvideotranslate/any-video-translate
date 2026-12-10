"""Bounded validation and conservative review accounting, shared by all paths."""
import math
import re
import threading
import unicodedata

MAX_LINE_ATTEMPTS = 2


def usable_candidate(text):
    if not isinstance(text, str) or not text.strip():
        return False
    text = text.strip()
    letters = [c for c in text if unicodedata.category(c).startswith("L")]
    # A single letter can be a real word; Indic vowel marks are not letters.
    # Distinct-letter counting wrongly rejected Sanskrit "नूनं न।" and CJK replies.
    return (bool(letters)
            and text.casefold() not in {"null", "none", "undefined", "error", "n/a"}
            and not re.fullmatch(r"([a-zA-Z])\1{2,}[.!?]?", text)
            and not re.search(r"(.)\1{6,}", text))


class ReviewBudget:
    def __init__(self, total):
        self.total = total
        self.count = 0
        self.lock = threading.Lock()

    def accept(self, result):
        if result.status != "translated":
            raise ValueError("Translation returned empty or unusable dialogue.")
        if result.reason.startswith("validation_review_required:"):
            with self.lock:
                self.count += 1
                # One isolated imperfect line must not fail a complete video.
                # Two or more affecting over 20% is a systemic quality failure.
                if self.count > max(1, math.floor(self.total * .2)):
                    raise ValueError("Too many translation lines need review. Please try again.")
