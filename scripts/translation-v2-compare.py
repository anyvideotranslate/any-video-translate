"""Run v2 against frozen baseline ASR, without TTS, customer billing or storage."""
from dataclasses import asdict
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import translation_v2 as v
from translation_v2_client import request_line

OUT = ROOT / "generated-artifacts/translation-v2-comparison"


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2))


def timestamped_utterances(snapshot):
    """Attach captured genuine provider words, without another STT request."""
    words = []
    for payload in snapshot["responses"]:
        for u in payload.get("results", {}).get("utterances", []) or []:
            words.extend(u.get("words") or [])
        for s in payload.get("segments", []) or []:
            words.extend(s.get("words") or [])
    out = []
    for original in snapshot["utterances"]:
        selected = [w for w in words if float(w["start"]) >= original["start"] - .01
                    and float(w["end"]) <= original["end"] + .01]
        out.append(SimpleNamespace(**{**original, "words": selected or original.get("words", [])}))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", default="after", choices=["after", "final", "verified"])
    phase = parser.parse_args().phase
    cases = [("short-1", ["en-US", "ta-IN"]), ("short-3", ["en-US", "ta-IN"]),
             ("interview", ["hi", "ml"]), ("slow-hindi", ["hi-IN"])]
    model_blockers = {}
    summary = []
    hashes = {name: hashlib.sha256((ROOT / "services/translation-worker" / name).read_bytes()).hexdigest()
              for name in ("translation_v2.py", "translation_v2_client.py")}
    for case, targets in cases:
        source = OUT / "before" / case / "stt.json"
        deadline = time.monotonic() + 1800
        while not source.exists() and time.monotonic() < deadline:
            time.sleep(2)
        if not source.exists():
            summary.append({"clip": case, "status": "blocked_missing_baseline_stt"})
            continue
        snapshot = json.loads(source.read_text())
        lines = v.rebuild_lines(timestamped_utterances(snapshot))
        for target in targets:
            for model in v.MODELS:
                destination = OUT / phase / case / target / (model + ".json")
                if destination.exists():
                    raise SystemExit("Refusing to overwrite a comparison result")
                print(f"V2 START {case} -> {target} {model}: {len(lines)} lines", flush=True)
                def request(selected_model, payload, check):
                    if selected_model in model_blockers:
                        return {"_error": model_blockers[selected_model]}
                    response = request_line(selected_model, payload, check)
                    error = response.get("_error", "")
                    if error in {"provider_http_401", "provider_http_403", "provider_http_404",
                                 "provider_auth_unavailable"}:
                        model_blockers[selected_model] = error
                    return response
                results = v.translate_lines(lines, p.TARGET_NAMES.get(target.split("-")[0], target),
                                            model, request)
                flagged = sum(r.status == "needs_review" for r in results.values())
                # ID placement is objectively measurable; semantic errors need
                # separate examination, not an invented automatic "zero" verdict.
                shifted = sum(results[l.id].line_id != l.id for l in lines)
                report = {"clip": case, "target": target, "model": model,
                          "source_lines": len(lines), "id_mapping_shifts": shifted,
                          "semantic_shifted_lines": "not independently verified",
                          "needs_review": flagged, "omissions": "not independently verified",
                          "expected_length_basis": "non-whitespace Unicode characters; ratio=1.0",
                          "source_hashes": hashes, "voice_generation": "not invoked",
                          "lines": [{"source": asdict(l), "result": asdict(results[l.id])} for l in lines]}
                save(destination, report)
                summary.append({k: value for k,value in report.items() if k != "lines"})
                save(OUT / phase / "summary.json", summary)
                print(f"V2 END {case} -> {target} {model}: flagged={flagged} id_shifts={shifted}", flush=True)
    save(OUT / phase / "summary.json", summary)


if __name__ == "__main__":
    main()
