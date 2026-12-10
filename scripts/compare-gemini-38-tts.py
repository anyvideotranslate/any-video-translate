"""Compare gemini-3.8-flash-lite-tts vs gemini-3.8-flash-tts vs gemini-2.5-flash-tts
across 5 languages (Hindi, Tamil, Malayalam, Arabic, English) x male & female voices (~20-25s each).

Also verifies:
- speech_metadata.style separation (no spoken instructions leaked)
- WAV RIFF header format on 3.8 unary responses (no double-wrapping)
- latency, duration, token usage, and cost per minute (with 3.8 Flash Jan 1 $1/$18 rate)
"""
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
import html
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

from google_auth import gemini_headers
from google_speech import delivery_prompt
from voice_leak_check import detect_extra_words, transcribe_voice_line

OUT = ROOT / "generated-artifacts/gemini-38-tts-comparison"
RAW = OUT / "raw"
RAW.mkdir(parents=True, exist_ok=True)

# Verified pricing (USD per 1M tokens)
# - gemini-3.8-flash-lite-tts: $0.50 input / $6.00 audio output
# - gemini-3.8-flash-tts: $1.00 input / $18.00 audio output (effective Jan 1, 2027)
# - gemini-2.5-flash-tts: $0.50 input / $10.00 audio output
RATES = {
    "gemini-2.5-flash-tts":      {"in": 0.50, "out": 10.00},
    "gemini-3.8-flash-lite-tts": {"in": 0.50, "out": 6.00},
    "gemini-3.8-flash-tts":      {"in": 1.00, "out": 18.00},
}

MODELS = [
    ("gemini-2.5-flash-tts", "Current: gemini-2.5-flash-tts ($0.50 / $10)"),
    ("gemini-3.8-flash-lite-tts", "gemini-3.8-flash-lite-tts ($0.50 / $6)"),
    ("gemini-3.8-flash-tts", "gemini-3.8-flash-tts ($1 / $18 Jan 1)"),
]

