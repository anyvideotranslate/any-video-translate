"""Retained courtroom evidence only: forbid every network/provider call."""
import json
import os
from pathlib import Path
import sys
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"services/translation-worker"))
import pipeline as p
import voice_gender as v
from translation_v2 import rebuild_lines

BASE = ROOT/"generated-artifacts/gender-finishing-diagnosis-2026-10-12"
OUT = ROOT/"generated-artifacts/final-turn-speed-review"

def main():
    OUT.mkdir(exist_ok=True)
    os.environ["TRANSLATION_V2_ENABLED"] = "true"
    data = json.loads((BASE/"paid-stt.json").read_text())
    utterances = p._merge_short([
        p.Utterance(u["start"], u["end"], u["transcript"], str(u.get("speaker", 0)),
                    stt_provider="deepgram/nova-2", words=u.get("words") or [])
        for u in data["utterances"]])
    before = [(s.start, s.end, s.text) for s in rebuild_lines(utterances)]
    v.initialize()
    started = time.monotonic()
    with patch.object(p.HTTP, "request", side_effect=AssertionError("Provider calls forbidden")):
        p._assign_genders(BASE/"original-speech.wav", utterances)
    seconds = time.monotonic()-started
    voiced = rebuild_lines(utterances)
    conserved = before == [(s.start, s.end, s.text) for s in voiced]
    identical = [(u.start,u.end,u.text,u.speaker,u.gender) for u in utterances] == [
        (s.start,s.end,s.text,s.speaker,s.gender) for s in voiced]
    groups = {u.gender_evidence["source_speaker"]: {
        k: u.gender_evidence.get(k) for k in (
            "majority_gender", "mixed", "sample_seconds", "sampled_distinct_lines",
            "sample_confidence", "fallback", "budget_met", "analysis_seconds")
    } for u in utterances}
    result = {"seconds":seconds, "groups":groups, "voiced_lines_identical":identical,
              "source_conserved":conserved, "paid_calls":0,
              "lines":[{"start":u.start,"end":u.end,"speaker":u.speaker,"text":u.text,
                        "gender":u.gender,"evidence":u.gender_evidence} for u in utterances]}
    (OUT/"courtroom-local.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps({k:val for k,val in result.items() if k != "lines"}, indent=2))
    assert conserved and identical
    assert seconds <= 3, "Three-second gender gate failed: do not run paid verification."
    assert all(not g["fallback"] for g in groups.values()), "Unexpected classifier fallback."
    assert {key:g["majority_gender"] for key,g in groups.items()} == {"0":"female","1":"male","2":"male"}

if __name__ == "__main__":
    main()
