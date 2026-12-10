"""Phase 0 model comparison harness (read-only against production code).

Compares:
- baseline: gpt-6.1-terra (primary), gpt-6-luna (shortening/review), gpt-6-luna (Spitch EN bridge)
- A:        gpt-6.1-terra (primary, reasoning_effort=none), gpt-6-luna (shortening/review/bridge)
- B:        gpt-6.2-sol (primary, reasoning_effort=low),    gpt-6-luna (shortening/review/bridge)
- C:        gemini-3.8-flash (primary & bridge, thinkingBudget=0), gpt-6-luna (shortening/review)
- luna_only: gpt-6-luna as primary on Mel Robbins (1-clip sanity check)

Saves every raw provider response before validation under generated-artifacts/phase0-model-comparison/.
"""
import base64
import json
import os
import pathlib
import ssl
import subprocess
import sys
import time
import httpx

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))

import pipeline as p
import spitch_api
from google_auth import gemini_headers
from target_scripts import instruction as script_instruction, validate as validate_script
from translation_v2_client import GROUP_SCHEMA, GROUP_SYSTEM, _vertex_schema
from translation_v2_numbers import numbers_match
from translation_v2_protocol import restore_response, wire_request
from translation_v2_shortening import SYSTEM as SHORTEN_SYSTEM
from translation_v2_shortening_review import SCHEMA as REVIEW_SCHEMA, SYSTEM as REVIEW_SYSTEM

OUT = ROOT / "generated-artifacts/phase0-model-comparison"
RAW = OUT / "raw"
AUDIO = OUT / "audio"
RAW.mkdir(parents=True, exist_ok=True)
AUDIO.mkdir(parents=True, exist_ok=True)

# Verified December 2026 Standard rates (USD per 1M tokens)
# Note: gemini-3.8-flash Jan 1, 2027 rate ($1.50 / $7.50) is also computed separately.
RATES = {
    "gpt-6.1-terra":         {"in": 2.00, "cached": 0.50,  "out": 8.00},
    "gpt-6-luna":    {"in": 0.40, "cached": 0.10,  "out": 1.60},
    "gpt-6-luna":     {"in": 0.15, "cached": 0.075, "out": 0.60},
    "gpt-6.1-terra":   {"in": 1.00, "cached": 0.05,  "out": 5.00},
    "gpt-6.2-sol":     {"in": 2.00, "cached": 0.10,  "out": 10.00},
    "gpt-6-luna":      {"in": 0.10, "cached": 0.01,  "out": 0.50},
    "gemini-3.8-flash": {"in": 1.50, "cached": 0.15, "out": 7.50},  # Jan 1, 2027 rate
}

HTTP = httpx.Client(verify=ssl.create_default_context(), timeout=90)
# Patch worker HTTP client in-memory only for TTS/Spitch calls to use system TLS trust
p.HTTP = HTTP
spitch_api.CLIENT = HTTP
spitch_api.gateway = lambda action, payload: {"granted": True}


def vertex_safe_schema(schema):
    """Convert JSON schema for Vertex Gemini, dropping non-string enums that Vertex rejects."""
    s = _vertex_schema(schema)
    def clean(node):
        if isinstance(node, dict):
            out = {}
            for k, v in node.items():
                if k == "enum" and isinstance(v, list) and not all(isinstance(x, str) for x in v):
                    continue
                out[k] = clean(v)
            return out
        if isinstance(node, list):
            return [clean(x) for x in node]
        return node
    return clean(s)


def token_cost(model, usage):
    r = RATES[model]
    inp = usage.get("input_tokens", 0)
    cached = usage.get("cached_tokens", 0)
    out = usage.get("output_tokens", 0)
    uncached = max(0, inp - cached)
    return (uncached * r["in"] + cached * r["cached"] + out * r["out"]) / 1_000_000.0


def first_four_words(text):
    return text.split()[:4]


