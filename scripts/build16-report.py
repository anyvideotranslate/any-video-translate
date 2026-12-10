"""Self-contained report from retained measurements; no chart dependency."""
from pathlib import Path
import html
import json

root = Path("generated-artifacts/build16")
load = lambda name: json.loads((root / name).read_text())
browser = {Path(r["file"]).stem: r for r in load("browser-timings.json")}
probes = {Path(r["file"]).stem: r for r in load("container-probe-final.json")}
detected = {Path(r["file"]).stem: r for r in load("detection-checks.json")}
names = {
    "one-minute": "1-minute video", "three-minute": "3-minute video",
    "ten-minute": "10-minute duration fixture", "music-intro": "Music-intro video",
    "mixed-hinglish": "Mixed-language / Hinglish", "audio-only": "Audio-only M4A",
}
rows, totals, details = [], [], []
summary = []
for stem, title in names.items():
    b = browser[stem]
    d = detected[stem]["detection"]
    before = load(f"before/{stem}/result.json")
    after = load(f"after/{stem}/result.json")
    assert before["input_sha256"] == after["input_sha256"]
    assert before["output_exists"] and after["output_exists"]
    mark = b["marks"]
    ms = lambda value: f"{value / 1000:.3f} s"
    confidence = f'{d["confidence"] * 100:.2f}%'
    decision = "Confirm source; controlled Hindi choice" if d["requires_source_confirmation"] else f'Detected: {d["language"]}'
    rows.append(f"<tr><th>{title}</th><td>{ms(mark['first_price_ms'])}</td>"
                f"<td>{ms(mark['upload_ms'])}</td><td>{ms(mark['final_price_ms'])}"
                f"{' †' if b['manual_confirmation'] else ''}</td><td>{d['sample_count']}</td>"
                f"<td>{confidence}</td><td>{decision}</td></tr>")
    totals.append(f"<tr><th>{title}</th><td>{before['preparation_seconds']:.2f} s</td>"
                  f"<td>{after['preparation_seconds']:.2f} s</td><td>{before['translation_seconds']:.2f} s</td>"
                  f"<td>{after['translation_seconds']:.2f} s</td><td>{before['total_engine_seconds']:.2f} s</td>"
                  f"<td>{after['total_engine_seconds']:.2f} s</td></tr>")
    details.append(f"<tr><th>{title}</th><td>{before['metadata_seconds']:.4f} s</td>"
                   f"<td>{probes[stem]['seconds']:.6f} s</td>"
                   f"<td><code>{before['input_sha256']}</code></td></tr>")
    summary.append({
        "file": title, "first_price_input_ms": mark["first_price_ms"],
        "loopback_upload_ms": mark["upload_ms"], "final_price_ms": mark["final_price_ms"],
        "samples": d["sample_count"], "confidence": d["confidence"],
        "source_confirmation": d["requires_source_confirmation"],
        "engine_total_before": before["total_engine_seconds"],
        "engine_total_after": after["total_engine_seconds"],
        "post_translate_before": before["translation_seconds"],
        "post_translate_after": after["translation_seconds"],
        "metadata_before": before["metadata_seconds"], "metadata_after": probes[stem]["seconds"],
    })
result = load("result.json") if (root / "result.json").exists() else {}
apk = load("apk-checks.json") if (root / "apk-checks.json").exists() else {}
link = (f'<a class="button" href="{html.escape(result["apkUrl"])}">Download build 16 APK</a>'
        if result.get("status") == "FINISHED" else "<p>APK cloud build is still pending.</p>")
permissions = "".join(f'<li><code>{html.escape(p["name"])}</code></li>'
                      for p in apk.get("apk", {}).get("permissions", []))
