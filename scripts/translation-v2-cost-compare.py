"""Meter the shared v2 translator against frozen ASR without customer billing."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import translation_v2 as v
from translation_v2_client import SCHEMA, SYSTEM, GROUP_SYSTEM, GROUP_SCHEMA
from translation_v2_grouped import split_groups as shared_split_groups, translate_groups

spec = importlib.util.spec_from_file_location("comparison", ROOT / "scripts/translation-v2-compare.py")
comparison = importlib.util.module_from_spec(spec)
spec.loader.exec_module(comparison)
DATA = ROOT / "generated-artifacts/translation-v2-comparison"
OUT = DATA / "metered"
CASES = [("short-1", ["en-US", "ta-IN"]), ("short-3", ["en-US", "ta-IN"]),
         ("interview", ["hi", "ml"]), ("slow-hindi", ["hi-IN"])]
RATES = {"gpt-6.1-terra": {"input": 2.0, "cached_input": 0.5, "output": 8.0},
         "gpt-6-luna": {"input": 0.4, "cached_input": 0.1, "output": 1.6}}
QUOTA_EXHAUSTED = threading.Event()
PACE_LOCK = threading.Lock()
NEXT_REQUEST_AT = 0.0


def pace(check, interval):
    global NEXT_REQUEST_AT
    with PACE_LOCK:
        now = time.monotonic()
        start = max(now, NEXT_REQUEST_AT)
        NEXT_REQUEST_AT = start + interval
    while time.monotonic() < start:
        check()
        time.sleep(max(0.0, min(.1, start-time.monotonic())))


def defer_requests(seconds):
    global NEXT_REQUEST_AT
    with PACE_LOCK:
        NEXT_REQUEST_AT = max(NEXT_REQUEST_AT, time.monotonic()+seconds)


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2))


def duration(path):
    return float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1", str(path)], text=True).strip())


class Meter:
    def __init__(self, folder):
        self.folder = folder
        self.records = []
        self.lock = threading.Lock()

    def request(self, model, payload, check, grouped=False):
        check()
        if QUOTA_EXHAUSTED.is_set():
            return {"_error": "provider_quota_exhausted"}
        pace(check, 1.0 if model == "gpt-6-luna" else 3.0)
        if QUOTA_EXHAUSTED.is_set():
            return {"_error": "provider_quota_exhausted"}
        schema = GROUP_SCHEMA if grouped else SCHEMA
        system = GROUP_SYSTEM if grouped else SYSTEM
        key = uuid.uuid4().hex
        raw = None
        code = None
        error = ""
        rate_wait = None
        rate_headers = {}
        try:
            response = p.HTTP.request(
                "POST", "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {p.OPENAI_KEY}"},
                json={"model": model, "temperature": 0.2,
                      "response_format": {"type": "json_schema", "json_schema": {
                          "name": "group_translation" if grouped else "single_line_translation",
                          "strict": True, "schema": schema}},
                      "messages": [{"role": "system", "content": system},
                                   {"role": "user", "content": json.dumps(payload, ensure_ascii=False)}]},
                timeout=90)
            code = response.status_code
            rate_headers = {k: val for k, val in response.headers.items()
                            if k.startswith("x-ratelimit-") or k == "retry-after"}
            raw = response.json()
            if code != 200:
                provider_error = raw.get("error", {})
                if (provider_error.get("type") == "insufficient_quota" or
                        provider_error.get("code") in {"insufficient_quota", "credit_balance_exhausted"}):
                    QUOTA_EXHAUSTED.set()
                    error = "provider_quota_exhausted"
                elif code == 429:
                    try:
                        rate_wait = max(1.0, float(response.headers.get("retry-after", "60")))
                    except ValueError:
                        rate_wait = 60.0
                    defer_requests(rate_wait)
            response.raise_for_status()
            choice = raw["choices"][0]
            if choice["finish_reason"] != "stop" or choice["message"].get("refusal"):
                error = "provider_refusal_or_incomplete_response"
            else:
                parsed = json.loads(choice["message"]["content"])
                if not isinstance(parsed, dict):
                    error = "invalid_response_object"
        except Exception:
            if not error:
                error = f"provider_http_{code}" if code and code >= 400 else "provider_or_json_error"
        usage = raw.get("usage") if raw else None
        record = {"request_key": key, "requested_model": model, "http_status": code,
                  "provider_model": raw.get("model") if raw else None,
                  "provider_response_id": raw.get("id") if raw else None,
                  "usage": usage, "error": error,
                  "rate_headers": rate_headers, "rate_wait_seconds": rate_wait,
                  "sent_line_ids": [x["id"] for x in payload["target_lines"]] if grouped
                                   else [payload["target_line"]["id"]]}
        # Raw provider usage is retained, not estimated from character counts.
        save(self.folder / "requests" / f"{key}.json",
             {"metadata": record, "payload": payload, "provider_response":
              {k: raw[k] for k in ("id", "model", "usage", "object", "system_fingerprint", "error")
               if k in raw} if raw else None})
        with self.lock:
            self.records.append(record)
        check()
        return {"_error": error} if error else parsed

    def totals(self, model):
        totals = {"requests": len(self.records), "input_tokens": 0,
                  "cached_input_tokens": 0, "output_tokens": 0,
                  "responses_missing_usage": 0, "http_errors_without_usage": 0}
        for r in self.records:
            usage = r["usage"]
            if usage is None:
                key = "http_errors_without_usage" if r["http_status"] != 200 else "responses_missing_usage"
                totals[key] += 1
                continue
            totals["input_tokens"] += usage["prompt_tokens"]
            totals["cached_input_tokens"] += usage.get("prompt_tokens_details", {}).get("cached_tokens", 0)
            totals["output_tokens"] += usage["completion_tokens"]
        rates = RATES[model]
        totals["calculated_api_cost_usd"] = (
            (totals["input_tokens"] - totals["cached_input_tokens"]) * rates["input"]
            + totals["cached_input_tokens"] * rates["cached_input"]
            + totals["output_tokens"] * rates["output"]) / 1_000_000
        return totals


def reason_for(line, response):
    return v.response_reason(line, response)


def split_groups(lines, minimum=3, maximum=4):
    return shared_split_groups(lines, minimum, maximum)


def grouped_translate(lines, model, meter, minimum=3, maximum=4):
    return translate_groups(lines, meter.target_language, model,
                            lambda model, payload, check: meter.request(model, payload, check, grouped=True),
                            minimum=minimum, maximum=maximum)


def main():
    global OUT
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--variants", nargs="+", choices=[
        "gpt41_single", "gpt41mini_single", "gpt41_grouped", "gpt41_grouped_6_8"],
        default=["gpt41_single", "gpt41mini_single", "gpt41_grouped"])
    parser.add_argument("--cases", nargs="+", choices=[case for case, _ in CASES],
                        default=[case for case, _ in CASES])
    args = parser.parse_args()
    OUT = args.out.resolve()
    assert OUT.is_relative_to(ROOT / "generated-artifacts"), "Use an ignored generated-artifacts directory."
    QUOTA_EXHAUSTED.clear()
    summaries = []
    all_variants = {"gpt41_single": ("gpt41_single", "gpt-6.1-terra", False),
                    "gpt41mini_single": ("gpt41mini_single", "gpt-6-luna", False),
                    "gpt41_grouped": ("gpt41_grouped", "gpt-6.1-terra", True),
                    "gpt41_grouped_6_8": ("gpt41_grouped_6_8", "gpt-6.1-terra", True)}
    variants = [all_variants[name] for name in args.variants]
    for variant, model, grouped in variants:
        for case, targets in CASES:
            if case not in args.cases:
                continue
            snapshot = json.loads((DATA / "before" / case / "stt.json").read_text())
            before = json.loads((DATA / "before" / case / "report.json").read_text())
            clip = ROOT / before["clip"]
            seconds = duration(clip)
            lines = v.rebuild_lines(comparison.timestamped_utterances(snapshot))
            for target in targets:
                folder = OUT / variant / case / target
                if (folder / "report.json").exists():
                    summaries.append(json.loads((folder / "report.json").read_text())["summary"])
                    continue
                print(f"START {variant} {case} {target} {len(lines)} source lines", flush=True)
                meter = Meter(folder)
                meter.target_language = p.TARGET_NAMES.get(target.split("-")[0], target)
                if grouped:
                    minimum, maximum = (6, 8) if variant == "gpt41_grouped_6_8" else (3, 4)
                    results = grouped_translate(lines, model, meter, minimum, maximum)
                else:
                    results = v.translate_lines(lines, meter.target_language, model, meter.request)
                costs = meter.totals(model)
                row = {"variant": variant, "model": model, "clip": case, "target": target,
                       "source_lines": len(lines), "source_video_seconds": seconds,
                       "needs_review": sum(r.status == "needs_review" for r in results.values()),
                        "accepted_lines": sum(r.status == "translated" for r in results.values()),
                        "needs_review_reasons": dict(Counter(r.reason for r in results.values()
                                                           if r.status == "needs_review")),
                       "id_mapping_shifts": sum(results[l.id].line_id != l.id for l in lines),
                       "meaning_accuracy": "not independently verified", **costs,
                       "api_cost_usd_per_source_video_minute": costs["calculated_api_cost_usd"] / (seconds/60)}
                save(folder / "report.json", {"summary": row,
                     "lines": [{"source": asdict(l), "result": asdict(results[l.id])} for l in lines],
                     "request_usage": meter.records})
                summaries.append(row)
                save(OUT / "per-case.json", summaries)
                print(f"END {variant} {case} {target}: flags={row['needs_review']} "
                      f"cost=${row['calculated_api_cost_usd']:.6f}", flush=True)
    totals = []
    for variant, model, grouped in variants:
        rows = [r for r in summaries if r["variant"] == variant]
        summed = {k: sum(r[k] for r in rows) for k in [
            "source_lines", "source_video_seconds", "needs_review", "id_mapping_shifts",
            "requests", "input_tokens", "cached_input_tokens", "output_tokens",
             "responses_missing_usage", "http_errors_without_usage", "calculated_api_cost_usd",
             "accepted_lines"]}
        reasons = Counter()
        for row in rows:
            reasons.update(row["needs_review_reasons"])
        totals.append({"variant": variant, "model": model, "grouped": grouped, **summed,
                       "needs_review_reasons": dict(reasons),
                       "all_cases_completed_without_review": summed["needs_review"] == 0,
                       "api_cost_usd_per_source_video_minute":
                           summed["calculated_api_cost_usd"] / (summed["source_video_seconds"]/60)})
    save(OUT / "summary.json", {"totals": totals, "per_case": summaries,
         "rates_usd_per_million": RATES,
         "rates_verified_date": "2026-10-10",
         "rates_source": ["https://developers.openai.com/api/docs/models/gpt-6.1-terra",
                          "https://developers.openai.com/api/docs/models/gpt-6-luna"],
         "scope": "Translation API only: measured token usage, including retries and cached-input pricing. "
                  "No STT, TTS, video processing, hosting, taxes or currency conversion. "
                  "Duration counts each clip/target translation once, not each attempt or batch.",
         "grouping": "Shared production translator: 3–4 or 6–8 adjacent targets, shorter clips/tails "
                     "may have fewer lines. Failed-ID-only retries; speaker/gender metadata on every line.",
         "gender_instruction": GROUP_SYSTEM,
         "old_run_usage": "Previous comparison did not retain usage; these are fresh metered reruns.",
         "source_hashes": {n: hashlib.sha256((ROOT / "services/translation-worker" / n).read_bytes()).hexdigest()
                           for n in ["translation_v2.py", "translation_v2_client.py"]}})
    print(json.dumps(totals, indent=2), flush=True)


if __name__ == "__main__":
    main()