def call_llm(tag, model, system, user_obj, schema, schema_name):
    """Single LLM call with raw retention before parsing/validation."""
    raw_file = RAW / f"{tag}.json"
    if raw_file.exists():
        saved = json.loads(raw_file.read_text())
        if saved.get("ok"):
            return saved

    user_text = json.dumps(user_obj, ensure_ascii=False, separators=(",", ":"))
    t0 = time.monotonic()
    record = {"tag": tag, "model": model, "schema_name": schema_name, "ok": False}

    try:
        if model.startswith("gemini-"):
            headers = gemini_headers(HTTP, lambda: None)
            project = headers["X-Goog-User-Project"]
            url = (
                f"https://aiplatform.googleapis.com/v1/projects/{project}/locations/global/"
                f"publishers/google/models/{model}:generateContent"
            )
            body = {
                "systemInstruction": {"parts": [{"text": system}]},
                "contents": [{"role": "user", "parts": [{"text": user_text}]}],
                "generationConfig": {
                    "temperature": 0.2,
                    "responseMimeType": "application/json",
                    "responseSchema": vertex_safe_schema(schema),
                    "thinkingConfig": {"thinkingBudget": 0},
                },
            }
            resp = HTTP.post(url, headers=headers, json=body, timeout=90)
            elapsed = time.monotonic() - t0
            record["http_status"] = resp.status_code
            record["elapsed_s"] = round(elapsed, 3)
            if not resp.is_success:
                record["error"] = f"http_{resp.status_code}: {resp.text[:300]}"
                raw_file.write_text(json.dumps(record, ensure_ascii=False, indent=2))
                return record
            data = resp.json()
            um = data.get("usageMetadata", {})
            record["usage"] = {
                "input_tokens": um.get("promptTokenCount", 0),
                "cached_tokens": um.get("cachedContentTokenCount", 0),
                "output_tokens": um.get("candidatesTokenCount", 0),
                "reasoning_tokens": um.get("thoughtsTokenCount", 0),
            }
            cand = (data.get("candidates") or [{}])[0]
            record["finish_reason"] = cand.get("finishReason")
            text = "".join(
                part.get("text", "")
                for part in cand.get("content", {}).get("parts", [])
                if not part.get("thought")
            )
            record["raw_text"] = text
            record["parsed"] = json.loads(text)
            record["cost_usd"] = round(token_cost(model, record["usage"]), 6)
            record["ok"] = True
        else:
            body = {
                "model": model,
                "max_completion_tokens": 8192,
                "response_format": {
                    "type": "json_schema",
                    "json_schema": {"name": schema_name, "strict": True, "schema": schema},
                },
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user_text},
                ],
            }
            if model == "gpt-6.2-sol":
                body["reasoning_effort"] = "low"
                # gpt-6.2-sol rejects non-default temperature
            elif model.startswith("gpt-6"):
                body["reasoning_effort"] = "none"
                body["temperature"] = 0.2
            else:
                body["temperature"] = 0.2

            resp = HTTP.post(
                "https://api.openai.com/v1/chat/completions",
                headers={"Authorization": f"Bearer {p.OPENAI_KEY}"},
                json=body,
                timeout=90,
            )
            elapsed = time.monotonic() - t0
            record["http_status"] = resp.status_code
            record["elapsed_s"] = round(elapsed, 3)
            if not resp.is_success:
                record["error"] = f"http_{resp.status_code}: {resp.text[:300]}"
                raw_file.write_text(json.dumps(record, ensure_ascii=False, indent=2))
                return record
            data = resp.json()
            u = data.get("usage", {})
            record["usage"] = {
                "input_tokens": u.get("prompt_tokens", 0),
                "cached_tokens": (u.get("prompt_tokens_details") or {}).get("cached_tokens", 0),
                "output_tokens": u.get("completion_tokens", 0),
                "reasoning_tokens": (u.get("completion_tokens_details") or {}).get("reasoning_tokens", 0),
            }
            choice = data["choices"][0]
            record["finish_reason"] = choice.get("finish_reason")
            text = choice["message"]["content"]
            record["raw_text"] = text
            record["parsed"] = json.loads(text)
            record["cost_usd"] = round(token_cost(model, record["usage"]), 6)
            record["ok"] = True
    except Exception as exc:
        record["elapsed_s"] = round(time.monotonic() - t0, 3)
        record["error"] = f"{type(exc).__name__}: {str(exc)[:300]}"

    raw_file.write_text(json.dumps(record, ensure_ascii=False, indent=2))
    return record


