"""Build a self-contained, honest verification report from saved test results."""
import base64
import html
import json
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
read = lambda path: json.loads((root / path).read_text())
before = read("verification/translation-regression/baseline/manifest.json")
after = read("verification/translation-regression/after/manifest.json")
matrix = read("verification/provider-subtitles/manifest.json")
baseline = {r["case"]: r for r in before["results"]}

rows = ""
for r in after["results"]:
    b = baseline[r["case"]]
    bd = b["timing_stats"]["max_drift_seconds"]
    ad = r["timing_stats"]["max_drift_seconds"]
    rows += f"<tr><td>{html.escape(r['case'])}</td><td>{b['status']} / {r['status']}</td><td>{b['voice_overlaps']} / {r['voice_overlaps']}</td><td>{bd:.3f}s → {ad:.3f}s</td><td>{b['timed_lines']} / {r['timed_lines']}</td></tr>"

providers = ""
for r in sorted(matrix, key=lambda r: r["case"]):
    providers += f"<tr><td>{r['case']}</td><td>{r.get('provider') or 'No voice'}</td><td>{'Yes' if r['add_subtitles'] else 'No'}</td><td>{r['status']}</td></tr>"
image = base64.b64encode((root / "verification/provider-subtitles/font-check.jpg").read_bytes()).decode()
unchanged = before["pipeline_unchanged_during_run"] and after["pipeline_unchanged_during_run"]
same_inputs = before["inputs"] == after["inputs"]
corrected_path = root / "verification/translation-regression/corrected/manifest.json"
corrected = json.loads(corrected_path.read_text()) if corrected_path.exists() else None
retry_path = root / "verification/translation-regression/corrected-retry/manifest.json"
retry = json.loads(retry_path.read_text()) if retry_path.exists() else None
corrected_recordings = {r["case"]: r for r in corrected["results"]} if corrected else {}
if retry:
    corrected_recordings.update({r["case"]: r for r in retry["results"] if r["status"] == "completed"})
restoration = "<p>Corrected recording comparison has not completed.</p>"
if corrected:
    corrected_rows = ""
    for phase, run in [("corrected", corrected), ("corrected-retry", retry)]:
        if not run:
            continue
        for r in run["results"]:
            directory = root / "verification/translation-regression" / phase / r["case"]
            details = json.loads((directory / "report.json").read_text())
            voices = sorted({line.get("steps", {}).get("speech", {}).get("provider", "unknown")
                             for line in details.get("transcript", [])})
            status = r["status"] + (": " + details["error"] if details.get("error") else "")
            drift = f"{r.get('timing_stats', {}).get('max_drift_seconds', 0):.3f}s" if r["status"] == "completed" else "Incomplete"
            corrected_rows += (
                f"<tr><td>{html.escape(r['case'])}{' (retry)' if phase.endswith('retry') else ''}</td><td>{html.escape(status)}</td>"
                f"<td>{html.escape(', '.join(voices))}</td><td>{r.get('voice_overlaps', '—')}</td>"
                f"<td>{drift}</td></tr>"
            )
    retry_note = ""
    if retry:
        retry_note = f"<p>The failed case was retained and retried separately. Retry pipeline unchanged: <strong>{retry.get('pipeline_unchanged_during_run', 'Run in progress')}</strong>. Retry inputs match Before: <strong>{retry['inputs'] == before['inputs']}</strong>.</p>"
    restoration = f"""<p>Gemini preference restored wherever supported, with explicit overrides and African routing preserved.
    Customer credit rates are unchanged. Identical original input hashes: <strong>{corrected['inputs'] == before['inputs']}</strong>.
    Pipeline unchanged during corrected run: <strong>{corrected.get('pipeline_unchanged_during_run', 'Run in progress')}</strong>.</p>
    <div class="scroll"><table><tr><th>Case</th><th>Generation</th><th>Actual speech provider</th><th>Voice overlaps</th><th>Maximum drift</th></tr>{corrected_rows}</table></div>{retry_note}
    <p class="notice">Corrected outputs need a new listening review. Successful Gemini generation does not prove natural delivery, emotion matching or preserved meaning. Tamil's earlier quality complaint is not explained by the English routing change.</p>"""
report = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Any Video Translate — verification results</title>
<style>
body{{font:16px/1.6 system-ui,sans-serif;background:#faf7f0;color:#24173a;margin:0}}
main{{max-width:1000px;margin:auto;padding:32px 20px}}h1,h2{{line-height:1.2}}
.notice{{background:#fff1e1;border-left:5px solid #ab451d;padding:18px}}table{{width:100%;border-collapse:collapse;background:white;font-size:14px}}
td,th{{padding:10px;text-align:left;border-bottom:1px solid #ddd}}.scroll{{overflow:auto}}img{{width:100%;max-width:960px}}
.small{{font-size:14px;color:#64576d}}code{{overflow-wrap:anywhere}}li{{margin-bottom:7px}}
</style><main><h1>Verification results</h1><p>Any Video Translate · 9 October 2026</p>
<div class="notice"><strong>Not published. The full requested test set has not passed.</strong>
<p>Automated signup reached Clerk/Cloudflare human verification and could not continue.
New-account credit deductions, signed-in player controls and preference persistence remain blocked.
Physical Android verification and independent meaning review remain unverified.
The creator's listening review of the original After videos <strong>FAILED</strong>: speech sounded more robotic and less natural, with poorer emotion matching than Before.</p></div>
<h2>Implemented</h2><p>Privacy and retention wording; non-clickable Android-coming-soon labels; configurable voice providers and rates; backend-driven language lists; exact preparation quotes; remembered original-sound preferences; subtitles-only locks; WebVTT/player controls, SRT and burned MP4 exports; provider-aware ratings.</p>
<h2>Saved before/after recording runs</h2>
<p>Three supplied recordings, each translated into English and Tamil. Baselines were saved before pipeline edits.
Identical input hashes: <strong>{same_inputs}</strong>. Pipeline unchanged during each run: <strong>{unchanged}</strong>.</p>
<div class="scroll"><table><tr><th>Case</th><th>Before / after</th><th>Voice overlaps</th><th>Maximum timing drift</th><th>Timed lines</th></tr>{rows}</table></div>
<p class="notice">These results verify completed outputs and non-overlapping voice placement, not spoken-quality or semantic non-regression.
The long Tamil case's maximum drift increased from approximately 0.462s to 0.766s.
The creator's listening comparison failed voice quality. Timing results do not override that failure.</p>
<p class="small">The six voice runs preceded final caption-only layout and preparation/proxy corrections.
Their saved voices and timings have not been overwritten. Subtitle layouts were re-rendered from the saved real-provider outputs; the final build/test suite was rerun afterward.</p>
<h2>Voice routing correction</h2>{restoration}
<h2>Real-provider subtitle matrix</h2>
<p>14 successful provider outputs. These runs used actual speech services but did not debit customer credits.</p>
<div class="scroll"><table><tr><th>Case</th><th>Recorded voice provider</th><th>Subtitles</th><th>Generation result</th></tr>{providers}</table></div>
<p>Somali subtitles-only retained original audio within {abs(next(r['original_audio_level_change_db'] for r in matrix if r['target']=='so')):.3f} dB.
Voiced caption timing uses final voice placement. Captions-only timing uses source intervals.
SRT/VTT, two-line pagination and burned outputs were checked. The first Yoruba-subtitles attempt was interrupted by an API restart; it was retained and the isolated retry succeeded.</p>
<h2>Script rendering samples</h2><p>Rows: English / Hindi; Tamil / Arabic; Japanese / Yoruba. Saved final burned-download frames.</p>
<img alt="Real burned captions in six languages" src="data:image/jpeg;base64,{image}">
<h2>Pricing and automated checks</h2>
<ul><li>Original full prepublish check, before voice-routing restoration: PASS, including production build, type checks, financial/account/quota/feedback regressions and isolated worker checks.</li>
<li>After voice-routing restoration: Python 139 tests passed, including default expressive routing, emotion prompt forwarding, overrides, fallback, billing and timing checks. Original quote/proxy tests: 5 passed. Feedback tests: 8 passed. Website: 36 tests passed. Native preparation cleanup and subtitle scripts passed.</li>
<li>At original verification: 108 translatable languages, including all four signed-in African languages; 60 configured voice languages. Restoring Gemini preference also restores supported non-Indian voices previously excluded by the routing restriction.</li>
<li>Four-minute examples: voice = 4; voice + subtitles = 5; Yoruba voice + subtitles = 17; Yoruba → English = 8; subtitles-only = 2. African-source subtitles-only also totals 2, with no additional subtitle charge.</li>
<li>Parts are combined before one round-up. Requotes and corrections correctly forward JSON bodies. These checks do not prove actual customer balance deductions.</li></ul>
<h2>Browser checks</h2><ul><li>PASS: public Languages sections, regional grouping, search and Somali subtitles-only result.</li>
<li>PASS: desktop and 390px layout, no horizontal overflow in the tested phone viewport; non-clickable Android-coming-soon label.</li>
<li>BLOCKED: signup completion. Both an initial address and a corrected Clerk development test alias encountered challenge-related blocking; the corrected attempt visibly showed human verification. No signup success, real email delivery or new regular-account translation was confirmed.</li>
<li>BLOCKED: five actual quote-to-debit paths, new-user original-sound default/persistence, web/app picker locks, player toggles and signed-in download actions.</li>
<li>FAILED: creator listening review of the original After outputs; corrected recordings are not yet listening-approved.</li>
<li>NOT VERIFIED: playback on/off in all six languages, slow/fast speaker playback synchronisation, physical Android behaviour and independent meaning review.</li></ul>
<h2>Saved evidence</h2><p><code>verification/translation-regression/baseline</code><br>
<code>verification/translation-regression/after</code><br><code>verification/provider-subtitles</code></p>
<p>Includes source snapshots, input/output hashes, transcripts, timings, real provider records, videos, captions and rendering frames. No release approval is implied by this report.</p></main></html>"""
(root / "verification/results.html").write_text(report)
print("Saved verification/results.html")

comparison = """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Before / after listening</title>
<style>body{font:16px/1.5 system-ui;background:#faf7f0;color:#24173a;margin:24px}
main{max-width:1000px;margin:auto}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px}
video{width:100%;max-height:400px;background:#111}section{margin-bottom:36px}</style>
<main><h1>Saved before / after recordings</h1><p>Extract this ZIP, then open listen.html.
Listen to the original source and both versions. These saved outputs have not been independently approved for meaning or voice quality.
The creator rejected the original After voice quality as robotic and less emotion-matched than Before.
The full test result report is results.html.</p>"""
with zipfile.ZipFile(root / "verification/before-after-recordings.zip", "w", zipfile.ZIP_STORED) as archive:
    archive.write(root / "verification/results.html", "results.html")
    for i, source in enumerate(before["inputs"], 1):
        path = root / source["path"]
        archive.write(path, f"originals/clip-{i}.mp4")
        comparison += f'<section><h2>Clip {i}: original</h2><video controls preload="none" src="originals/clip-{i}.mp4"></video></section>'
        for result in [r for r in after["results"] if r["case"].startswith(f"clip-{i}-")]:
            case = result["case"]
            comparison += f'<section><h2>{html.escape(case)}</h2><div class="pair">'
            for phase, item in [("before", baseline[case]), ("after", result)]:
                destination = f"{phase}/{case}.mp4"
                archive.write(root / item["output"], destination)
                comparison += f'<div><h3>{phase.title()}</h3><video controls preload="none" src="{destination}"></video></div>'
            comparison += "</div></section>"
    archive.writestr("listen.html", comparison + "</main></html>")
print("Saved verification/before-after-recordings.zip")

if corrected and corrected.get("finished_at"):
    comparison = """<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Before / corrected voices</title>
    <style>body{font:16px/1.5 system-ui;background:#faf7f0;color:#24173a;margin:24px}
    main{max-width:1000px;margin:auto}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px}
    video{width:100%;max-height:400px;background:#111}section{margin-bottom:36px}</style>
    <main><h1>Before / corrected recordings</h1><p>Extract this ZIP, then open listen.html.
    Original Before videos are unchanged. Corrected videos use restored expressive Gemini routing.
    They need a new listening review; improved naturalness and emotion matching are not claimed as passed.
    The rejected original After set remains in the separate before-after-recordings.zip.</p>"""
    with zipfile.ZipFile(root / "verification/voice-restoration-recordings.zip", "w", zipfile.ZIP_STORED) as archive:
        archive.write(root / "verification/results.html", "results.html")
        for i, source in enumerate(before["inputs"], 1):
            archive.write(root / source["path"], f"originals/clip-{i}.mp4")
            comparison += f'<section><h2>Clip {i}: original</h2><video controls preload="none" src="originals/clip-{i}.mp4"></video></section>'
            for result in [r for r in corrected_recordings.values() if r["case"].startswith(f"clip-{i}-")]:
                case = result["case"]
                comparison += f'<section><h2>{html.escape(case)}</h2><div class="pair">'
                for phase, item in [("before", baseline[case]), ("corrected", result)]:
                    comparison += f'<div><h3>{phase.title()}</h3>'
                    if item["status"] == "completed":
                        destination = f"{phase}/{case}.mp4"
                        archive.write(root / item["output"], destination)
                        comparison += f'<video controls preload="none" src="{destination}"></video>'
                    else:
                        comparison += "<p>Generation failed; see results.html.</p>"
                    comparison += "</div>"
                comparison += "</div></section>"
        archive.writestr("listen.html", comparison + "</main></html>")
        for phase, run in [("corrected", corrected), ("corrected-retry", retry)]:
            if run:
                archive.write(root / "verification/translation-regression" / phase / "manifest.json",
                              f"evidence/{phase}/manifest.json")
                for result in run["results"]:
                    archive.write(root / "verification/translation-regression" / phase / result["case"] / "report.json",
                                  f"evidence/{phase}/{result['case']}.json")
    print("Saved verification/voice-restoration-recordings.zip")
