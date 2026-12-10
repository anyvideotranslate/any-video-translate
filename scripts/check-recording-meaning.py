"""Recheck a frozen recording transcript without ASR, speech or customer jobs."""
import argparse
import json
import sys
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--report", required=True)
parser.add_argument("--out", required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "services/translation-worker"))
import pipeline as p

baseline = json.loads(Path(args.report).read_text())
rows = baseline.get("transcript", [])
if not rows or any(not isinstance(row.get("original"), str) or not row["original"].strip() for row in rows):
    parser.error("A completed frozen transcript with original dialogue is required.")
language = baseline["target"]
source_language = baseline.get("detected_source")
if not isinstance(source_language, str) or not source_language:
    parser.error("The frozen report must record its detected source language.")
started = time.monotonic()
notes, details = [], []
try:
    translated = p.translate_texts(
        [row["original"] for row in rows], language, source_language,
        available_seconds=[row["end"] - row["start"] for row in rows],
        delivery_notes=notes, step_details=details,
    )
    result = {"status": "passed", "target": language, "entry_count": len(rows),
              "source_report": args.report, "speech_generated": False,
              "transcript": [{"original": row["original"], "text": text,
                              "delivery_note": note, "steps": step}
                             for row, text, note, step in zip(rows, translated, notes, details)]}
except p.TranslationError as error:
    result = {"status": "failed", "target": language, "entry_count": len(rows),
              "source_report": args.report, "speech_generated": False, "error": str(error),
              "private_review_diagnostics": getattr(error, "review_diagnostics", None),
              "private_translation_issue": getattr(error, "translation_issue", None)}
result["elapsed_seconds"] = round(time.monotonic() - started, 2)
path = Path(args.out)
path.parent.mkdir(parents=True, exist_ok=True)
path.write_text(json.dumps(result, ensure_ascii=False, indent=2))
print(language, result["status"], result["entry_count"], "entries", flush=True)
sys.exit(0 if result["status"] == "passed" else 1)