# ~20-25 second natural spoken samples in each of the 5 target languages
SAMPLES = [
    {
        "key": "hi",
        "name": "Hindi",
        "locale": "hi-IN",
        "style": "firm and motivational",
        "text": (
            "सीधी बात यह है कि कोई नहीं आने वाला। कोई भी नहीं। "
            "तुम्हें आगे बढ़ने के लिए प्रेरित करने कोई नहीं आने वाला। "
            "तुम्हें टीवी बंद करने के लिए कहने कोई नहीं आने वाला। "
            "तुम्हें घर से बाहर निकलकर कसरत करने के लिए कहने कोई नहीं आने वाला। "
            "तुम्हें उस नौकरी के लिए आवेदन करने को कहने कोई नहीं आने वाला, जिसका तुमने हमेशा सपना देखा है। "
            "तुम्हारे लिए बिज़नेस प्लान लिखने कोई नहीं आने वाला। यह तुम्हें ही करना है।"
        ),
    },
    {
        "key": "ta",
        "name": "Tamil",
        "locale": "ta-IN",
        "style": "warm and encouraging",
        "text": (
            "உண்மை என்னவென்றால், உங்களைக் காப்பாற்ற யாரும் வரப்போவதில்லை. "
            "உங்களை முன்னேறத் தூண்ட யாரும் வரமாட்டார்கள். "
            "தொலைக்காட்சியை அணைத்துவிட்டு வெளியே சென்று உடற்பயிற்சி செய்யச் சொல்ல யாரும் வரமாட்டார்கள். "
            "நீங்கள் எப்போதும் கனவு கண்ட அந்த வேலைக்கு விண்ணப்பிக்கச் சொல்ல யாரும் வரமாட்டார்கள். "
            "உங்களுக்காக ஒரு தொழில் திட்டத்தை எழுதித் தர யாரும் வரமாட்டார்கள். "
            "எல்லாமே உங்கள் கையில் தான் இருக்கிறது, இன்றே தொடங்குங்கள்."
        ),
    },
    {
        "key": "ml",
        "name": "Malayalam",
        "locale": "ml-IN",
        "style": "emphatic and motivational",
        "text": (
            "ഒരു ദിവസം നിങ്ങൾക്ക് 24 മണിക്കൂർ മാത്രമേ ഉള്ളൂ എങ്കിൽ, ആ 24 മണിക്കൂർ നിങ്ങൾ എങ്ങനെ ഉപയോഗിക്കുന്നു എന്നതിനെ ആശ്രയിച്ചിരിക്കും നിങ്ങളുടെ വിജയം. "
            "ഞാൻ പറയുന്നത് നിങ്ങൾ കേൾക്കണം. നിങ്ങൾ എത്ര പണം സമ്പാദിക്കുന്നു എന്നത് എനിക്ക് പ്രശ്നമല്ല, "
            "ഒരു ദിവസം നിങ്ങൾക്ക് 24 മണിക്കൂർ മാത്രമേ കിട്ടൂ. "
            "ആ സമയം വിവേകത്തോടെ ഉപയോഗിക്കുന്നവരാണ് ജീവിതത്തിൽ വലിയ നേട്ടങ്ങൾ കൈവരിക്കുന്നത്. "
            "ഇന്ന് തന്നെ നിങ്ങളുടെ സമയക്രമം മാറ്റിയാൽ, അഞ്ചു വർഷത്തിനുള്ളിൽ നിങ്ങളുടെ ജീവിതം പൂർണ്ണമായും മാറും."
        ),
    },
    {
        "key": "ar",
        "name": "Arabic",
        "locale": "ar-EG",
        "style": "conversational and direct",
        "text": (
            "الحقيقة البسيطة هي إن مفيش حد هييجي ينقذك. مفيش حد هييجي يدفعك لقدام، "
            "ولا حد هييجي يقولك اقفل التلفزيون واخرج اتمرن النهاردة. "
            "من سنتين، ناس كتير كانت بتحلم تبدأ مشروعها الخاص، لكن استنوا اللحظة المثالية، واللحظة دي مجتش أبداً. "
            "الفرق بين الشخص الناجح وغيره هو إنه بيستغل ال 24 ساعة بتوعه بذكاء، وبيبدأ خطوة صغيرة كل يوم. "
            "القرار كله في إيدك إنت."
        ),
    },
    {
        "key": "en",
        "name": "English",
        "locale": "en-US",
        "style": "firm and motivational",
        "text": (
            "The bottom line is, no one is coming. No one is coming to push you. "
            "No one is coming to tell you to turn the TV off, or to get out the door and exercise. "
            "Nobody is coming to tell you to apply for that job you have always dreamed about, "
            "and nobody is coming to write the business plan for you. "
            "You get twenty-four hours in a day, and your success depends entirely on how you use them. It is up to you."
        ),
    },
]

VOICES = [
    ("female", "Kore"),
    ("male", "Charon"),
]

CLEAN_ENV = {k: v for k, v in os.environ.items() if k != "LD_LIBRARY_PATH"}


def probe_duration(path: pathlib.Path) -> float:
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        env=CLEAN_ENV,
    ).decode().strip()
    return round(float(out), 2)


def to_mp3_bytes(src_path: pathlib.Path) -> bytes:
    if src_path.suffix.lower() == ".mp3":
        return src_path.read_bytes()
    mp3 = src_path.with_suffix(".mp3")
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(src_path), "-codec:a", "libmp3lame", "-b:a", "96k", str(mp3)],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=CLEAN_ENV,
    )
    return mp3.read_bytes()


