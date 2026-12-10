"""Text-only baseline/after checks: no jobs, voices, media or customer billing."""
import argparse
import json
import sys
import time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--pipeline-dir", required=True)
parser.add_argument("--out", required=True)
parser.add_argument("--repeat", type=int, default=1)
args = parser.parse_args()
if not 1 <= args.repeat <= 5:
    parser.error("--repeat must be between 1 and 5")
root = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(Path(args.pipeline_dir).resolve()), str(root / "services/translation-worker")]
import httpx
import pipeline as p

source = (
    "Keep the red pillow on the bed. Put the blue bag on the chair. "
    "Then clean the room and close the door before you leave for the office."
)
cases = [
    ("natural-hindi-fragment", "the entity must also realize that",
     "उस इकाई को यह भी समझना चाहिए कि", "hi", False, False),
    ("hindi-obligation-made-optional", "You must bring your passport.",
     "अगर चाहो तो अपना पासपोर्ट ले आना।", "hi", True, False),
    ("malayalam-complete", source,
     "ചുവന്ന തലയണ കിടക്കയിൽ വെക്കൂ. നീല ബാഗ് കസേരയിൽ വെക്കൂ. പിന്നെ മുറി വൃത്തിയാക്കി ഓഫീസിലേക്ക് പോകുന്നതിന് മുമ്പ് വാതിൽ അടയ്ക്കൂ.",
     "ml", False, False),
    ("malayalam-object-and-cleanup-missing", source,
     "ചുവന്ന തുണി കിടക്കയിൽ വെക്കൂ. നീല ബാഗ് കസേരയിൽ വെക്കൂ. ഓഫീസിലേക്ക് പോകുന്നതിന് മുമ്പ് വാതിൽ അടയ്ക്കൂ.",
     "ml", True, False),
    ("invalid-review-on-faithful-dialogue", "Please close the door.",
     "Please close the door.", "en", False, True),
]
results = []
original_request = p._request
cases_per_repeat = len(cases)
for case_index, (name, original, target, language, expected_error, inject_invalid) in enumerate(cases * args.repeat):
    faults = [1 if inject_invalid else 0]
    calls = [0]
    def request(*a, **kw):
        calls[0] += 1
        schema = kw.get("json", {}).get("response_format", {}).get("json_schema", {}).get("name")
        if faults[0] and schema == "dialogue_meaning_review":
            faults[0] -= 1
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"checks":{}}'}}]},
                                  request=httpx.Request("POST", "https://provider.invalid"))
        return original_request(*a, **kw)
    p._request = request
    started = time.monotonic()
    lines = [p.TranslatedLine(target)]
    try:
        failures = p._meaning_failures([original], lines, language)
        row = {"case": name, "status": "reviewed", "expected_error": expected_error,
               "actual_error": bool(failures), "passed": bool(failures) == expected_error,
               "failures": failures, "literal_target": lines[0].literal_meaning}
    except p.TranslationError as error:
        row = {"case": name, "status": "review_unavailable", "passed": False, "error": str(error)}
    row.update(repetition=case_index // cases_per_repeat + 1, provider_calls=calls[0],
               elapsed_seconds=round(time.monotonic() - started, 2))
    results.append(row)
    path = Path(args.out)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(results, ensure_ascii=False, indent=2))
    print(name, row["status"], "PASS" if row["passed"] else "BLOCKED", flush=True)
p._request = original_request
sys.exit(0 if all(row["passed"] for row in results) else 1)