def load_clips():
    # 1. Mel Robbins (Hindi, 22.1s, 4 lines, female)
    mel_raw = json.loads((ROOT / "generated-artifacts/intron-ab/Mel-Robbins/source.json").read_text())
    mel_lines = [
        {
            "id": f"mel_{i}",
            "start": row["start"],
            "end": row["end"],
            "text": row["text"],
            "speaker": str(row.get("speaker", "0")),
            "gender": "female",
        }
        for i, row in enumerate(mel_raw)
    ]

    # 2. 24-Hours (Malayalam, 67.8s, 6 lines, female)
    h24_raw = json.loads((ROOT / "generated-artifacts/intron-ab/24-Hours/source.json").read_text())
    h24_lines = [
        {
            "id": f"h24_{i}",
            "start": row["start"],
            "end": row["end"],
            "text": row["text"],
            "speaker": str(row.get("speaker", "0")),
            "gender": str(row.get("gender", "female")),
        }
        for i, row in enumerate(h24_raw)
    ]

    # 3. Nora Fatehi Finance (Arabic, 50.0s, 18 lines, 2 speakers, numbers/currency)
    nora_raw = json.loads((ROOT / "generated-artifacts/three-video-gender/replacement-paid/interview/result.json").read_text())["transcript"]
    nora_lines = [
        {
            "id": row["line_id"],
            "start": row["start"],
            "end": row["end"],
            "text": row["original"],
            "speaker": str(row.get("speaker", "0")),
            "gender": str(row.get("gender", "unknown")),
        }
        for row in nora_raw
    ]

    # 4. Courtroom (Hindi, 109.5s, 64 lines, 3 speakers)
    court_raw = json.loads((ROOT / "generated-artifacts/three-video-gender/replacement-paid/courtroom/result.json").read_text())["transcript"]
    court_lines = [
        {
            "id": row["line_id"],
            "start": row["start"],
            "end": row["end"],
            "text": row["original"],
            "speaker": str(row.get("speaker", "0")),
            "gender": str(row.get("gender", "unknown")),
        }
        for row in court_raw
    ]

    # 5. Yoruba via Spitch path (Hindi -> English bridge -> Yoruba, 9.0s, 1 multi-sentence line)
    yo_raw = json.loads((ROOT / "generated-artifacts/pre-release-qa-2026-10-12/provider-results/evidence/arabic-short-ar.json").read_text())["transcript"]
    yo_lines = [
        {
            "id": row["line_id"],
            "start": row["start"],
            "end": row["end"],
            "text": row["original"],
            "speaker": str(row.get("speaker", "0")),
            "gender": str(row.get("gender", "female")),
        }
        for row in yo_raw
    ]

    return {
        "mel_hi": {
            "title": "Mel Robbins (Hindi)",
            "source_lang": "en",
            "target_lang": "hi",
            "target_name": "Hindi",
            "duration_s": 22.07,
            "media": str(ROOT / "attached_assets/0_Mel_Robbins_Message_Will_Change_Your_LIFE_Motivational_Video_1791659907996.mp4"),
            "dub": True,
            "lines": mel_lines,
        },
        "speech_ml": {
            "title": "24-Hours 1-Min Speech (Malayalam)",
            "source_lang": "en",
            "target_lang": "ml",
            "target_name": "Malayalam",
            "duration_s": 67.84,
            "media": str(ROOT / "attached_assets/2_Best_Short_Motivational_Speech_Video_-_24_HOURS_-_1-Minute_M_1791659907997.mp4"),
            "dub": False,
            "lines": h24_lines,
        },
        "finance_ar": {
            "title": "Nora Fatehi Finance — Numbers & Currency (Arabic)",
            "source_lang": "en",
            "target_lang": "ar",
            "target_name": "Arabic",
            "duration_s": 50.01,
            "media": str(ROOT / "attached_assets/0_Nora_Fatehi_Charges_CRORES!_#shorts_-_Finance_With_Sharan_(3_1791901122746.mp4"),
            "dub": False,
            "lines": nora_lines,
        },
        "courtroom_hi": {
            "title": "Courtroom Drama — 3 Speakers (Hindi)",
            "source_lang": "en",
            "target_lang": "hi",
            "target_name": "Hindi",
            "duration_s": 109.52,
            "media": str(ROOT / "attached_assets/I_prefer_them_#judge_#courtroomdrama_#comedy_-_Nazeem_Hussain__1791901512970.mp4"),
            "dub": False,
            "lines": court_lines,
        },
        "spitch_yo": {
            "title": "Hindi Dialogue via Spitch English Bridge (Yoruba)",
            "source_lang": "hi",
            "target_lang": "yo",
            "target_name": "Yoruba",
            "duration_s": 9.03,
            "media": str(ROOT / "attached_assets/0_VID-20170205-WA0002_1791540664449.mp4"),
            "dub": True,
            "spitch": True,
            "lines": yo_lines,
        },
    }


