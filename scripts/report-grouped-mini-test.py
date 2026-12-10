"""Read-only paid-evidence reporting; no network, inference or retry."""
from collections import Counter
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/grouped-mini-213"


def main():
    evidence = json.loads((OUT / "evidence.json").read_text())
    assert evidence["paid_runs"] == 1 and evidence["status"] == "completed"
    short = [(i + 1, row) for i, row in enumerate(evidence["transcript"])
             if row["text"] != row["steps"]["translation"]["normal_translation"]]
    types = Counter("GPT-4.1 upfront backup" if row["steps"]["translation"].get("short_version_used")
                    else "GPT-4.1 mini" for _, row in short)
    # Preserve raw evidence. Correct only the separate report's old harness rate
    # for the actual configured whisper-large-v3 language detector: $0.111/hour,
    # not the Turbo model's $0.04/hour. No provider request is repeated.
    cost = dict(evidence["cost"])
    cost["asr_usd_estimated"] = evidence["source_seconds"] / 60 * .0043 + 60 / 3600 * .111
    cost["reported_test_provider_usd"] = (
        cost["openai_usd"] + cost["gemini_audio_usd"] +
        cost["gemini_text_usd_estimated"] + cost["asr_usd_estimated"])
    cost["usd_per_source_minute"] = cost["reported_test_provider_usd"] / (evidence["source_seconds"] / 60)
    examples = []
    for number in [1, 3, 9, 13, 18, 26, 47, 52, 54, 64]:
        row = evidence["transcript"][number - 1]
        translation = row["steps"]["translation"]
        examples.append({
            "line": number, "source": row["original"],
            "original_translation": translation["normal_translation"],
            "final_translation": row["text"],
            "shortening_origin": "GPT-4.1 upfront backup" if translation.get("short_version_used") else "GPT-4.1 mini"})
    summary = {
        "paid_runs": 1, "status": evidence["status"],
        "source_seconds": evidence["source_seconds"],
        "processing_seconds": evidence["processing_seconds"],
        "output_seconds": evidence["output_seconds"],
        "completed_lines": evidence["completed_lines"], "shortened_final_lines": len(short),
        "shortening_origin_counts": dict(types), "cost": cost,
        "grouped_mini_requests": sum(r.get("model") == "gpt-6-luna" for r in evidence["requests"]),
        "initial_gpt41_requests": sum(r.get("model") == "gpt-6.1-terra" for r in evidence["requests"]),
        "attempted_shortening_entries": evidence["further_rewrite_requests"],
        "voice_generations": evidence["voice_generations"], "http_429s": evidence["http_429s"],
        "examples": examples,
        "notes": [
            "Actual completed run, not a forecast. Cost is a metered list-price calculation, NOT a provider invoice.",
            "OpenAI uses returned per-model token usage; Gemini audio uses all returned voice durations.",
            "Gemini text tokens and ASR spend remain estimates; no account discounts/free credits/tax are assumed.",
            "ASR rate correction adds $0.001183333 to the raw harness total; raw evidence is preserved.",
            "41 final shortened lines comprise 36 GPT-4.1 upfront backups and 5 kept mini rewrites. Attempted mini entries are not selected-shortening counts.",
            "The previous shared-prompt run took 64.008729 seconds; this run is slower by 17.015139 seconds.",
            "Output is source+6.570578 seconds, within source+max(3s,8%). The 1.4x cap and 0.15s gaps were checked by the harness.",
            "Meaning concerns: line 18's backup drops the getting-stomped action; line 9 shifts a normative negative into an inability; line 26 drops 'really bad' intensity.",
            "Line 3 uses a questionable Tamil term for 'will' already in its original translation. Line 1's 'parents' wording also warrants review.",
            "These issues occur in upfront backups and/or initial translation as well as mini shortening. Numeric/identity checks do not prove semantic fidelity.",
            "No extra paid call, customer credit mutation, external catalog update or publication."]}
    (OUT / "report.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    lines = [
        "ONE PAID GROUPED-MINI TAMIL TEST — NOT PUBLISHED",
        f"Source: {summary['source_seconds']:.3f}s; processing: {summary['processing_seconds']:.3f}s; output: {summary['output_seconds']:.3f}s",
        f"Cost: ${cost['reported_test_provider_usd']:.6f}; ${cost['usd_per_source_minute']:.6f}/source minute",
        f"Final shortened lines: {len(short)}; origins: {dict(types)}",
        f"GPT-4.1 initial calls: {summary['initial_gpt41_requests']}; mini grouped calls: {summary['grouped_mini_requests']}",
        "\nCost breakdown: " + json.dumps(cost, indent=2),
        "\nTEN ACTUAL FINAL SHORTENINGS (five upfront backups, five kept mini rewrites)",
    ]
    for example in examples:
        lines.extend([f"\nLine {example['line']} — {example['shortening_origin']}",
                      "English source: " + example["source"],
                      "Original Tamil translation: " + example["original_translation"],
                      "Final shortened Tamil: " + example["final_translation"]])
    lines.extend(["\nNOTES", *summary["notes"]])
    (OUT / "report.txt").write_text("\n".join(lines))
    print(json.dumps({k: v for k, v in summary.items() if k != "examples"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
