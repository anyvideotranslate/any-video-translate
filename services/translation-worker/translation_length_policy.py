"""A coarse omission guard, never proof of translation meaning.

Short replies vary too much across languages for a character-ratio check.
Longer compact-script translations use conservative, explicit expectations.
"""
import re

# Relative character-length expectations, not translation-quality scores.
# The existing half-expected-length guard is applied after this multiplier.
COMPACT_LANGUAGE_RATIOS = {
    "sa": .75, "sanskrit": .75,
    "zh": .35, "chinese": .35, "mandarin": .35, "cantonese": .35,
    "ja": .5, "japanese": .5,
    "ko": .6, "korean": .6,
    "th": .7, "thai": .7,
}


def expected_ratio(target_language):
    key = str(target_language).strip().casefold().replace("_", "-")
    return COMPACT_LANGUAGE_RATIOS.get(key,
        COMPACT_LANGUAGE_RATIOS.get(key.split("-")[0], 1.0))


def check_source_length(source):
    """Skip under-six-word replies, but not long unsegmented-script sentences."""
    words = re.findall(r"\S+", source)
    if len(words) >= 6:
        return True
    # CJK and Thai commonly omit spaces between words. A long run is not a
    # one-word reply; leave the relaxed language-aware guard active for it.
    unsegmented = re.findall(r"[\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff]", source)
    return len(unsegmented) >= 24