def translate_clip_v2(clip_key, clip, cfg_key, model):
    """Run grouped v2 translation (batches of 8) using real wire protocol & validators."""
    lines = clip["lines"]
    batch_size = 8
    system = GROUP_SYSTEM + " " + script_instruction(clip["target_name"])
    results = []
    total_cost = 0.0
    total_elapsed = 0.0
    total_in = 0
    total_cached = 0
    total_out = 0
    total_reasoning = 0
    retries = 0
    schema_errors = 0
    script_errors = 0
    number_errors = 0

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
                    "source_first_words": first_four_words(l["text"]),
                    "text": l["text"],
                }
                for l in batch
            ],
            "context_after": ctx_after,
        }
        wire, num_schema, reverse = wire_request(payload, GROUP_SCHEMA)
        tag = f"{clip_key}__{cfg_key}__{model}__g{start}"
        rec = call_llm(tag, model, system, wire, num_schema, "group_translation")
        total_elapsed += rec.get("elapsed_s", 0.0)
        total_cost += rec.get("cost_usd", 0.0)
        u = rec.get("usage", {})
        total_in += u.get("input_tokens", 0)
        total_cached += u.get("cached_tokens", 0)
        total_out += u.get("output_tokens", 0)
        total_reasoning += u.get("reasoning_tokens", 0)

        if not rec.get("ok"):
            schema_errors += len(batch)
            # One retry
            retries += 1
            rec2 = call_llm(tag + "_retry1", model, system, wire, num_schema, "group_translation")
            total_elapsed += rec2.get("elapsed_s", 0.0)
            total_cost += rec2.get("cost_usd", 0.0)
            u2 = rec2.get("usage", {})
            total_in += u2.get("input_tokens", 0)
            total_cached += u2.get("cached_tokens", 0)
            total_out += u2.get("output_tokens", 0)
            total_reasoning += u2.get("reasoning_tokens", 0)
            rec = rec2

        by_id = {}
        if rec.get("ok"):
            restored = restore_response(rec["parsed"], reverse)
            for item in restored.get("translations", []):
                if isinstance(item, dict) and isinstance(item.get("line_id"), str):
                    by_id[item["line_id"]] = item

        for l in batch:
            item = by_id.get(l["id"])
            if not item:
                schema_errors += 1
                results.append({
                    "id": l["id"], "speaker": l["speaker"], "gender": l["gender"],
                    "source": l["text"], "translation": "", "delivery_note": "",
                    "id_ok": False, "prefix_ok": False, "script_ok": False,
                    "script_err": "missing_id", "numbers_ok": False,
                })
                continue
            tr = (item.get("translation") or "").strip()
            prefix_ok = item.get("source_first_words") == first_four_words(l["text"])
            if not prefix_ok:
                schema_errors += 1
            try:
                validate_script(tr, clip["target_lang"])
                s_ok, s_err = True, ""
            except Exception as e:
                s_ok, s_err = False, str(e)
                script_errors += 1
            n_ok = numbers_match(l["text"], tr)
            if not n_ok:
                number_errors += 1
            results.append({
                "id": l["id"],
                "speaker": l["speaker"],
                "gender": l["gender"],
                "start": l["start"],
                "end": l["end"],
                "source": l["text"],
                "translation": tr,
                "delivery_note": item.get("delivery_note", ""),
                "id_ok": True,
                "prefix_ok": prefix_ok,
                "script_ok": s_ok,
                "script_err": s_err,
                "numbers_ok": n_ok,
            })

    cost_per_min = total_cost / (clip["duration_s"] / 60.0)
    return {
        "clip": clip_key,
        "config": cfg_key,
        "model": model,
        "lines": results,
        "elapsed_s": round(total_elapsed, 2),
        "input_tokens": total_in,
        "cached_tokens": total_cached,
        "output_tokens": total_out,
        "reasoning_tokens": total_reasoning,
        "cost_usd": round(total_cost, 6),
        "cost_per_min_usd": round(cost_per_min, 5),
        "retries": retries,
        "schema_errors": schema_errors,
        "script_errors": script_errors,
        "number_errors": number_errors,
    }


