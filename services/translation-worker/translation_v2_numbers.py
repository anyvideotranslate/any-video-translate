"""Free, deterministic numeric-text guard. No ASR or model calls."""
from collections import Counter
import re
import unicodedata

_SMALL = dict(zip(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(),
    range(20)))
_TENS = dict(zip("twenty thirty forty fifty sixty seventy eighty ninety".split(), range(20, 100, 10)))
_SCALES = {"hundred": 100, "thousand": 1000, "million": 1000000, "billion": 1000000000}
_WORDS = {**_SMALL, **_TENS, **_SCALES}
_TOKENS = re.compile(r"\b[A-Za-z]+\b")
_DIGITS = re.compile(r"(?<!\w)[+-]?\d+(?:,\d{3})*(?:\.\d+)?|\d+(?:,\d{3})*(?:\.\d+)?")


def ascii_digits(text):
    # Unicode Nd includes Arabic/Persian, every Indic script, Thai and
    # mathematical/fullwidth digits. digit() also covers circled/superscripts.
    def convert(char):
        try:
            return str(unicodedata.digit(char))
        except ValueError:
            return char
    return "".join(map(convert, text)).translate(str.maketrans({"٫": ".", "٬": ",", "−": "-"}))


def source_digits(text):
    """Keep immutable STT separately; normalize English cardinal phrases for the model."""
    text = ascii_digits(text)
    words = list(_TOKENS.finditer(text))
    replacements = []
    i = 0
    while i < len(words):
        start = i
        name = words[i].group().lower()
        if name not in _WORDS:
            i += 1
            continue
        # English pronoun/idiom uses of 'one' are not numeric quantities:
        # e.g. 'no one', 'no one's', 'on the one hand', 'the one known as', 'one another'.
        prev_word = words[i-1].group().lower() if i else ""
        next_word = words[i+1].group().lower() if i + 1 < len(words) else ""
        if name == "one" and (
            prev_word in {"no", "some", "any", "every"}
            or next_word == "another"
            or (prev_word == "the" and next_word not in {
                "hour", "hours", "day", "days", "minute", "minutes",
                "second", "seconds", "year", "years",
            })
        ):
            i += 1
            continue
        total = current = 0
        previous = None
        scaled = False
        while i < len(words):
            token = words[i].group().lower()
            if i > start and not re.fullmatch(r"[\s-]+", text[words[i-1].end():words[i].start()]):
                break
            if token == "and" and scaled and i+1 < len(words) and words[i+1].group().lower() in _WORDS:
                i += 1
                continue
            if token not in _WORDS:
                break
            value = _WORDS[token]
            if token in _SCALES:
                if value == 100:
                    current = (current or 1) * 100
                else:
                    total += (current or 1) * value
                    current = 0
                scaled = True
            else:
                if previous in _SMALL or previous in _TENS and value >= 10:
                    break
                current += value
            previous = token
            i += 1
        value = str(total + current)
        end = words[i-1].end()
        # Spoken decimals: twenty four point zero five -> 24.05.
        if i < len(words) and words[i].group().lower() == "point":
            j = i+1
            decimal = ""
            while j < len(words) and words[j].group().lower() in _SMALL and _SMALL[words[j].group().lower()] < 10:
                if not re.fullmatch(r"[\s-]+", text[words[j-1].end():words[j].start()]):
                    break
                decimal += str(_SMALL[words[j].group().lower()])
                j += 1
            if decimal:
                value += "." + decimal
                end = words[j-1].end()
                i = j
        replacements.append((words[start].start(), end, value))
    for start, end, value in reversed(replacements):
        text = text[:start] + value + text[end:]
    return text


def digit_values(text):
    normalized = ascii_digits(text)
    normalized = re.sub(r"(?<=\d)[\u00a0\u202f\u2009](?=\d{3}(?:\D|$))", "", normalized)
    return [m.group().replace(",", "") for m in _DIGITS.finditer(normalized)]


def numbers_match(source, translation):
    # Compare whole numeric tokens and multiplicity, never individual sorted digits.
    expected = Counter(digit_values(source_digits(source)))
    actual = Counter(digit_values(translation))
    if expected == actual:
        return True
    # Arabic naturally expresses one as واحد and two through grammatical duals.
    # Compare those unambiguous forms too, without rewriting spoken delivery.
    # Never excuse an explicitly wrong digit or infer an arbitrary number.
    if actual - expected:
        return False
    arabic = re.sub(r"[\u064b-\u065f\u0670\u0640]", "", translation)
    words = re.findall(r"[\u0621-\u064a]+", arabic)
    one = {"واحد", "واحدة", "واحدا", "واحده"}
    two = {"اثنان", "اثنين", "اثنتان", "اثنتين", "إثنان", "إثنين",
           "سنتان", "سنتين", "عامان", "عامين", "يومان", "يومين",
           "شهران", "شهرين", "ساعتان", "ساعتين", "تذكرتان", "تذكرتين"}
    spoken = Counter("1" if word in one else "2" for word in words if word in one or word in two)
    return bool(spoken) and actual + spoken == expected


NUMBER_RULE = (
    "Write ALL numeric quantities as ASCII digits, never spelled-out number words. "
    "Preserve required_numbers exactly, including duplicates, signs and decimal digits. "
    "For example 24 hours MUST contain 24, not 21, 26 or Malayalam number words. "
    "Do not add or omit numbers. The source_first_words array remains immutable; copy it verbatim. "
)
