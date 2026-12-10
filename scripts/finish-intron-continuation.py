"""Finish ONLY the uncompleted tail of the already-approved continuation.

No repeated TTS/STT/translation or paid review for the saved Yoruba pair.
The remaining two previously authorized languages are generated once.
"""
import importlib.util
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
spec = importlib.util.spec_from_file_location("batch", ROOT / "scripts/intron-ab-batch.py")
batch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(batch)
from comparison_media import alignment_review
from intron_comparison_provider import IntronComparison


def main():
    if "--finish-authorized-tail" not in sys.argv or os.getenv("NODE_ENV") == "production":
        raise RuntimeError("Development operator and explicit tail-stage selection required.")
    out = batch.OUT
    approved = json.loads((out / "one-approved-continuation.json").read_text())
    sources = [ROOT / "attached_assets" / filename for _, filename in batch.CLIPS]
    if approved["source_sha256"] != [hashlib.sha256(p.read_bytes()).hexdigest() for p in sources]:
        raise RuntimeError("Tail sources no longer match the approved batch.")
    summary = json.loads((out / "summary.json").read_text())
    if len(summary["cases"]) != 6 or summary["error"] != (
            "RuntimeError: Listen-back review did not cover every line; release remains blocked."):
        raise RuntimeError("Not the known review-only checkpoint; no calls made.")
    scratch = out / "24-Hours"
    prior = json.loads((scratch / "yo/evidence.json").read_text())
    for provider in ("intron", "spitch"):
        audit = prior["voices"][provider]
        if prior["shared_timing_rewrite"]:
            audit = audit["shared_retry"]
        assert any(a.get("status") == "decoded" and (scratch / "yo" / a["path"]).exists()
                   for a in audit["attempts"])
    assert all((scratch / "yo" / f"listen-back-{label}.json").exists() for label in ("A", "B"))
    assert all(not (scratch / lang / "evidence.json").exists() for lang in ("ha", "ig"))
    with open(out / "authorized-continuation-tail-claimed.json", "x") as f:
        json.dump({"created": time.time(), "same_approved_continuation": True,
                   "no_replay_of_paid_stages": True, "remaining_languages": ["ha", "ig"],
                   "yoruba_repair": "offline review of existing transcripts only"}, f)
    os.environ.update(TRANSLATION_V2_ENABLED="true", TRANSLATION_V2_MODEL="gpt-6.1-terra",
                      TRANSLATION_V2_MODE="grouped", TRANSLATION_V2_GROUP_SIZE="3-4",
                      TRANSLATION_V2_MAX_TEMPO="1.4")
    batch.p.AFRICAN_ACCESS.set(True)
    batch.p.AFRICAN_PRICE.set(4)
    client = IntronComparison(ROOT / "generated-artifacts/intron-usage/usage.sqlite")
    batch.review = alignment_review
    mapping = json.loads((out / "ADMIN-ONLY-provider-key.json").read_text())["24 Hours"]
    utterances = [batch.p.Utterance(**r) for r in json.loads((scratch / "source.json").read_text())]
    summary["prior_review_error"] = summary.pop("error")
    summary["status"] = "running"
    try:
        # Make accidental paid replay on the recovered Yoruba case impossible.
        class ExistingOnlyClient:
            usage = client.usage
            def tts(self, *args, **kwargs):
                raise RuntimeError("Refusing repeated Yoruba TTS.")
            def stt(self, *args, **kwargs):
                raise RuntimeError("Refusing repeated Yoruba STT.")
        for lang in ("yo", "ha", "ig"):
            print(f"TAIL START 24 Hours / {batch.LANGUAGES[lang]}", flush=True)
            if lang == "yo":
                with (patch.object(batch.spitch_api, "synthesize", side_effect=RuntimeError("Refusing repeated Yoruba Spitch TTS.")),
                      patch.object(batch.bridge, "prepare", side_effect=RuntimeError("Refusing repeated Yoruba translation.")),
                      patch.object(batch, "marked", side_effect=RuntimeError("Refusing repeated Yoruba tone marking."))):
                    result = batch.case(ExistingOnlyClient(), "24 Hours", sources[2],
                                        approved["source_seconds"][2], utterances, lang, mapping, scratch / lang)
            else:
                result = batch.case(client, "24 Hours", sources[2], approved["source_seconds"][2],
                                    utterances, lang, mapping, scratch / lang)
            summary["cases"].append(result)
            summary["intron_usage"] = client.usage()
            batch.save(out / "summary.json", summary)
            print(f"TAIL CASE COMPLETE 24 Hours / {batch.LANGUAGES[lang]}", flush=True)
        summary["status"] = "completed"
    except Exception as error:
        summary.update(status="failed", error=f"{type(error).__name__}: {error}")
        print("TAIL STOPPED:", summary["error"], flush=True)
    finally:
        summary["intron_usage"] = client.usage()
        batch.save(out / "summary.json", summary)
        client.client.close()
    print("TAIL FINAL", summary["status"], flush=True)
    return 0 if summary["status"] == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