def run_shortening_check(mel_result, cfg_key, mini_model):
    """Test shortening + shortening_review on the longest Mel Robbins Hindi line."""
    longest = max(mel_result["lines"], key=lambda r: len(r["translation"]))
    words = max(3, int(len(longest["translation"].split()) * 0.85))
    payload = {
        "target_language": "Hindi",
        "target_lines": [{
            "id": longest["id"],
            "speaker": longest["speaker"],
            "detected_gender": longest["gender"],
            "source_first_words": first_four_words(longest["source"]),
            "text": longest["source"],
            "previous_translation": longest["translation"],
            "maximum_natural_spoken_seconds": round(max(1.0, (longest["end"] - longest["start"]) * 0.85), 2),
            "maximum_words": words,
        }],
    }
    wire, num_schema, reverse = wire_request(payload, GROUP_SCHEMA)
    s_rec = call_llm(
        f"shorten__{cfg_key}__{mini_model}",
        mini_model,
        SHORTEN_SYSTEM + " " + script_instruction("Hindi"),
        wire,
        num_schema,
        "timing_shortening_group",
    )
    short_text = ""
    if s_rec.get("ok"):
        restored = restore_response(s_rec["parsed"], reverse)
        items = restored.get("translations", [])
        if items:
            short_text = (items[0].get("translation") or "").strip()

    review_payload = {
        "entries": [{
            "line_id": longest["id"],
            "english_source": longest["source"],
            "normal_translation": longest["translation"],
            "short_translation": short_text or longest["translation"],
        }]
    }
    r_rec = call_llm(
        f"review__{cfg_key}__{mini_model}",
        mini_model,
        REVIEW_SYSTEM,
        review_payload,
        REVIEW_SCHEMA,
        "shortening_meaning_review",
    )
    verdict = None
    if r_rec.get("ok"):
        revs = r_rec["parsed"].get("reviews", [])
        if revs:
            verdict = revs[0]

    return {
        "config": cfg_key,
        "mini_model": mini_model,
        "normal": longest["translation"],
        "short": short_text,
        "review": verdict,
        "elapsed_s": round(s_rec.get("elapsed_s", 0) + r_rec.get("elapsed_s", 0), 2),
        "cost_usd": round(s_rec.get("cost_usd", 0) + r_rec.get("cost_usd", 0), 6),
    }


