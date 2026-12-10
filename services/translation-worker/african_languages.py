"""Server-owned provider routing. Unknown provider names fail rather than silently changing providers."""
import json
from pathlib import Path

CONFIG_PATH = Path(__file__).with_name("language_providers.json")
AFRICAN_CODES = frozenset({"yo", "ha", "ig", "am"})


def base_code(code):
    return str(code or "").lower().replace("_", "-").split("-", 1)[0]


def language_config(code):
    code = base_code(code)
    if code not in AFRICAN_CODES:
        return None
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    entry = config.get(code)
    if not isinstance(entry, dict) or not entry.get("enabled"):
        raise ValueError("This African language is not available yet.")
    return entry


def credit_rate(source, target):
    if base_code(target) in AFRICAN_CODES:
        config = language_config(target)
        if not config.get("voice_enabled"):
            raise ValueError("The voice for this language is switched off.")
        return 4
    return 2 if base_code(source) in AFRICAN_CODES else 1
