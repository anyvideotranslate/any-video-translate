"""Saved-data cost scenarios only: no model, speech or network calls."""
from collections import defaultdict
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/dubbing-cache-analysis"


def main():
    ta = json.loads((ROOT / "generated-artifacts/dubbing-fixed-window-213/evidence.json").read_text())
    ml = json.loads((ROOT / "generated-artifacts/translation-reviews/interview-ml-voice-fixes/evidence.json").read_text())
    measurements = json.loads((ROOT / "generated-artifacts/saved-audio-timing-analysis/measurements.json").read_text())
    requests = [r for r in ta["requests"] if r["kind"] == "gemini_tts"]
    memberships = defaultdict(set)
    for i, row in enumerate(ta["transcript"]):
        tr = row["steps"]["translation"]
        texts = {c["input"] for c in row["steps"]["speech"]["length_checks"]}
        texts.update([tr.get("normal_translation", ""), tr.get("short_translation", "")])
        texts.update(h.get("output", {}).get("translation", "")
                     for h in tr.get("timing_retry", {}).get("history", []))
        for text in texts:
            memberships[text].add(i)
    seen, repeats, repeat_seconds = set(), 0, 0
    for request in sorted(requests, key=lambda r: r["start"]):
        text = request["input_text"]
        if len(memberships[text]) != 1:
            continue
        key = (next(iter(memberships[text])), text)
        if key in seen:
            repeats += 1
            repeat_seconds += request["audio_seconds"]
        seen.add(key)
    total = sum(r["audio_seconds"] for r in requests)
    final = sum(r["steps"]["speech"]["length_checks"][-1]["attempts"][-1]["seconds"]
                for r in ta["transcript"])
    minutes = ta["source_seconds"] / 60
    # Cache hits are not guaranteed. Useful static guidance plus the common
    # schema should exceed 1024 tokens. This remains a scenario, not usage.
    scenarios = []
    for share in (0, .60, .85):
        static = 1200
        calls = sum(r["kind"] == "openai" for r in ta["requests"])
        inputs = calls * (static + 200)
        cached = static * max(0, calls - 5) * share
        gpt = (inputs - cached) * 2e-6 + cached * .5e-6 + ta["cost"]["openai_actual_tokens"]["output"] * 8e-6
        scenarios.append({"cache_hit_share_after_first_five": share,
                          "gpt_usd_per_source_minute": gpt / minutes,
                          "tamil_total_usd_per_minute": (
                              gpt + (total - repeat_seconds) * .00025 +
                              ta["cost"]["gemini_text_usd_estimated"] +
                              ta["cost"]["asr_usd_estimated"]) / minutes})
    ml_raw = sum(m["seconds"] for m in measurements if m["language"] == "ml")
    hi_raw = sum(m["seconds"] for m in measurements if m["language"] == "hi")
    ml_minutes = ml["source_duration_seconds"] / 60
    gpt_range = [scenarios[-1]["gpt_usd_per_source_minute"], scenarios[1]["gpt_usd_per_source_minute"]]
    ml_range = [x + ml_raw / ml_minutes * .00025 + .0053 for x in gpt_range]
    # Hindi only has legacy, partial/narration samples, not a matched current
    # full pipeline. Use explicitly conditional audio-workload bounds instead.
    hi_range = [gpt_range[0] + .015 * 1 + .0053,
                gpt_range[1] + .015 * 3 + .0053]
    report = {
        "network_calls": 0, "baseline_tamil_usd_per_source_minute": ta["cost"]["estimated_provider_usd"] / minutes,
        "tamil_audio": {"all_generated_seconds": total, "final_accepted_raw_seconds": final,
                        "non_final_seconds": total - final, "potential_exact_repeats": repeats,
                        "potential_repeat_seconds": repeat_seconds,
                        "potential_repeat_audio_saving_usd": repeat_seconds * .00025,
                        "note": "Same-line attribution only. Upper potential; runtime reuses only unflagged "
                                "checked voices. Discarded audio is not all safely avoidable."},
        "cache_assumptions": {"shared_static_prefix_tokens": 1200, "average_dynamic_tokens": 200,
                              "first_cold_calls": 5, "outputs_unchanged": True,
                              "note": "Token counts/hit shares are scenarios, not tokenizer or provider measurements. "
                                      "Actual single-run cached_tokens will be reported."},
        "cache_scenarios": scenarios,
        "estimated_after_usd_per_source_minute": {
            "Tamil": [scenarios[-1]["tamil_total_usd_per_minute"], scenarios[1]["tamil_total_usd_per_minute"]],
            "Malayalam": ml_range, "Hindi": hi_range},
        "malayalam_evidence": {"source_seconds": ml["source_duration_seconds"], "raw_saved_audio_seconds": ml_raw,
                               "note": "Observed audio workload, but GPT workload/caching borrowed from Tamil; not a "
                                       "matched before/after full cost benchmark."},
        "hindi_evidence": {"legacy_raw_seconds": hi_raw,
                          "note": "Low-confidence proxy: assumed 1–3 generated speech minutes per source minute "
                                  "and Tamil-like GPT work. No measured current full-pipeline Hindi estimate."},
        "quality": "Do not remove duration retries or blindly replace rejected voices. Exact-text reuse retains "
                   "speaker/gender/language and quality audit. Context dialogue remains intact.",
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "analysis.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
