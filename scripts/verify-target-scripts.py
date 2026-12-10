"""Real-provider text checks using retained Indian recording transcripts, no jobs/billing."""
import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from translation_v2 import SourceLine, configured_model
from translation_v2_grouped import translate_groups
from translation_v2_client import request_group
from pipeline import TARGET_NAMES

parser = argparse.ArgumentParser()
parser.add_argument("phase", choices=("before", "after"))
args = parser.parse_args()
root = ROOT / "generated-artifacts/script-consistency"
dest = root / args.phase
dest.mkdir(parents=True, exist_ok=True)
inputs = {}
for source in ("kn", "te", "ta", "hi"):
    path = ROOT / f"generated-artifacts/indian-preview-fix/after/{source}-as-IN-subtitles/result.json"
    rows = json.loads(path.read_text())["transcript"][:2]
    inputs[source] = [SourceLine(f"{source}-{i}", row["start"], row["end"], row["original"],
                                str(row["speaker"]), row.get("gender", "unknown"),
                                "retained-recording", "punctuation") for i, row in enumerate(rows)]
manifest = {"model": configured_model(), "sources": {k: [vars(x) for x in v] for k, v in inputs.items()},
            "worker_hashes": {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in (ROOT / "services/translation-worker").glob("translation*py")},
            "scope": "Text translation and script, not listening or independent meaning approval"}
(dest / "inputs.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
for source, lines in inputs.items():
    for target in ("ks", "sd", "mni", "sat", "sa", "doi", "as", "bn", "hi", "en", "ml"):
        path = dest / f"{source}-{target}.json"
        if path.exists():
            continue
        started = time.monotonic()
        try:
            results = translate_groups(lines, TARGET_NAMES[target], configured_model(), request_group)
            result = {"passed": True, "results": [vars(x) for x in results.values()]}
        except Exception as error:
            result = {"passed": False, "error_type": type(error).__name__}
        result.update(source=source, target=target, elapsed_sec=round(time.monotonic()-started, 3))
        path.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        print(args.phase, source, target, result["passed"], flush=True)