checks = apk.get("checks", {})
checks_text = f"{sum(checks.values())}/{len(checks)} packaged APK checks passed." if checks else "APK inspection pending."
document = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Build 16 verification</title>
<style>
body{{margin:0;background:#faf6ef;color:#24173a;font:16px/1.6 system-ui,sans-serif}}
main{{max-width:1200px;margin:auto;padding:36px 24px}}h1{{font-size:36px;line-height:1.15}}
h2{{margin-top:40px;font-size:24px}}.tag{{font-weight:700;color:#72521e}}
.card{{background:white;padding:20px 24px;border-radius:16px;margin:20px 0}}
.scroll{{overflow:auto}}table{{width:100%;border-collapse:collapse;font-size:14px}}
th,td{{text-align:left;padding:12px 10px;border-bottom:1px solid #e8e0d4;vertical-align:top}}
th{{font-weight:650}}thead{{background:#f3eddf}}code{{font-size:12px;overflow-wrap:anywhere}}
.button{{display:inline-block;padding:12px 20px;border-radius:24px;background:#f5b83d;color:#24173a;font-weight:700;text-decoration:none}}
.note{{color:#645b6d;font-size:14px}}.warning{{border-left:4px solid #d5a033;padding-left:18px}}
</style><main><div class="tag">TEST SERVER · DEVELOPMENT SIGN-IN · NOTHING PUBLISHED</div>
<h1>Any Video Translate<br>v1.0.3 · build 16</h1>{link}
<section class="card"><strong>Implemented</strong><ul>
<li>Full upload starts in the background on file pick; local duration gives the first price. No device audio sampling.</li>
<li>Uploading… X% → Checking language…; final-price and language-readiness guards on app and website.</li>
<li>Server speech-only samples: 20 seconds, then up to two later 15-second samples; no more than 50 seconds of speech.</li>
<li>Full transcription and gender analysis begin only after Translate. Inconclusive detection requires source selection.</li>
<li>African-source repricing is shown before acceptance. Increased or changed quotes require renewed consent.</li>
<li>Android 10+ Download uses MediaStore: videos in Movies/Any Video Translate, SRT/audio in Downloads.
Success is shown only after writing and publishing the entry. Share remains separate. No broad storage permission.</li>
</ul></section>
<h2>Detection threshold: 85%</h2>
<p>The detector exposes language-token probabilities. Samples are combined using speech-duration-weighted probabilities.
Conflicting samples reduce confidence rather than multiplying it into false certainty. At least three seconds of speech
are required. The threshold is a conservative starting point that accepted the clear English fixtures and rejected the
mixed Hinglish fixture. It is <strong>not a calibrated 85% accuracy guarantee</strong>.</p>
<p>Confidence, sample count and sample evidence are retained privately with preparation state and logged against accepted
job IDs. The user interface never displays scores or sample counts.</p>
<h2>Browser preparation measurements</h2><div class="scroll"><table>
<thead><tr><th>File</th><th>First-price input *</th><th>Upload *</th><th>Final price *</th>
<th>Samples</th><th>Confidence</th><th>Decision</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>
<p class="note">* Desktop Chromium, real local file metadata reader, actual loopback multipart transfer and real server-side
detector; funded quote/account admission are controlled. This is not physical-phone or mobile-network timing.
First-price input measures duration availability, not the native frame in which the price paints. Upload measures when the
browser finished sending the bytes; final-price time includes staging, language checking and the controlled quote response.</p>
<p class="note">† Hinglish correctly showed a confirmation prompt after three samples. The harness then selected Hindi immediately
and obtained the final quote. Human decision time is excluded; the application never chooses Hindi automatically.</p>
<h2>Real-provider engine before / after</h2><div class="scroll"><table>
<thead><tr><th>File</th><th>Preparing before</th><th>Preparing after</th><th>After Translate before</th>
<th>After Translate after</th><th>Total before</th><th>Total after</th></tr></thead>
<tbody>{''.join(totals)}</tbody></table></div>
<p class="warning"><strong>Not uniformly faster overall.</strong> Every output completed, but provider response times varied.
Full STT/gender work moved into the job rather than disappearing. These isolated engine runs include per-process detector
initialization in after-Preparing (especially noticeable in the ten-minute run). The long-running test worker loads the
detector at startup; its warm API path is measured in the separate browser table. Do not add the two tables together.</p>
<p>The engine runs used real speech recognition, translation and generated speech, with no customer wallet mutations.
Totals exclude browser upload, quote RPCs and human decisions. Both sides use identical input hashes, target language,
options and the retained unchanged baseline code. Fresh STT can produce different utterance boundaries.
For inconclusive Hinglish, the after-run uses an explicit, controlled Hindi source confirmation rather than a silent guess;
that source decision differs from the before detector's choice. No listening-based meaning or emotion approval is claimed.</p>
<h2>Container metadata check: before / after</h2>
<p>The historical 2:55 run recorded <strong>4.3709 seconds</strong>. In this matrix, the previous two-probe implementation
was already much quicker, as recorded below. Standard MP4/M4A now reads container box headers directly, seeking over media
payloads; no audio or video decoding. Fragmented MP4 without a movie-header duration uses bounded demuxer probing for
fragment timing, and other containers use the bounded metadata probe. All final fixture probes were under 0.1 seconds.</p>
<div class="scroll"><table><thead><tr><th>File</th><th>Current unchanged baseline</th><th>Final metadata-only path</th>
<th>Identical input SHA-256</th></tr></thead><tbody>{''.join(details)}</tbody></table></div>
<h2>Fixtures and limitations</h2><ul>
<li>1-minute and 3-minute videos are extracts of supplied real recordings.</li>
<li>The 10-minute fixture loops the supplied 523-second interview to 600 seconds. It tests length, not ten minutes of unique dialogue.</li>
<li>The music-intro fixture prepends a synthetic 15-second musical chord to real supplied speech; it is not a natural music-intro recording.</li>
<li>Hinglish is the supplied mixed-language Nora Fatehi clip. Audio-only is a 60-second M4A extract of supplied speech.</li>
<li>Long silent intros still require speech search. Music with vocals, accents, overlapping speakers and code-switching can mislead a short-sample detector even above threshold.</li>
<li>Android below version 10 cannot use this direct-save implementation; it receives a friendly failure, not a share-sheet fallback.</li>
</ul>
<h2>Verification</h2><ul>
<li>All six before and all six after real-provider engine runs completed with output files.</li>
<li>26 focused backend preparation/storage/progressive-detection tests passed.</li>
<li>Full worker suite: 423/424 passed. The remaining unrelated static catalog test expects Indian language entries in
the app's old local list, which is now only an English display cache; neither file was changed by this work.</li>
<li>27 website flow/controller tests passed. Full website suite has five pre-existing failures; no claim of a fully green suite.</li>
<li>App background preparation, owner-switch/removal, unclear-source recovery, progress and readiness tests passed.
Export tests cover separated MediaStore/Share calls and unsuccessful-save reporting. Both clients typecheck.</li>
<li>Public app rendering was checked after font startup. Controlled real-component screenshots cover upload, checking,
source confirmation, ready Translate and higher-price acceptance. Actual signed-in UI and physical Android saving were not verified.</li>
<li>Test worker health confirmed resources, billing readiness and durable storage after restart. A transient billing-registration
503 during restart recovered normally before readiness.</li>
<li>{checks_text} No Play upload, app publication, production transition or real purchase was performed.</li></ul>
<h2>Packaged Android permissions</h2><ul>{permissions or '<li>Awaiting APK inspection.</li>'}</ul>
<p class="note">A compiled MediaStore path and controlled tests do not prove gallery indexing or saving on a physical phone.
Pixel/Samsung device checks remain a release gate.</p></main></html>"""
(root / "verification-report.html").write_text(document)
(root / "comparison-summary.json").write_text(json.dumps(summary, indent=2))
print(root / "verification-report.html")
