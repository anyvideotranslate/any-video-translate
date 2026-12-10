"""Summarize bounded deletion, incomplete metering and complete listening assets."""
from pathlib import Path
import csv
import html
import json

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "generated-artifacts/translation-v2-comparison"
OUT = ROOT / "generated-artifacts/translation-v2-followup"


def esc(x):
    return html.escape(str(x), quote=True)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    costs = json.loads((DATA / "metered/summary.json").read_text())
    deletion = json.loads((ROOT / "generated-artifacts/excluded-clip-deletion.json").read_text())
    videos = json.loads((ROOT / "generated-artifacts/translation-v2-listening/summary.json").read_text())
    parts = ["""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Translation v2 — deletion, measured costs and listening videos</title>
<style>@page{size:A4;margin:16mm}body{font:14px/1.55 Arial,sans-serif;color:#172033;max-width:1050px;margin:auto;padding:24px}
h1{font-size:28px}h2{font-size:21px;margin-top:30px}h1,h2{break-after:avoid}
table{border-collapse:collapse;width:100%;font-size:12px}thead{display:table-header-group}
td,th{border:1px solid #bcc6d2;padding:8px;text-align:left;overflow-wrap:anywhere}th{background:#edf1f6}tr{break-inside:avoid}
.note{background:#fff3df;border-left:4px solid #98600a;padding:14px}code{overflow-wrap:anywhere;font-size:11px}
@media print{body{padding:0}}</style></head><body>
<h1>Translation v2: deletion, measured costs and listening videos</h1>
<p>10 October 2026. Selected model: <strong>gpt-6.1-terra</strong>. V2 stays <strong>OFF</strong>.
No publishing, no activation, and no v1 deletion.</p>
<h2>1. Excluded clip cleanup</h2>
<p>The excluded upload was <code>attached_assets/0_MJ_Wacko_Edit_1791540518368.mp4</code>
(MJ Wacko Edit). Classification is supported by explicit sexual descriptions involving children
in the saved transcript. No passages are reproduced or retained in this report.</p>
<p>Deleted 8 accessible files (28,825,774 bytes), including the uploaded file, two source copies,
two dubbed outputs, two transcript/translation reports, and the mixed saved-translations JSON.
Removed three matching development history rows; matching feedback rows: zero.
The accessible App Storage bucket listed no matching objects; production history had no filename match.
Matching case/input records were removed from five test manifests. No excluded-clip dialogue was
found in the accessible PDFs or other scanned reports/logs.</p>
<div class="note"><strong>Permanent erasure is NOT fully confirmed.</strong> The uploaded file is
still referenced by historical Git commits, including the recovery tag. Deleting the working file
does not erase old Git objects, Replit checkpoints/backups, prior chat/tool records, provider-side
retention or copies downloaded elsewhere. No Git history was rewritten and no recovery point was
silently destroyed. Those external/historical copies require separate cleanup. Do not restore
or retain the excluded clip as evidence.</div>
<h3>Accessible files deleted</h3><ul>"""]
    for item in deletion["deleted_files"]:
        parts.append(f"<li><code>{esc(item['path'])}</code> — {item['bytes']:,} bytes</li>")
    parts.append("""</ul><h2>2. Actual token metering: incomplete comparison</h2>
<div class="note"><strong>OpenAI credit balance exhausted.</strong> A verification request returned
HTTP 429, error code <code>credit_balance_exhausted</code>, type <code>insufficient_quota</code>.
Further OpenAI calls were stopped. The table below is partial measured usage, not a fair
completed-model comparison. All final needs-review flags in these metered runs are HTTP 429 failures;
they are not semantic error counts. Zero ID joins still does not establish correct meaning.</div>
<p>The previous approved text run did not retain token usage, so these were fresh metered reruns.
Each variant attempted the same seven clip/target cases: 207 source lines and 835.522157 source-video
seconds (13.925369 minutes). Each target counts as one translation; retries do not inflate minutes.
Grouped mode uses 3–4 adjacent targets in the long clips, the same ID/prefix/length guards, at most
five concurrent requests and two total attempts per line. One-line short clips cannot exercise
3–4-line batching. Grouped mode remains a test-only experiment.</p>
<table><thead><tr><th>Variant</th><th>Accepted / 207</th><th>Needs review (429)</th>
<th>Input tokens</th><th>Output tokens</th><th>Measured partial USD</th></tr></thead><tbody>""")
    for row in costs["totals"]:
        parts.append(f"<tr><td>{esc(row['variant'])}</td><td>{207-row['needs_review']}</td>"
                     f"<td>{row['needs_review']}</td><td>{row['input_tokens']:,}</td>"
                     f"<td>{row['output_tokens']:,}</td><td>${row['calculated_api_cost_usd']:.7f}</td></tr>")
    parts.append("""</tbody></table>
<p>No full-set cost/minute is certified because many lines were not translated. Dividing these
partial spends by the full set would understate the cost of a completed translation.
Cached input tokens were zero in the observed responses. HTTP errors lacked token usage and are
reported separately rather than assigned invented usage. Provider invoice discounts/taxes may differ.</p>
<h3>Real cost/minute on completed cases only</h3>
<p>These figures use measured prompt/completion tokens and the original video's duration, not the
dubbed output's extended duration. Case sets differ between variants, so do not compare their
weighted averages as if they were the same workload.</p>
<table><thead><tr><th>Variant</th><th>Completed cases</th><th>Source minutes</th>
<th>Measured USD</th><th>USD/source minute</th></tr></thead><tbody>""")
    complete_totals = []
    for row in costs["totals"]:
        complete = [r for r in costs["per_case"] if r["variant"] == row["variant"] and r["needs_review"] == 0]
        seconds = sum(r["source_video_seconds"] for r in complete)
        dollars = sum(r["calculated_api_cost_usd"] for r in complete)
        item = {"variant": row["variant"], "completed_cases": len(complete),
                "source_minutes": seconds/60, "cost_usd": dollars,
                "cost_usd_per_minute": dollars/(seconds/60) if seconds else None}
        complete_totals.append(item)
        names = ", ".join(f"{r['clip']} to {r['target']}" for r in complete)
        parts.append(f"<tr><td>{esc(row['variant'])}<br>{esc(names)}</td><td>{len(complete)}</td>"
                     f"<td>{seconds/60:.6f}</td><td>${dollars:.7f}</td>"
                     f"<td>${item['cost_usd_per_minute']:.6f}</td></tr>")
    parts.append("""</tbody></table><p>For the completed 137.248435-second interview to Hindi,
GPT-4.1 single-line translation cost $0.087998, or <strong>$0.038470 per source-video minute</strong>.
For the matched two completed short English cases only: GPT-4.1 cost $0.008658/min,
GPT-4.1-mini $0.001661/min. This does not establish their relative Hindi/Tamil quality or full-set cost.</p>
<p>Standard rates verified on official model pages on 10 October 2026, USD per million tokens:
GPT-4.1 input $2.00, cached input $0.50, output $8.00; GPT-4.1-mini input $0.40,
cached input $0.10, output $1.60. Formula: ((input − cached) × input rate + cached × cached
rate + output × output rate) / 1,000,000. Includes retry token usage when supplied by the provider.
Excludes STT, TTS, video processing, hosting, tax and currency conversion.</p>
<p>Sources: <a href="https://developers.openai.com/api/docs/models/gpt-6.1-terra">GPT-4.1 pricing</a>;
<a href="https://developers.openai.com/api/docs/models/gpt-6-luna">GPT-4.1-mini pricing</a>.</p>
<h3>Per-case metered results</h3><table><thead><tr><th>Variant / case / target</th>
<th>Needs review</th><th>Measured USD</th><th>Complete?</th></tr></thead><tbody>""")
    for row in costs["per_case"]:
        parts.append(f"<tr><td>{esc(row['variant'])} / {esc(row['clip'])} / {esc(row['target'])}</td>"
                     f"<td>{row['needs_review']}</td><td>${row['calculated_api_cost_usd']:.7f}</td>"
                     f"<td>{'Yes' if row['needs_review']==0 else 'No — quota failures'}</td></tr>")
    parts.append("""</tbody></table><h2>3. Full listening videos</h2>
<p>All five videos completed using the approved, previously validated GPT-4.1 translations and
frozen ASR, without any new OpenAI calls. The existing extraction, Gemini voice generation,
no-overlap placement and audio/video mixing actually ran. Original audio is retained at the
existing quiet background level. No live customer billing/history/storage was used.
These are real listening outputs, not a new successful metered translation run.</p>
<table><thead><tr><th>Clip / target</th><th>Completed lines</th><th>Output seconds</th>
<th>Max tempo</th><th>Overlaps</th><th>Shortened</th></tr></thead><tbody>""")
    for row in videos:
        parts.append(f"<tr><td>{esc(row['clip'])} / {esc(row['target'])}</td>"
                     f"<td>{row['completed_lines']}/{row['source_lines']}</td>"
                     f"<td>{row['output_duration_seconds']:.3f}</td><td>{row['max_tempo']:.6f}×</td>"
                     f"<td>{row['voice_overlaps']}</td><td>{row['timing_stats']['shortened_lines']}</td></tr>")
    parts.append("</tbody></table><h3>Video file paths</h3><ul>")
    for row in videos:
        parts.append(f"<li><code>{esc(row['output'])}</code></li>")
    parts.append("""</ul><p>Slow Hindi: all 69 lines, full 522.909 seconds, maximum drift 0.14825 seconds,
10 accelerated lines, 9 slightly shifted lines, no shortening or overlaps. Short clips can extend
their final frame rather than truncate speech. Naturalness, exact spoken meaning and voice/emotion
quality require creator listening approval; successful timing checks do not certify these.</p>
<h2>4. Release state</h2><p><code>TRANSLATION_V2_MODEL=gpt-6.1-terra</code>;
<code>TRANSLATION_V2_ENABLED=false</code>. Development backend restarted with no active jobs,
health checks pass, website renders, and 214 Python tests pass. V1 remains intact and nothing was
published. Full metering needs restored OpenAI credits; permanent historical erasure needs
separate safe cleanup. Do not activate v2 or delete v1 without creator approval.</p></body></html>""")
    (OUT / "report.html").write_text("".join(parts))
    with (OUT / "metered-source-target-pairs.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["variant", "model", "clip", "target", "line_id", "start", "end",
                         "source", "translation", "status", "reason", "attempts"])
        for row in costs["per_case"]:
            report = json.loads((DATA / "metered" / row["variant"] / row["clip"] / row["target"] / "report.json").read_text())
            for line in report["lines"]:
                s, r = line["source"], line["result"]
                writer.writerow([row["variant"], row["model"], row["clip"], row["target"], s["id"],
                                 s["start"], s["end"], s["text"], r["text"], r["status"],
                                 r["reason"], len(r["attempts"])])
    # Retain raw usage/response IDs, not rejected candidate content.
    for path in (DATA / "metered").glob("*/*/*/requests/*.json"):
        request = json.loads(path.read_text())
        response = request.get("provider_response")
        if response:
            request["provider_response"] = {k: response[k] for k in
                ("id", "model", "usage", "object", "system_fingerprint", "error") if k in response}
            path.write_text(json.dumps(request, ensure_ascii=False, indent=2))
    (OUT / "completed-case-costs.json").write_text(json.dumps(complete_totals, indent=2))
    print(json.dumps({"completed_case_costs": complete_totals, "report": str(OUT / "report.html")}, indent=2))


if __name__ == "__main__":
    main()