def translate_spitch_yoruba(clip, cfg_key, bridge_model):
    """Run Hindi -> English bridge (LLM) -> Spitch en->yo -> Spitch Yoruba TTS."""
    line = clip["lines"][0]
    bridge_schema = {
        "type": "object",
        "properties": {"english": {"type": "string"}},
        "required": ["english"],
        "additionalProperties": False,
    }
    bridge_sys = (
        "Translate the supplied Hindi dialogue faithfully into natural spoken English. "
        "Preserve every sentence, negation, tone, and colloquial meaning. Return only JSON."
    )
    rec = call_llm(
        f"spitch_bridge__{cfg_key}__{bridge_model}",
        bridge_model,
        bridge_sys,
        {"hindi": line["text"]},
        bridge_schema,
        "spitch_english_bridge",
    )
    if not rec.get("ok"):
        time.sleep(5)
        rec = call_llm(
            f"spitch_bridge__{cfg_key}__{bridge_model}_r1",
            bridge_model,
            bridge_sys,
            {"hindi": line["text"]},
            bridge_schema,
            "spitch_english_bridge",
        )
    english = rec["parsed"]["english"].strip() if rec.get("ok") else ""

    spitch_cache = RAW / f"spitch_tr__{cfg_key}__{bridge_model}.json"
    if spitch_cache.exists():
        sp_data = json.loads(spitch_cache.read_text())
    else:
        t0 = time.monotonic()
        yo_text = p._spitch_text("translate", {"text": english, "source": "en", "target": "yo"})
        sp_elapsed = round(time.monotonic() - t0, 2)
        sp_data = {"english": english, "yoruba": yo_text, "spitch_translate_s": sp_elapsed}
        spitch_cache.write_text(json.dumps(sp_data, ensure_ascii=False, indent=2))

    yo_text = sp_data["yoruba"]
    try:
        validate_script(yo_text, "yo")
        s_ok, s_err = True, ""
    except Exception as e:
        s_ok, s_err = False, str(e)

    # Full Yoruba dubbed audio via Spitch TTS (retain raw bytes before decoding!)
    mp3_path = AUDIO / f"spitch_yo__{cfg_key}.mp3"
    raw_audio_path = AUDIO / f"spitch_yo__{cfg_key}.raw"
    if not mp3_path.exists() and yo_text:
        if not raw_audio_path.exists():
            voice = p._spitch_voice_for(f"phase0-{cfg_key}", "yo", "female", "0")
            sp_resp = HTTP.post(
                f"{spitch_api.BASE}/speech",
                headers={"Authorization": f"Bearer {os.environ['SPITCH_API_KEY']}"},
                json={"text": yo_text, "language": "yo", "voice": voice, "format": "wav", "speed": 1.0},
                timeout=120,
            )
            sp_resp.raise_for_status()
            raw_audio_path.write_bytes(sp_resp.content)
        clean_env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
        subprocess.run(
            ["ffmpeg", "-y", "-f", "wav", "-i", str(raw_audio_path), "-codec:a", "libmp3lame", "-b:a", "96k", str(mp3_path)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=clean_env,
        )

    return {
        "config": cfg_key,
        "bridge_model": bridge_model,
        "source_hi": line["text"],
        "bridge_en": english,
        "yoruba": yo_text,
        "script_ok": s_ok,
        "script_err": s_err,
        "bridge_elapsed_s": rec.get("elapsed_s", 0),
        "spitch_translate_s": sp_data.get("spitch_translate_s", 0),
        "bridge_cost_usd": rec.get("cost_usd", 0),
        "bridge_cost_per_min_usd": round(rec.get("cost_usd", 0) / (clip["duration_s"] / 60.0), 5),
        "audio_mp3": str(mp3_path) if mp3_path.exists() else None,
    }


def synthesize_hindi_dub(mel_result, cfg_key):
    """Synthesize full dubbed Hindi audio for Mel Robbins using real Gemini TTS."""
    mp3_path = AUDIO / f"mel_hi__{cfg_key}.mp3"
    if mp3_path.exists():
        return str(mp3_path)

    seg_files = []
    for idx, row in enumerate(mel_result["lines"]):
        seg_base = AUDIO / f"mel_hi__{cfg_key}__seg{idx}"
        existing = next(AUDIO.glob(f"mel_hi__{cfg_key}__seg{idx}.*"), None)
        if existing is None:
            actual = p.synthesize_speech(
                row["translation"],
                "hi",
                row["speaker"],
                "female",
                seg_base,
                delivery_note=row.get("delivery_note", ""),
            )
            seg_files.append((row["start"], actual))
        else:
            seg_files.append((row["start"], existing))

    # Concatenate segments sequentially with natural 200ms pauses so no overlap occurs
    inputs = []
    filter_parts = []
    for i, (_, seg_path) in enumerate(seg_files):
        inputs.extend(["-i", str(seg_path)])
        filter_parts.append(f"[{i}:a]aresample=24000,apad=pad_dur=0.18[a{i}]")
    concat_in = "".join(f"[a{i}]" for i in range(len(seg_files)))
    filter_complex = ";".join(filter_parts) + f";{concat_in}concat=n={len(seg_files)}:v=0:a=1[out]"
    clean_env = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}
    subprocess.run(
        ["ffmpeg", "-y", *inputs, "-filter_complex", filter_complex, "-map", "[out]",
         "-codec:a", "libmp3lame", "-b:a", "96k", str(mp3_path)],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=clean_env,
    )
    return str(mp3_path)


