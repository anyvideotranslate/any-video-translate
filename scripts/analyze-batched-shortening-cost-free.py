"""Saved-request replay/tokenization only; no inference or voice-generation calls.

Temporary offline tooling: PYTHONPATH=/tmp/avt-cost-tools
TIKTOKEN_CACHE_DIR=/tmp/avt-token-cache .pythonlibs/bin/python3.12 <this script>
"""
from collections import defaultdict
from copy import deepcopy
import json
from pathlib import Path
import socket
import statistics
import sys
import tiktoken

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/batched-mini-cost-free"
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from translation_v2_client import dubbing_system, GROUP_SYSTEM, DUBBING_GROUP_SCHEMA
from translation_v2_shortening import SYSTEM, GROUP_SCHEMA, BATCH_SIZE, validate_entry
from pipeline import Utterance, TranslationError


def read(path):
    return json.loads((ROOT / path).read_text())


def main():
    encoding = tiktoken.encoding_for_model("gpt-6.1-terra")
    # Encoding vocabulary may be downloaded from a public file before this
    # point; thereafter no network, model, speech or exchange-rate request.
    def denied(*args, **kwargs):
        raise AssertionError("No network in saved-request cost replay")
    socket.socket.connect = denied
    socket.create_connection = denied
    count = lambda text: len(encoding.encode(text, disallowed_special=()))
    compact = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    d = read("generated-artifacts/dubbing-cache-213/evidence.json")
    old = read("generated-artifacts/dubbing-fixed-window-213/evidence.json")
    ml = read("generated-artifacts/translation-reviews/interview-ml-voice-fixes/evidence.json")
    measurements = read("generated-artifacts/saved-audio-timing-analysis/measurements.json")
    records = [r for r in d["requests"] if r["kind"] == "openai"]
    initial = [r for r in records if r["purpose"] == "group_translation"]
    rewrites = [r for r in records if r["purpose"] == "timing_shortening"]
    # Infer rendered API/schema overhead from every ACTUAL usage response, not
    # a guessed static-prefix size. This calibration is constant in this run.
    offsets = [r["usage"]["prompt_tokens"] -
               sum(count(m["content"]) for m in r["request_body"]["messages"]) -
               count(compact(r["request_body"]["response_format"]["json_schema"]["schema"]))
               for r in records]
    assert len(set(offsets)) == 1
    offset = offsets[0]
    output_offset = statistics.median(r["usage"]["completion_tokens"] -
                                     count(r["response_content"]) for r in records)
    initial_input = initial_output = 0
    for record in initial:
        payload = json.loads(record["request_body"]["messages"][1]["content"])
        payload.pop("operation", None)
        initial_input += (count(dubbing_system(GROUP_SYSTEM)) + count(compact(payload)) +
                          count(compact(DUBBING_GROUP_SCHEMA)) + offset)
        initial_output += record["usage"]["completion_tokens"]
    shared_initial = sum(r["usage"]["prompt_tokens"] for r in initial)
    shared_initial_cached = sum(r["usage"]["prompt_tokens_details"]["cached_tokens"] for r in initial)
    cost4 = lambda inputs, outputs, cached=0: (inputs-cached)*2e-6+cached*.5e-6+outputs*8e-6
    compact_initial_usd = cost4(initial_input, initial_output)
    shared_initial_usd = cost4(shared_initial, initial_output, shared_initial_cached)
    assert compact_initial_usd < shared_initial_usd
    indices = {row["line_id"]: i for i, row in enumerate(d["transcript"])}
    occurrences = defaultdict(int)
    groups = defaultdict(list)
    replay_accepted = replay_rejected = 0
    for record in sorted(rewrites, key=lambda r: r["start"]):
        payload = json.loads(record["request_body"]["messages"][1]["content"])
        target = {**payload["target_lines"][0],
                  "previous_translation": payload["previous_translation"],
                  "maximum_words": payload["maximum_words"],
                  "maximum_natural_spoken_seconds": payload["maximum_natural_spoken_seconds"]}
        index = indices[target["id"]]
        round_number = occurrences[index]
        occurrences[index] += 1
        result = json.loads(record["response_content"])["translations"][0]
        result.pop("short_translation", None)
        source = d["transcript"][index]
        try:
            validate_entry(Utterance(source["start"], source["end"], source["original"]),
                           target, result, "ta")
            replay_accepted += 1
        except TranslationError:
            replay_rejected += 1
        groups[(index // BATCH_SIZE, round_number)].append((index, target, result))
    mini_input = mini_output = 0
    group_sizes = []
    for rows in groups.values():
        rows.sort(key=lambda row: row[0])
        payload = {"target_language": "Tamil", "target_lines": [row[1] for row in rows]}
        output = {"translations": [row[2] for row in rows]}
        mini_input += count(SYSTEM)+count(compact(payload))+count(compact(GROUP_SCHEMA))+offset
        mini_output += count(compact(output))+output_offset
        group_sizes.append(len(rows))
    mini_usd = mini_input*.4e-6+mini_output*1.6e-6
    # Identical candidates, rounds and speech workload: do not assume mini
    # quality, fewer voice retries, warm caches or a faster processing time.
    fixed = d["cost"]["gemini_audio_usd"]+d["cost"]["gemini_text_usd_estimated"]+d["cost"]["asr_usd_estimated"]
    total = compact_initial_usd+mini_usd+fixed
    minutes = d["source_seconds"]/60
    translation_density = compact_initial_usd/minutes
    mini_density = mini_usd/minutes
    asr_density = d["cost"]["asr_usd_estimated"]/minutes
    ml_minutes = ml["source_duration_seconds"]/60
    ml_raw = sum(m["seconds"] for m in measurements if m["language"] == "ml")
    ml_final_tokens = sum(count(r["text"]) for r in ml["transcript"])/ml_minutes
    ta_final_tokens = sum(count(r["text"]) for r in d["transcript"])/minutes
    # Final-native-script token density is only a proxy for initial-output
    # differences; immutable IDs and English source prefixes do not scale.
    ml_output_factor = max(1, ml_final_tokens/ta_final_tokens)
    ml_gpt_density = (initial_input*2e-6/minutes +
                      initial_output*8e-6/minutes*ml_output_factor + mini_density*ml_output_factor)
    ml_total = ml_gpt_density+ml_raw/ml_minutes*.00025+.001+asr_density
    hindi_range = [translation_density+mini_density+.015+asr_density+.001,
                   (translation_density+mini_density)*1.2+.045+asr_density+.001]
    rupees_per_dollar = 90  # Explicit illustrative FX, NOT a fetched current rate.
    source_chars = sum(len(row["original"]) for row in d["transcript"])/minutes
    sarvam = {}
    for language, rows, source_minutes, synthesis_chars, rewrite_density in (
        ("Tamil", d["transcript"], minutes,
         sum(len(r["input_text"]) for r in d["requests"] if r["kind"] == "gemini_tts"), mini_density),
        ("Malayalam", ml["transcript"], ml_minutes,
         sum(len(m["text"]) for m in measurements if m["language"] == "ml"), mini_density*ml_output_factor),
    ):
        source = sum(len(row["original"]) for row in rows)/source_minutes
        final = sum(len(row["text"]) for row in rows)/source_minutes
        generated = synthesis_chars/source_minutes
        extras = (asr_density+rewrite_density)*rupees_per_dollar
        low = source*.002+final*.003+extras
        high = source*.002+generated*.003+extras
        sarvam[language] = {"rupees_per_source_minute": [low, high],
            "usd_at_illustrative_fx": [low/rupees_per_dollar, high/rupees_per_dollar],
            "source_chars_per_minute": source, "final_chars_per_minute": final,
            "all_saved_generated_chars_per_minute": generated,
            "assumption": "Lower=one final voice per line, optimistic; upper=current saved candidate/retry character workload. Sarvam-specific voices/translation may differ."}
    hindi_sarvam = [source_chars*.002+800*.003+(asr_density+mini_density)*rupees_per_dollar,
                    source_chars*.002+1400*3*.003+(asr_density+mini_density*1.2)*rupees_per_dollar]
    sarvam["Hindi"] = {"rupees_per_source_minute": hindi_sarvam,
                       "usd_at_illustrative_fx": [x/rupees_per_dollar for x in hindi_sarvam],
                       "assumption": "Unmeasured current Hindi: 800–1400 final native-script characters/minute and 1–3 synthesis passes; Tamil source-character density."}
    report = {"network_inference_calls": 0, "voice_generation_calls": 0,
              "encoder": encoding.name, "calibrated_input_offset": offset,
              "initial_prompt_comparison_same_saved_payloads_and_outputs": {
                  "compact_input_tokens": initial_input, "shared_input_tokens": shared_initial,
                  "shared_cached_tokens_observed": shared_initial_cached,
                  "identical_output_tokens": initial_output,
                  "compact_zero_cache_usd": compact_initial_usd,
                  "shared_observed_cache_usd": shared_initial_usd,
                  "shared_zero_cache_usd": cost4(shared_initial, initial_output),
                  "chosen": "compact; cheaper even with zero compact cache hits"},
              "rewrites_same_saved_candidates": {
                  "old_individual_requests": len(rewrites), "projected_group_requests": len(groups),
                  "group_sizes": group_sizes, "mini_input_tokens": mini_input,
                  "mini_output_tokens": mini_output, "mini_zero_cache_usd": mini_usd,
                  "replayed_candidates_accepted": replay_accepted,
                  "replayed_candidates_rejected": replay_rejected,
                  "note": "Index-window grouping replay, not actual mini responses. Chunk boundaries and candidates can differ live."},
              "matched_tamil_projection": {
                  "source_seconds": d["source_seconds"], "initial_gpt41_usd": compact_initial_usd,
                  "grouped_mini_usd": mini_usd, "unchanged_speech_and_asr_usd": fixed,
                  "total_usd": total, "usd_per_source_minute": total/minutes,
                  "versus_shared_run_saving_percent": (1-total/d["cost"]["estimated_provider_usd"])*100,
                  "versus_original_smaller_run_saving_percent": (1-total/old["cost"]["estimated_provider_usd"])*100},
              "gemini_voices_estimates_usd_per_source_minute": {
                  "Tamil": [total/minutes, total/minutes*1.2],
                  "Malayalam": [ml_total*.9, ml_total*1.15],
                  "Hindi": hindi_range},
              "sarvam_translate_and_bulbul_v3": sarvam,
              "prices": {"gpt41_usd_per_million_input_cached_output": [2,.5,8],
                         "gpt41_mini_usd_per_million_input_cached_output": [.4,.1,1.6],
                         "sarvam_translate_rupees_per_10000_characters": 20,
                         "bulbul_v3_rupees_per_10000_characters": 30,
                         "gemini_flash_tts_usd_per_million_text_audio": [.5,10],
                         "gemini_audio_tokens_per_second":25,
                         "illustrative_inr_per_usd": rupees_per_dollar},
              "sources": ["https://developers.openai.com/api/docs/pricing",
                          "https://openai.com/index/gpt-4-1",
                          "https://docs.sarvam.ai/api/pricing",
                          "https://www.sarvam.ai/api-pricing",
                          "https://ai.google.dev/gemini-api/docs/pricing"],
              "limitations": [
                  "All post-change totals are forecasts, not a paid benchmark or invoice.",
                  "Zero cache assumed for selected prompts and mini requests.",
                  "Generated speech spend unchanged in matched Tamil projection; no assumed eliminated quality retries.",
                  "Malayalam uses observed saved voices and native-script token-density proxy, not a matched new pipeline.",
                  "Planning bands are sensitivity assumptions, not statistical confidence intervals or guaranteed ceilings: Tamil +20%, Malayalam -10%/+15%, Hindi +20% GPT workload and 1–3 TTS minutes.",
                  "Hindi current full-pipeline workload unmeasured; conditional ranges only.",
                  "Sarvam scenario replaces initial translation plus voices only; retains current ASR and grouped mini repairs.",
                  "Sarvam character accounting assumes Python Unicode code points of submitted source/TTS strings.",
                  "Sarvam scenario is NOT implemented/activated; it cannot request GPT-style initial backup wording or timing/adjacent speaker context automatically.",
                  "Sarvam may need a context/gender/meaning-aware adapter and real listening checks; numeric checks alone do not prove meaning.",
                  "FX is illustrative ₹90/USD; INR unit prices are official, FX is not a current quote.",
                  "Taxes, hosting, storage, egress, payment fees and commercial licensing terms excluded.",
                  "No new provider test or publication." ]}
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT/"analysis.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
