"""Phase 0 speed benchmark: parallel groups for gpt-6.1-terra, OpenAI priority tier, and gemini-3.8-flash."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import pathlib
import ssl
import sys
import time
import httpx

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
sys.path.insert(0, str(ROOT / "scripts"))

import pipeline as p
from google_auth import gemini_headers
from target_scripts import instruction as script_instruction
from translation_v2_client import GROUP_SCHEMA, GROUP_SYSTEM, _vertex_schema
from translation_v2_protocol import restore_response, wire_request

OUT = ROOT / "generated-artifacts/phase0-model-comparison"
SPEED_OUT = OUT / "speed-benchmark.json"

# Reuse load_clips and vertex_safe_schema from phase0-model-comparison
import importlib.util
spec = importlib.util.spec_from_file_location("p0", ROOT / "scripts/phase0-model-comparison.py")
p0 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p0)

CLIPS = p0.load_clips()
CLIP_KEYS = ["mel_hi", "speech_ml", "finance_ar", "courtroom_hi"]


def make_client():
    return httpx.Client(
        verify=ssl.create_default_context(),
        timeout=90,
        limits=httpx.Limits(max_connections=20, max_keepalive_connections=20),
    )


def call_one_group(client, model, system, wire, num_schema, service_tier=None, vertex_location="global"):
    user_text = json.dumps(wire, ensure_ascii=False, separators=(",", ":"))
    t0 = time.monotonic()
    rec = {"model": model, "ok": False, "retries": 0, "service_tier_requested": service_tier}
    for attempt in range(2):
        try:
            if model.startswith("gemini-"):
                headers = gemini_headers(client, lambda: None)
                project = headers["X-Goog-User-Project"]
                host = "aiplatform.googleapis.com" if vertex_location == "global" else f"{vertex_location}-aiplatform.googleapis.com"
                url = (
                    f"https://{host}/v1/projects/{project}/locations/{vertex_location}/"
                    f"publishers/google/models/{model}:generateContent"
                )
                body = {
                    "systemInstruction": {"parts": [{"text": system}]},
                    "contents": [{"role": "user", "parts": [{"text": user_text}]}],
                    "generationConfig": {
                        "temperature": 0.2,
                        "responseMimeType": "application/json",
                        "responseSchema": p0.vertex_safe_schema(num_schema),
                        "thinkingConfig": {"thinkingBudget": 0},
                    },
                }
                resp = client.post(url, headers=headers, json=body, timeout=90)
                rec["http_status"] = resp.status_code
                if resp.status_code == 429 and attempt == 0:
                    rec["retries"] += 1
                    rec["hit_429"] = True
                    time.sleep(3)
                    continue
                if not resp.is_success:
                    rec["error"] = f"http_{resp.status_code}: {resp.text[:250]}"
                    break
                data = resp.json()
                um = data.get("usageMetadata", {})
                rec["usage"] = {
                    "input_tokens": um.get("promptTokenCount", 0),
                    "cached_tokens": um.get("cachedContentTokenCount", 0),
                    "output_tokens": um.get("candidatesTokenCount", 0),
                }
                rec["cost_usd"] = round(p0.token_cost(model, rec["usage"]), 6)
                rec["ok"] = True
                break
            else:
                body = {
                    "model": model,
                    "max_completion_tokens": 8192,
                    "response_format": {
                        "type": "json_schema",
                        "json_schema": {"name": "group_translation", "strict": True, "schema": num_schema},
                    },
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user_text},
                    ],
                }
                if model.startswith("gpt-6"):
                    body["reasoning_effort"] = "none"
                    body["temperature"] = 0.2
                else:
                    body["temperature"] = 0.2
                if service_tier:
                    body["service_tier"] = service_tier

                resp = client.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {p.OPENAI_KEY}"},
                    json=body,
                    timeout=90,
                )
                rec["http_status"] = resp.status_code
                if resp.status_code == 429 and attempt == 0:
                    rec["retries"] += 1
                    rec["hit_429"] = True
                    time.sleep(2)
                    continue
                if not resp.is_success:
                    rec["error"] = f"http_{resp.status_code}: {resp.text[:250]}"
                    break
                data = resp.json()
                rec["service_tier_returned"] = data.get("service_tier")
                u = data.get("usage", {})
                rec["usage"] = {
                    "input_tokens": u.get("prompt_tokens", 0),
                    "cached_tokens": (u.get("prompt_tokens_details") or {}).get("cached_tokens", 0),
                    "output_tokens": u.get("completion_tokens", 0),
                }
                rec["cost_usd"] = round(p0.token_cost(model, rec["usage"]), 6)
                rec["ok"] = True
                break
        except Exception as exc:
            rec["error"] = f"{type(exc).__name__}: {str(exc)[:250]}"
            break
    rec["elapsed_s"] = round(time.monotonic() - t0, 3)
    return rec


def run_clip_parallel(client, clip_key, model, batch_size=8, max_workers=8, service_tier=None, vertex_location="global"):
    clip = CLIPS[clip_key]
    lines = clip["lines"]
    system = GROUP_SYSTEM + " " + script_instruction(clip["target_name"])
    groups = []
    for start in range(0, len(lines), batch_size):
        batch = lines[start : start + batch_size]
        ctx_before = [
            {"speaker": l["speaker"], "detected_gender": l["gender"], "text": l["text"]}
            for l in lines[max(0, start - 2) : start]
        ]
        ctx_after = [
            {"speaker": l["speaker"], "detected_gender": l["gender"], "text": l["text"]}
            for l in lines[start + batch_size : start + batch_size + 2]
        ]
        payload = {
            "target_language": clip["target_name"],
            "context_before": ctx_before,
            "target_lines": [
                {
                    "id": l["id"],
                    "speaker": l["speaker"],
                    "detected_gender": l["gender"],
                    "source_first_words": p0.first_four_words(l["text"]),
                    "text": l["text"],
                }
                for l in batch
            ],
            "context_after": ctx_after,
        }
        wire, num_schema, _ = wire_request(payload, GROUP_SCHEMA)
        groups.append((start, wire, num_schema))

    t0 = time.monotonic()
    group_results = []
    with ThreadPoolExecutor(max_workers=min(max_workers, max(1, len(groups)))) as pool:
        futs = {
            pool.submit(call_one_group, client, model, system, wire, num_schema, service_tier, vertex_location): start
            for start, wire, num_schema in groups
        }
        for fut in as_completed(futs):
            group_results.append((futs[fut], fut.result()))
    wall_s = round(time.monotonic() - t0, 2)
    group_results.sort(key=lambda x: x[0])
    recs = [r for _, r in group_results]
    return {
        "clip": clip_key,
        "model": model,
        "batch_size": batch_size,
        "num_groups": len(groups),
        "wall_s": wall_s,
        "sum_group_s": round(sum(r["elapsed_s"] for r in recs), 2),
        "max_group_s": round(max(r["elapsed_s"] for r in recs), 2),
        "ok_groups": sum(1 for r in recs if r["ok"]),
        "retries": sum(r.get("retries", 0) for r in recs),
        "hit_429": sum(1 for r in recs if r.get("hit_429")),
        "cost_usd": round(sum(r.get("cost_usd", 0.0) for r in recs), 6),
        "service_tier_returned": next((r.get("service_tier_returned") for r in recs if r.get("service_tier_returned")), None),
        "errors": [r["error"] for r in recs if r.get("error")],
    }


def main():
    client = make_client()
    out = {}

    # 1a. gpt-6.1-terra parallel (batch_size=8, max_workers=8)
    print("\n=== (a) gpt-6.1-terra PARALLEL (batch=8, workers=8) ===", flush=True)
    out["a_terra_parallel_b8"] = {}
    for ck in CLIP_KEYS:
        r = run_clip_parallel(client, ck, "gpt-6.1-terra", batch_size=8, max_workers=8)
        out["a_terra_parallel_b8"][ck] = r
        print(f"  {ck:14s}: wall={r['wall_s']:5.2f}s (groups={r['num_groups']}, ok={r['ok_groups']}/{r['num_groups']}, 429={r['hit_429']}, cost=${r['cost_usd']:.5f})", flush=True)
    tot_a = round(sum(x["wall_s"] for x in out["a_terra_parallel_b8"].values()), 2)
    print(f"  TOTAL wall_s = {tot_a}s", flush=True)

    # Also test gpt-6.1-terra parallel with batch_size=4 (production default group size!)
    print("\n=== (a2) gpt-6.1-terra PARALLEL (batch=4, workers=16 — production group size) ===", flush=True)
    out["a_terra_parallel_b4"] = {}
    for ck in CLIP_KEYS:
        r = run_clip_parallel(client, ck, "gpt-6.1-terra", batch_size=4, max_workers=16)
        out["a_terra_parallel_b4"][ck] = r
        print(f"  {ck:14s}: wall={r['wall_s']:5.2f}s (groups={r['num_groups']}, ok={r['ok_groups']}/{r['num_groups']}, 429={r['hit_429']}, cost=${r['cost_usd']:.5f})", flush=True)
    tot_a2 = round(sum(x["wall_s"] for x in out["a_terra_parallel_b4"].values()), 2)
    print(f"  TOTAL wall_s = {tot_a2}s", flush=True)

    # Reference: gpt-6.1-terra parallel (batch=8, workers=8) for apples-to-apples
    print("\n=== (ref) gpt-6.1-terra PARALLEL (batch=8, workers=8) ===", flush=True)
    out["ref_41_parallel_b8"] = {}
    for ck in CLIP_KEYS:
        r = run_clip_parallel(client, ck, "gpt-6.1-terra", batch_size=8, max_workers=8)
        out["ref_41_parallel_b8"][ck] = r
        print(f"  {ck:14s}: wall={r['wall_s']:5.2f}s (groups={r['num_groups']}, ok={r['ok_groups']}/{r['num_groups']}, 429={r['hit_429']}, cost=${r['cost_usd']:.5f})", flush=True)
    tot_ref = round(sum(x["wall_s"] for x in out["ref_41_parallel_b8"].values()), 2)
    print(f"  TOTAL wall_s = {tot_ref}s", flush=True)

    # 1b. OpenAI priority service_tier probe + run if supported
    print("\n=== (b) gpt-6.1-terra service_tier='priority' ===", flush=True)
    probe = run_clip_parallel(client, "mel_hi", "gpt-6.1-terra", batch_size=8, max_workers=8, service_tier="priority")
    out["b_terra_priority_probe"] = probe
    print(f"  mel_hi probe: wall={probe['wall_s']}s, ok={probe['ok_groups']}, tier_returned={probe['service_tier_returned']}, errors={probe['errors']}", flush=True)
    if probe["ok_groups"] == probe["num_groups"] and probe["service_tier_returned"] == "priority":
        out["b_terra_priority_parallel_b8"] = {"mel_hi": probe}
        for ck in CLIP_KEYS[1:]:
            r = run_clip_parallel(client, ck, "gpt-6.1-terra", batch_size=8, max_workers=8, service_tier="priority")
            out["b_terra_priority_parallel_b8"][ck] = r
            print(f"  {ck:14s}: wall={r['wall_s']:5.2f}s (tier={r['service_tier_returned']}, ok={r['ok_groups']}/{r['num_groups']}, cost=${r['cost_usd']:.5f})", flush=True)
        tot_b = round(sum(x["wall_s"] for x in out["b_terra_priority_parallel_b8"].values()), 2)
        print(f"  TOTAL wall_s = {tot_b}s", flush=True)

    # 1c. gemini-3.8-flash parallel (global endpoint)
    print("\n=== (c) gemini-3.8-flash PARALLEL (batch=8, workers=8, global) ===", flush=True)
    out["c_gemini_parallel_b8"] = {}
    for ck in CLIP_KEYS:
        r = run_clip_parallel(client, ck, "gemini-3.8-flash", batch_size=8, max_workers=8, vertex_location="global")
        out["c_gemini_parallel_b8"][ck] = r
        print(f"  {ck:14s}: wall={r['wall_s']:5.2f}s (groups={r['num_groups']}, ok={r['ok_groups']}/{r['num_groups']}, 429={r['hit_429']}, err={r['errors'][:1]})", flush=True)
    tot_c = round(sum(x["wall_s"] for x in out["c_gemini_parallel_b8"].values()), 2)
    print(f"  TOTAL wall_s = {tot_c}s", flush=True)

    SPEED_OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2))
    print(f"\nSaved {SPEED_OUT}", flush=True)


if __name__ == "__main__":
    main()