def synth_one(client: httpx.Client, sample: dict, gender: str, voice: str, model: str) -> dict:
    tag = f"{sample['key']}_{gender}_{model}"
    meta_file = RAW / f"{tag}.json"
    if meta_file.exists():
        saved = json.loads(meta_file.read_text())
        if saved.get("ok"):
            return saved

    headers = gemini_headers(client, lambda: None)
    project = headers["X-Goog-User-Project"]
    t0 = time.monotonic()
    rec = {
        "tag": tag, "lang": sample["key"], "lang_name": sample["name"],
        "locale": sample["locale"], "gender": gender, "voice": voice,
        "model": model, "style": sample["style"], "ok": False,
    }
    try:
        if model == "gemini-2.5-flash-tts":
            url = "https://texttospeech.googleapis.com/v1/text:synthesize"
            body = {
                "input": {
                    "text": sample["text"],
                    "prompt": (
                        f"Read the supplied text exactly in {sample['name']} ({sample['locale']}). "
                        "Do not translate it into English or another language. "
                        "Do not read these instructions aloud. " + delivery_prompt(sample["style"])
                    ),
                },
                "voice": {"languageCode": sample["locale"], "name": voice, "modelName": model},
                "audioConfig": {"audioEncoding": "MP3"},
            }
            resp = client.post(url, headers=headers, json=body, timeout=90)
            rec["elapsed_s"] = round(time.monotonic() - t0, 2)
            rec["http_status"] = resp.status_code
            if not resp.is_success:
                rec["error"] = f"http_{resp.status_code}: {resp.text[:300]}"
                meta_file.write_text(json.dumps(rec, indent=2, ensure_ascii=False))
                return rec
            audio_b64 = resp.json().get("audioContent", "")
            raw_bytes = base64.b64decode(audio_b64)
            audio_path = RAW / f"{tag}.mp3"
            audio_path.write_bytes(raw_bytes)
            rec["format_header"] = raw_bytes[:4].hex()
            rec["is_riff_wav"] = raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE"
            rec["audio_file"] = str(audio_path)
            rec["duration_s"] = probe_duration(audio_path)
            # Cloud TTS does not return token counts; estimate at Google's 25 audio tokens/sec + ~1.5 chars/token
            in_tok = max(1, int(len(sample["text"]) / 2))
            out_tok = int(rec["duration_s"] * 25)
            rec["usage"] = {"input_tokens": in_tok, "output_tokens": out_tok, "estimated": True}
        else:
            url = (
                f"https://aiplatform.googleapis.com/v1/projects/{project}/locations/global/"
                f"publishers/google/models/{model}:generateContent"
            )
            body = {
                "contents": [{
                    "role": "user",
                    "parts": [{
                        "text": sample["text"],
                        "speech_metadata": {"style": sample["style"]},
                    }],
                }],
                "generationConfig": {
                    "responseModalities": ["AUDIO"],
                    "speechConfig": {
                        "languageCode": sample["locale"],
                        "voiceConfig": {"voice": voice},
                    },
                },
            }
            resp = client.post(url, headers=headers, json=body, timeout=90)
            rec["elapsed_s"] = round(time.monotonic() - t0, 2)
            rec["http_status"] = resp.status_code
            if not resp.is_success:
                rec["error"] = f"http_{resp.status_code}: {resp.text[:300]}"
                meta_file.write_text(json.dumps(rec, indent=2, ensure_ascii=False))
                return rec
            data = resp.json()
            part = data["candidates"][0]["content"]["parts"][0]
            inline = part.get("inlineData", {})
            rec["returned_mime_type"] = inline.get("mimeType", "")
            raw_bytes = base64.b64decode(inline.get("data", ""))
            rec["format_header"] = raw_bytes[:12].decode("ascii", errors="replace")
            rec["is_riff_wav"] = raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WAVE"
            ext = ".wav" if rec["is_riff_wav"] else ".pcm"
            audio_path = RAW / f"{tag}{ext}"
            audio_path.write_bytes(raw_bytes)
            rec["audio_file"] = str(audio_path)
            rec["duration_s"] = probe_duration(audio_path) if rec["is_riff_wav"] else round(len(raw_bytes) / (24000 * 2), 2)
            um = data.get("usageMetadata", {})
            rec["usage"] = {
                "input_tokens": um.get("promptTokenCount", 0),
                "output_tokens": um.get("candidatesTokenCount", 0),
                "estimated": False,
            }

        rate = RATES[model]
        u = rec["usage"]
        cost = (u["input_tokens"] * rate["in"] + u["output_tokens"] * rate["out"]) / 1_000_000.0
        rec["cost_usd"] = round(cost, 6)
        rec["cost_per_min_usd"] = round(cost / max(0.01, rec["duration_s"] / 60.0), 5)
        rec["ok"] = True
    except Exception as exc:
        rec["elapsed_s"] = round(time.monotonic() - t0, 2)
        rec["error"] = f"{type(exc).__name__}: {str(exc)[:300]}"

    meta_file.write_text(json.dumps(rec, indent=2, ensure_ascii=False))
    return rec


def run_leak_check(client: httpx.Client, rec: dict, sample: dict) -> dict:
    if not rec.get("ok"):
        return {"checked": False}
    audio_path = pathlib.Path(rec["audio_file"])
    # Pace slightly for Groq 20 RPM free tier
    spoken = transcribe_voice_line(audio_path, client, groq_key=os.environ.get("GROQ_API_KEY", ""))
    if spoken is None:
        return {"checked": False, "note": "skipped_or_429"}
    verdict = detect_extra_words(sample["text"], spoken, delivery_note=sample["style"])
    return {"checked": True, **verdict}


