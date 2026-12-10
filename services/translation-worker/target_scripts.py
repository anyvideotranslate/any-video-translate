"""Deterministic output orthographies, not language/meaning identification.

Several languages have multiple official scripts. These are consistent product
defaults, not a claim that the other orthographies are invalid.
"""
import unicodedata

SCRIPT_GROUPS = {
    "LATIN": "en nl fr de id it pl pt es sv tr vi af sq az eu bs ca hr cs da et fi gl hu is jv la lv lt lb mg ms mt no ro sk sl so sw tl fil tk uz cy ht su oc fo nn nb br sn ln mi haw yo ha ig",
    "CYRILLIC": "ru uk be bg kk mk mn sr tt tg",
    "ARABIC": "ar ur fa ps ks sd",
    "DEVANAGARI": "hi mr ne kok mai sa brx doi",
    "BENGALI": "bn as",
    "TAMIL": "ta", "TELUGU": "te", "MALAYALAM": "ml", "KANNADA": "kn",
    "GUJARATI": "gu", "GURMUKHI": "pa", "ORIYA": "or",
    "CJK": "zh cmn yue", "CJK HIRAGANA KATAKANA": "ja",
    "HANGUL": "ko", "THAI": "th", "ETHIOPIC": "am",
    "ARMENIAN": "hy", "MYANMAR": "my", "GEORGIAN": "ka", "GREEK": "el",
    "HEBREW": "he yi", "KHMER": "km", "LAO": "lo", "SINHALA": "si",
    "TIBETAN": "bo", "OL_CHIKI": "sat", "MEETEI_MAYEK": "mni",
}
SCRIPTS = {code: tuple(s.replace("_", " ") for s in scripts.split())
           for scripts, codes in SCRIPT_GROUPS.items() for code in codes.split()}


def code_for(target):
    from pipeline import TARGET_NAMES
    return next((code for code, name in TARGET_NAMES.items()
                 if name.casefold() == target.casefold()), target.split("-")[0])


def letter_allowed(char, scripts):
    name = unicodedata.name(char, "")
    # Unicode names for Japanese prolonged-sound/iteration letters are script
    # specific. Combining accents, digits and punctuation are neutral.
    if name in {"MODIFIER LETTER APOSTROPHE", "MODIFIER LETTER TURNED COMMA"}:
        return True
    if "CJK" in scripts and name.startswith("IDEOGRAPHIC "):
        return True
    return any(name.startswith(script + " ") or name.startswith(script + "-")
               for script in scripts)


def score(text, target):
    scripts = SCRIPTS.get(code_for(target))
    letters = [c for c in text if c.isalpha()]
    if not scripts or not letters:
        return 1.0
    return sum(letter_allowed(c, scripts) for c in letters) / len(letters)


def validate(text, target):
    if score(text, target) < 1:
        raise ValueError("target script mismatch")


def instruction(target):
    scripts = SCRIPTS.get(code_for(target))
    if not scripts:
        return ""
    return ("Write every translated line consistently in " + "/".join(scripts) +
            " script for " + target + ". Transliterate names and loanwords into that "
            "orthography; do not switch to romanization or another language. "
            "Digits, punctuation and neutral symbols may be preserved. "
            "Script correctness never permits changing or omitting meaning. ")