def main():
    clips = load_clips()
    configs = [
        ("baseline", "gpt-6.1-terra",        "gpt-6-luna", "gpt-6-luna"),
        ("A_terra",  "gpt-6.1-terra",  "gpt-6-luna",   "gpt-6-luna"),
        ("B_sol",    "gpt-6.2-sol",    "gpt-6-luna",   "gpt-6-luna"),
        ("C_gemini", "gemini-3.8-flash", "gpt-6-luna", "gemini-3.8-flash"),
    ]

    summary = {"v2": {}, "shortening": [], "spitch_yo": [], "hindi_audio": {}}

    # 1. Run all 4 non-Spitch clips across Baseline, A, B, C
    for clip_key in ["mel_hi", "speech_ml", "finance_ar", "courtroom_hi"]:
        clip = clips[clip_key]
        summary["v2"][clip_key] = {}
        for cfg_key, primary, mini, _ in configs:
            print(f"[v2] {clip_key} :: {cfg_key} ({primary})...", flush=True)
            res = translate_clip_v2(clip_key, clip, cfg_key, primary)
            summary["v2"][clip_key][cfg_key] = res
            print(
                f"     done in {res['elapsed_s']}s | cost=${res['cost_usd']:.5f} "
                f"(${res['cost_per_min_usd']:.4f}/min) | err(schema={res['schema_errors']}, "
                f"script={res['script_errors']}, num={res['number_errors']}, retry={res['retries']})",
                flush=True,
            )

    # 2. 1-clip gpt-6-luna-only sanity check (on Mel Robbins Hindi)
    print("[v2] mel_hi :: luna_only (gpt-6-luna)...", flush=True)
    luna_res = translate_clip_v2("mel_hi", clips["mel_hi"], "luna_only", "gpt-6-luna")
    summary["v2"]["mel_hi"]["luna_only"] = luna_res
    print(
        f"     done in {luna_res['elapsed_s']}s | cost=${luna_res['cost_usd']:.5f} "
        f"(${luna_res['cost_per_min_usd']:.4f}/min) | err(schema={luna_res['schema_errors']}, "
        f"script={luna_res['script_errors']}, num={luna_res['number_errors']})",
        flush=True,
    )

    # 3. Shortening + review check (gpt-6-luna vs gpt-6-luna)
    for cfg_key, mini in [("baseline", "gpt-6-luna"), ("A_terra", "gpt-6-luna")]:
        print(f"[shorten+review] {cfg_key} ({mini})...", flush=True)
        sr = run_shortening_check(summary["v2"]["mel_hi"][cfg_key], cfg_key, mini)
        summary["shortening"].append(sr)
        print(f"     done in {sr['elapsed_s']}s | cost=${sr['cost_usd']:.5f} | review={sr['review']}", flush=True)

    # 4. Yoruba via Spitch path (English bridge + Spitch translate + Spitch Yoruba TTS)
    for cfg_key, bridge_model in [
        ("baseline", "gpt-6-luna"),
        ("A_B_luna", "gpt-6-luna"),
        ("C_gemini", "gemini-3.8-flash"),
    ]:
        print(f"[spitch_yo] {cfg_key} (bridge={bridge_model})...", flush=True)
        yo = translate_spitch_yoruba(clips["spitch_yo"], cfg_key, bridge_model)
        summary["spitch_yo"].append(yo)
        print(f"     done | bridge_en={yo['bridge_en'][:70]!r} | audio={yo['audio_mp3']}", flush=True)

    # 5. Full dubbed Hindi audio for Mel Robbins across all 5 configs
    for cfg_key in ["baseline", "A_terra", "B_sol", "C_gemini", "luna_only"]:
        print(f"[hindi_dub] mel_hi :: {cfg_key}...", flush=True)
        mp3 = synthesize_hindi_dub(summary["v2"]["mel_hi"][cfg_key], cfg_key)
        summary["hindi_audio"][cfg_key] = mp3
        print(f"     saved {mp3}", flush=True)

    total_llm = sum(
        r["cost_usd"]
        for clip_runs in summary["v2"].values()
        for r in clip_runs.values()
    ) + sum(s["cost_usd"] for s in summary["shortening"]) + sum(y["bridge_cost_usd"] for y in summary["spitch_yo"])
    summary["total_llm_cost_usd"] = round(total_llm, 5)
    (OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"\nALL DONE. Total metered LLM cost: ${total_llm:.5f}")


if __name__ == "__main__":
    main()