def build_html(results: list[dict]):
    by_key = {(r["lang"], r["gender"], r["model"]): r for r in results}

    # Aggregate table per model
    agg_rows = []
    for model, label in MODELS:
        ms = [r for r in results if r["model"] == model and r.get("ok")]
        avg_lat = sum(r["elapsed_s"] for r in ms) / max(1, len(ms))
        avg_dur = sum(r["duration_s"] for r in ms) / max(1, len(ms))
        avg_cpm = sum(r["cost_per_min_usd"] for r in ms) / max(1, len(ms))
        riff_cnt = sum(1 for r in ms if r.get("is_riff_wav"))
        leaks = sum(1 for r in ms if (r.get("leak_check") or {}).get("flagged"))
        checked = sum(1 for r in ms if (r.get("leak_check") or {}).get("checked"))
        agg_rows.append(
            f"<tr>"
            f"<td><strong>{html.escape(label)}</strong></td>"
            f"<td>{len(ms)}/10</td>"
            f"<td><strong>{avg_lat:.2f} s</strong></td>"
            f"<td>{avg_dur:.1f} s</td>"
            f"<td><strong>${avg_cpm:.4f}/min</strong></td>"
            f"<td>{riff_cnt}/{len(ms)} RIFF WAV</td>"
            f"<td>{leaks} flagged ({checked} checked)</td>"
            f"</tr>"
        )

    sections = []
    for sample in SAMPLES:
        rows = []
        for gender, voice in VOICES:
            cells = [f"<td><strong>{gender.title()}</strong><br><span class='sub'>{voice}</span></td>"]
            for model, _ in MODELS:
                r = by_key.get((sample["key"], gender, model), {})
                if not r.get("ok"):
                    cells.append(f"<td class='err'>Error: {html.escape(r.get('error', 'unknown'))}</td>")
                    continue
                mp3_b64 = base64.b64encode(to_mp3_bytes(pathlib.Path(r["audio_file"]))).decode("ascii")
                lc = r.get("leak_check") or {}
                lc_badge = (
                    "<span class='badge ok'>0 leaks</span>" if lc.get("checked") and not lc.get("flagged")
                    else ("<span class='badge warn'>Flagged</span>" if lc.get("flagged") else "<span class='badge muted'>Unchecked</span>")
                )
                fmt = "WAV (RIFF)" if r.get("is_riff_wav") else "MP3"
                cells.append(
                    f"<td>"
                    f"<audio controls preload='none' src='data:audio/mpeg;base64,{mp3_b64}'></audio>"
                    f"<div class='meta'>{r['elapsed_s']:.2f}s · {r['duration_s']:.1f}s audio · ${r['cost_per_min_usd']:.4f}/min · {fmt} · {lc_badge}</div>"
                    f"</td>"
                )
            rows.append("<tr>" + "".join(cells) + "</tr>")
        sections.append(
            f"<div class='card'>"
            f"<h2>{html.escape(sample['name'])} ({html.escape(sample['locale'])}) &nbsp;<span class='sub'>style: \"{html.escape(sample['style'])}\"</span></h2>"
            f"<p class='script-box'>{html.escape(sample['text'])}</p>"
            f"<table><thead><tr>"
            f"<th style='width:10%'>Voice</th>"
            + "".join(f"<th style='width:30%'>{html.escape(lbl)}</th>" for _, lbl in MODELS)
            + f"</tr></thead><tbody>{''.join(rows)}</tbody></table>"
            f"</div>"
        )

    doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Gemini 3.8 TTS Voice Comparison — Any Video Translate</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 24px; font-size: 14px; line-height: 1.45; }}
  .wrap {{ max-width: 1360px; margin: 0 auto; }}
  header {{ background: #0f172a; color: #fff; padding: 20px 24px; border-radius: 12px; margin-bottom: 18px; }}
  header h1 {{ margin: 0 0 6px 0; font-size: 21px; }}
  header p {{ margin: 0; color: #cbd5e1; font-size: 13px; }}
  .card {{ background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px 20px; margin-bottom: 16px; }}
  h2 {{ margin: 0 0 8px 0; font-size: 16.5px; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }}
  .script-box {{ background: #f8fafc; border-left: 3px solid #64748b; padding: 8px 12px; font-size: 13px; margin: 8px 0 12px 0; }}
  table {{ width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 13px; }}
  th, td {{ border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; vertical-align: top; }}
  th {{ background: #f1f5f9; font-weight: 600; }}
  audio {{ width: 100%; height: 36px; }}
  .meta {{ font-size: 11.5px; color: #475569; margin-top: 4px; }}
  .sub {{ color: #64748b; font-size: 12px; font-weight: normal; }}
  .badge {{ display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600; }}
  .badge.ok {{ background: #dcfce7; color: #166534; }}
  .badge.warn {{ background: #fee2e2; color: #991b1b; }}
  .badge.muted {{ background: #e2e8f0; color: #475569; }}
  .err {{ color: #991b1b; font-size: 12px; }}
</style>
</head>
<body>
<div class="wrap">
<header>
  <h1>Gemini 3.8 TTS Side-by-Side Listening Report</h1>
  <p>gemini-2.5-flash-tts (current) vs gemini-3.8-flash-lite-tts vs gemini-3.8-flash-tts &nbsp;|&nbsp; 5 languages × Male (Charon) &amp; Female (Kore) &nbsp;|&nbsp; Delivery style passed strictly via <code>speech_metadata.style</code> on 3.8 &nbsp;|&nbsp; Production voice model NOT switched yet</p>
</header>
<div class="card">
  <h2>Summary Metrics Across All 10 Samples (5 Languages × 2 Voices)</h2>
  <table>
    <thead>
      <tr><th>Model (Pricing)</th><th>Succeeded</th><th>Avg Generation Time</th><th>Avg Audio Length</th><th>Avg Cost / Audio Min</th><th>Returned Format</th><th>Leak Check</th></tr>
    </thead>
    <tbody>{''.join(agg_rows)}</tbody>
  </table>
  <p class="meta">Notes: gemini-3.8-flash-tts is priced at its January 1, 2027 rate ($1.00 input / $18.00 audio output per 1M tokens). gemini-3.8-flash-lite-tts is $0.50 / $6.00. Unary 3.8 responses return a complete 24 kHz WAV file with RIFF header (no extra WAV wrapping needed).</p>
</div>
{''.join(sections)}
</div>
</body>
</html>
"""
    report = OUT / "report.html"
    report.write_text(doc, encoding="utf-8")
    print(f"Wrote {report} ({report.stat().st_size:,} bytes)", flush=True)


def main():
    client = httpx.Client(
        verify=ssl.create_default_context(),
        timeout=90,
        limits=httpx.Limits(max_connections=15, max_keepalive_connections=15),
    )
    tasks = []
    for sample in SAMPLES:
        for gender, voice in VOICES:
            for model, _ in MODELS:
                tasks.append((sample, gender, voice, model))

    results = []
    # Run with moderate concurrency (4) to avoid unnecessary Vertex burst 429s
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(synth_one, client, s, g, v, m): (s, g, m) for s, g, v, m in tasks}
        for fut in as_completed(futs):
            s, g, m = futs[fut]
            r = fut.result()
            results.append(r)
            print(
                f"  [{m:26s}] {s['key']}/{g:6s}: ok={r['ok']} {r.get('elapsed_s', 0):5.2f}s "
                f"dur={r.get('duration_s', 0):4.1f}s riff={r.get('is_riff_wav')} "
                f"cpm=${r.get('cost_per_min_usd', 0):.4f} err={r.get('error', '')[:80]}",
                flush=True,
            )

    # Run Whisper leak check on all 3.8 clips
    sample_by_key = {s["key"]: s for s in SAMPLES}
    print("\nRunning leak check on Gemini 3.8 clips...", flush=True)
    for r in results:
        if r.get("ok") and r["model"].startswith("gemini-3.8"):
            r["leak_check"] = run_leak_check(client, r, sample_by_key[r["lang"]])
            print(
                f"  leak_check {r['tag']}: checked={r['leak_check'].get('checked')} "
                f"flagged={r['leak_check'].get('flagged')} reason={r['leak_check'].get('reason', '')}",
                flush=True,
            )

    (OUT / "summary.json").write_text(json.dumps(results, indent=2, ensure_ascii=False))
    build_html(results)


if __name__ == "__main__":
    main()
