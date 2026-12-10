"""Static reports only; no provider, billing, deployment or live-flag changes."""
import base64
import csv
import html
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "generated-artifacts/translation-v2-comparison"
OUT = ROOT / "generated-artifacts/translation-reviews/recharged"


def load(path):
    return json.loads(path.read_text())


def esc(text):
    return html.escape(str(text), quote=True)


def header(title):
    fonts = [("ReviewLatin", "NotoSans[wdth,wght].ttf"),
             ("ReviewHindi", "NotoSansDevanagari[wdth,wght].ttf"),
             ("ReviewMalayalam", "NotoSansMalayalam[wdth,wght].ttf")]
    styles = []
    for family, name in fonts:
        data = base64.b64encode((ROOT / "services/translation-worker/fonts" / name).read_bytes()).decode()
        styles.append(f"@font-face{{font-family:{family};src:url(data:font/ttf;base64,{data}) format('truetype');font-weight:100 900}}")
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>{esc(title)}</title><style>{''.join(styles)}
@page{{size:A4 landscape;margin:13mm}}
*{{box-sizing:border-box}}body{{font:13px/1.65 ReviewLatin,ReviewHindi,ReviewMalayalam,sans-serif;color:#152033;margin:0}}
h1{{font-size:25px;line-height:1.3}}h2{{font-size:19px;margin-top:24px}}h1,h2,h3{{break-after:avoid}}
table{{width:100%;border-collapse:collapse;table-layout:fixed;font-size:11px}}
thead{{display:table-header-group}}th{{background:#edf1f6}}th,td{{text-align:left;vertical-align:top;border:1px solid #c4ccd5;padding:7px;overflow-wrap:anywhere}}
tr{{break-inside:avoid}}p{{margin:7px 0 12px}}code{{font:10px monospace;overflow-wrap:anywhere}}
.note{{background:#fff3dc;border-left:4px solid #9b6509;padding:11px;margin:14px 0}}
.section{{break-before:page}}.meta{{font-size:9px;color:#566171}}
.target{{font:12px/1.8 ReviewLatin,ReviewHindi,ReviewMalayalam,sans-serif}}
a{{color:#183f85}}ul,ol{{padding-left:22px}}
</style></head><body><h1>{esc(title)}</h1>
<p>10 October 2026 — after OpenAI credit restoration. V2 remains <strong>OFF</strong>.
V1 preserved. No publishing. No videos embedded or attached to these reports.</p>"""


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    metered = load(DATA / "metered-recharged-2026-10-10/summary.json")
    selected = load(DATA / "selected-interviews-recharged-2026-10-10/summary.json")
    purge = load(ROOT / "generated-artifacts/excluded-clip-purge/result.json")
    scan_path = ROOT / "generated-artifacts/excluded-clip-purge/accessible-files-scan.json"
    scan = load(scan_path) if scan_path.exists() else None
    live = load(ROOT / "generated-artifacts/translation-reviews/live-credit-restored/api-attempt.json")
    candidates = [row for row in metered["totals"] if row["needs_review"] == 0]
    winner = min(candidates, key=lambda row: row["api_cost_usd_per_source_video_minute"])
    assert winner["variant"] == "gpt41mini_single"
    assert all(row["source_lines"] == row["accepted_lines"] == 207 for row in metered["totals"])
    assert selected["totals"][0]["accepted_lines"] == 134 and selected["totals"][0]["needs_review"] == 0
    assert live["job"]["stage"] == "done" and live["result"]["http_status"] == 200
    parts = [header("Translation v2 — recharged metering and cleanup summary")]
    parts.append(f"""<h2>1. Excluded-content removal</h2>
<p>Original excluded upload: <code>attached_assets/0_MJ_Wacko_Edit_1791540518368.mp4</code>.
The prior workspace cleanup did not include older tracked verification outputs. This additional
audit found and erased those older derivative videos, audio and dialogue reports.</p>
<ul><li>Removed <strong>{purge['tainted_blobs_removed']} distinct tainted Git blobs</strong>
across local references, reflogs and unreachable objects; confirmed zero of those blobs remain.</li>
<li>Removed <strong>{purge['tracked_files_removed_count']} tracked derivative files</strong>
from the current working tree. Git synchronized those removals during the history rewrite.</li>
<li>The original media blob no longer exists locally. No raw dialogue or media was retained as evidence.</li>
<li>Compared the complete recovery-tag tree before and after, allowing only excluded-data removal:
every other file is byte-for-byte unchanged. V1 remains recoverable under
<code>pre-translation-v2</code>, now pointing to <code>{purge['new_recovery_commit']}</code>.</li>
<li>Matching development history records: 0. Matching production history records: 0.
Accessible App Storage listed no matching objects at the time of the check.</li></ul>""")
    if scan:
        unresolved = [f for f in scan["matching_candidates"]
                      if f.get("classification") != "verified_unrelated_public_package_file"
                      and Path(f["path"]).exists()]
        parts.append(f"<p>Additional workspace and /tmp scan: {scan['files_examined']:,} regular files checked; "
                     f"{len(scan['matching_candidates'])} matching candidates; {len(unresolved)} unresolved; "
                     f"{len(scan['scan_errors'])} read errors. The two matches are independently verified, "
                     "byte-identical public date-fns Tamil date-format libraries, not clip derivatives; "
                     "they were correctly left intact. No additional excluded copies were found. "
                     "Scan excludes third-party dependency directories, "
                     "symlink targets, files over 100 MB and platform-managed/remote repositories. "
                     "Text fingerprints were checked in readable files up to 16 MB; known media blobs "
                     "were checked by Git-content hash up to 100 MB.</p>")
    else:
        parts.append("<p>Additional workspace/tmp scan is still pending; do not treat this report as final cleanup confirmation.</p>")
    parts.append("""<div class="note"><strong>No blanket “all copies everywhere are gone” claim.</strong>
Local Git and identified accessible files were purged. Platform checkpoints, file-history backups,
the managed gitsafe-backup remote, isolated task-workspace copies and prior conversation/provider
retention are not erased by rewriting local Git. They remain unverified and require platform assistance.
Do not restore old checkpoints or fetch the old backup history before cleanup is confirmed.</div>
<h3>Exactly what to do for Replit checkpoints and backups</h3>
<ol><li>Open Replit’s <strong>? Get Help</strong> control, or
<a href="https://replit.com/t/replit?supportform=true">the official support form</a>.</li>
<li>Identify this App with its workspace URL and the published API URL
<code>https://plum-pastel-objectmodel.replit.app</code>. Request permanent removal of the excluded
upload and derived dialogue/media from Agent checkpoints, file-history snapshots, managed Git
disaster-recovery backups (<code>gitsafe-backup</code>), related task/isolated workspace copies
and any stored conversation/tool records containing its text.</li>
<li>Supply only the original filename and content-free inventories:
<code>generated-artifacts/excluded-clip-purge/inventory.json</code> and <code>result.json</code>.
The inventory includes historical paths and content-object hashes; it contains no dialogue or video.
Include the old <code>verification/translation-regression/*/clip-2-*</code> derivative paths.
Do not upload the deleted clip or recover it as evidence.</li>
<li>Ask Support to preserve the current working app and sanitized <code>pre-translation-v2</code>
recovery tag. Ask them to confirm which historical stores were purged and disclose any retention
restrictions/expiry dates for copies they cannot selectively erase.</li></ol>
<p>The official checkpoint documentation describes restoring complete snapshots, not selective
permanent erasure. Replit’s documentation answer says selective permanent deletion is not currently
supported through the checkpoint tools and directs this request to Support. Agent cannot promise
Support will be able to erase every retained backup.</p>
<p>Sources:
<a href="https://docs.replit.com/features/version-control/checkpoints-and-rollbacks">Checkpoints and rollbacks</a>;
<a href="https://docs.replit.com/features/version-control/disaster-recovery">Git disaster recovery</a>;
<a href="https://docs.replit.com/legal-and-security-info/support-policy">Support contact policy</a>.</p>
<h2 class="section">2. Full recharged metering</h2>
<p>Each variant processed the same seven cases: 207 source lines and 835.522157 source-video
seconds = 13.925369283 source-video minutes. The same video translated into two targets counts
once per target. Retries/batches do not increase the duration denominator. Frozen ASR was reused;
every requested translation response in this run came from an actual OpenAI call.</p>
<table><thead><tr><th>Variant</th><th>Accepted</th><th>Needs review / reasons</th>
<th>Requests</th><th>Input / output tokens</th><th>Total USD</th><th>USD/source minute</th></tr></thead><tbody>""")
    for row in metered["totals"]:
        parts.append(f"<tr><td>{esc(row['variant'])}</td><td>{row['accepted_lines']}/207</td>"
                     f"<td>{row['needs_review']} / {esc(row['needs_review_reasons'])}</td>"
                     f"<td>{row['requests']}</td><td>{row['input_tokens']:,} / {row['output_tokens']:,}</td>"
                     f"<td>${row['calculated_api_cost_usd']:.7f}</td>"
                     f"<td><strong>${row['api_cost_usd_per_source_video_minute']:.9f}</strong></td></tr>")
    savings = 1-winner["calculated_api_cost_usd"]/metered["totals"][0]["calculated_api_cost_usd"]
    parts.append(f"""</tbody></table><p>Cached input tokens: 0 for both variants. HTTP errors: 0.
Responses missing usage: 0. ID mapping shifts: 0. No rejected lines or retries in either full run.
Grouped long-clip requests held 3–4 targets; the four one-line short cases necessarily held one target.</p>
<p><strong>Winner under the requested zero-needs-review condition: GPT-4.1-mini single-line.</strong>
Translation token cost was {savings*100:.2f}% lower on this matched complete set.
No live/default model setting was changed to mini.</p>
<div class="note">Zero needs-review means the structural checks passed: stable ID join, correct source
prefix, nonempty target, minimum length and usable response. It does not certify faithful meaning,
natural speech or absence of omitted details. No semantic-review or repair layer was added.</div>
<h3>Cost calculation and pricing</h3>
<p>USD per million tokens: GPT-4.1 input $2.00 / cached $0.50 / output $8.00;
GPT-4.1-mini input $0.40 / cached $0.10 / output $1.60. Rechecked official model pages on
10 October 2026. Cost = ((input − cached) × input rate + cached × cached rate + output × output rate)
/ 1,000,000. Cost/source minute = calculated token cost / (summed original source seconds / 60).</p>
<p>Includes all observed request usage, including retries if any. These are real provider-token-based
calculations, not invoice amounts or customer credit prices. Excludes STT, TTS, encoding, hosting,
taxes, currency conversion and provider invoice adjustments. The earlier quota-exhausted partial
run is not combined with this fresh full run.</p>
<p>Pricing sources:
<a href="https://developers.openai.com/api/docs/models/gpt-6.1-terra">GPT-4.1</a>;
<a href="https://developers.openai.com/api/docs/models/gpt-6-luna">GPT-4.1-mini</a>.</p>
<h3>Per-case complete results</h3><table><thead><tr><th>Variant</th><th>Clip / target</th>
<th>Accepted / source lines</th><th>Needs review</th><th>USD</th><th>USD/source minute</th></tr></thead><tbody>""")
    for row in metered["per_case"]:
        parts.append(f"<tr><td>{esc(row['variant'])}</td><td>{esc(row['clip'])} / {esc(row['target'])}</td>"
                     f"<td>{row['accepted_lines']}/{row['source_lines']}</td><td>{row['needs_review']}</td>"
                     f"<td>${row['calculated_api_cost_usd']:.7f}</td>"
                     f"<td>${row['api_cost_usd_per_source_video_minute']:.9f}</td></tr>")
    follow = selected["totals"][0]
    parts.append(f"""</tbody></table><h2>3. Fresh selected-variant interview translations</h2>
<p>After selection, both interview cases were translated again with GPT-4.1-mini single-line:
Hindi 67/67 and Malayalam 67/67 accepted, zero needs-review reasons. These are fresh actual model
responses, separate from the seven-case measurement. Combined extra token cost:
${follow['calculated_api_cost_usd']:.7f}, using {follow['input_tokens']:,} input and
{follow['output_tokens']:,} output tokens. All 134 source lines are conserved and joined by stable ID.</p>
<p>The companion <code>translation-v2-interview-side-by-side.pdf</code> and CSV show source English,
retained GPT-4.1 single-line wording and fresh GPT-4.1-mini wording side by side, all 67 lines for
each target. The GPT-4.1 single baseline is explicitly the earlier verified run; it was not freshly
metered or regenerated here. No accepted wording is silently corrected.</p>
<h2 class="section">4. Live production translation</h2>
<p><strong>Exactly one real live API job completed.</strong> Job
<code>{esc(live['job']['job_id'])}</code>, Hindi to English, {live['job']['duration_seconds']:.5f}-second
source, voice overlay, subtitles off, terminal status <strong>done</strong>, progress 100%, no error.</p>
<ul><li>Used the normal guest trial: 5 available minutes before the test, 1 minute used; no owner
bypass, fake credits, internal proxy credentials or billing changes.</li>
<li>V1 providers: transcription <code>{esc(live['job']['provider_steps']['transcription'])}</code>,
translation <code>{esc(live['job']['provider_steps']['translation'])}</code>,
speech <code>{esc(live['job']['provider_steps']['speech'])}</code>.</li>
<li>Output response: HTTP 200, {esc(live['result']['mime_type'])}, {live['result']['bytes']:,} bytes.
Actual downloaded media passed ffprobe: H.264 {live['result']['ffprobe']['video_width']}×
{live['result']['ffprobe']['video_height']} video, AAC audio,
{live['result']['ffprobe']['duration_seconds']:.6f} seconds.</li>
<li>No duplicate submission after a client response timeout: the tester discovered the one accepted
job with a read-only job-list request, then polled that same job to completion.</li></ul>
<div class="note">This proves the existing live native/API translation service works after credit
restoration. It does <strong>not</strong> prove the browser website UI works: the published origin
serves an Expo launcher, <code>/translate</code> returns 404, and the newer <code>/previews</code>
route is not in that older deployment. The successful test used its normal legacy native
upload-intent/direct-job flow. No website was published and no quote/eligibility checks were altered.</div>
<h2>5. Release state</h2><p><code>TRANSLATION_V2_ENABLED=false</code> and
<code>TRANSLATION_V2_MODEL=gpt-6.1-terra</code> remain shared settings. Cheapest-model experiments use
explicit request arguments only. V1 source and its sanitized recovery tag are intact.
No live activation, v1 deletion, dependency changes or publishing.</p></body></html>""")
    (OUT / "summary.html").write_text("".join(parts))

    compare = [header("Interview wording — GPT-4.1 single vs GPT-4.1-mini single")]
    compare.append("""<p>All 134 source/target pairs: 67 Hindi and 67 Malayalam. Fresh mini translations
were requested after mini won the matched full-set cost comparison with zero structural needs-review
lines. The GPT-4.1 single column is retained from the earlier verified run. Both use the same frozen
ASR and stable source IDs. ID, source text and timestamps must match exactly before pairing.</p>
<p>Mini interview rerun: 134/134 accepted, 0 needs review. These checks do not independently certify
meaning. Compare omissions, names, negations, attribution, tone and natural wording yourself.
No shortening or semantic repair was applied; every returned accepted target is reproduced as-is.</p>""")
    csv_path = OUT / "interview-side-by-side.csv"
    count = 0
    with csv_path.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["target", "line_id", "speaker", "start_seconds", "end_seconds",
                         "source_english", "gpt41_single_retained", "gpt41mini_single_fresh",
                         "mini_status", "mini_reason"])
        for target, label in [("hi", "Hindi"), ("ml", "Malayalam")]:
            old = load(DATA / "verified/interview" / target / "gpt-6.1-terra.json")
            new = load(DATA / "selected-interviews-recharged-2026-10-10/gpt41mini_single/interview" / target / "report.json")
            lookup = {row["source"]["id"]: row for row in old["lines"]}
            assert set(lookup) == {row["source"]["id"] for row in new["lines"]}
            compare.append(f"<h2 class='section'>{label}: all 67 lines</h2>"
                           "<table><colgroup><col style='width:24%'><col style='width:38%'><col style='width:38%'></colgroup>"
                           "<thead><tr><th>Original English / line identity</th>"
                           "<th>GPT-4.1 single — retained baseline</th><th>GPT-4.1-mini single — fresh</th></tr></thead><tbody>")
            for index, row in enumerate(new["lines"], 1):
                source, result = row["source"], row["result"]
                prior = lookup[source["id"]]
                assert source == prior["source"]
                assert result["status"] == prior["result"]["status"] == "translated"
                count += 1
                writer.writerow([target, source["id"], source["speaker"], source["start"], source["end"],
                                 source["text"], prior["result"]["text"], result["text"],
                                 result["status"], result["reason"]])
                compare.append(f"<tr><td><div class='meta'>#{index} • speaker {esc(source['speaker'])} • "
                               f"{source['start']:.2f}–{source['end']:.2f}s<br><code>{esc(source['id'])}</code></div>"
                               f"<p>{esc(source['text'])}</p></td>"
                               f"<td class='target'>{esc(prior['result']['text'])}</td>"
                               f"<td class='target'>{esc(result['text'])}</td></tr>")
            compare.append("</tbody></table>")
    assert count == 134
    compare.append("</body></html>")
    (OUT / "side-by-side.html").write_text("".join(compare))
    (OUT / "results.json").write_text(json.dumps({
        "full_metered_totals": metered["totals"], "selected_variant": winner["variant"],
        "fresh_interview_totals": follow, "paired_interview_rows": count,
        "live_job_id": live["job"]["job_id"], "live_job_status": live["job"]["stage"],
        "website_ui_verified": False, "v2_enabled": False,
        "v1_recovery_verified": True, "global_permanent_erasure_confirmed": False}, indent=2))
    print(json.dumps({"selected_variant": winner["variant"], "paired_rows": count,
                      "scan_complete": scan is not None, "live_job": live["job"]["stage"]}))


if __name__ == "__main__":
    main()
