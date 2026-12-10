"""Render retained measurements and voiced evidence; no API or billing calls."""
import csv
import html
import importlib.util
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "generated-artifacts/translation-v2-comparison"
OUT = ROOT / "generated-artifacts/translation-reviews/gpt41-grouped-development-2026-10-10"
METER = DATA / "gpt41-group-sizes-prefix-echo-2026-10-10"
INITIAL = DATA / "gpt41-group-sizes-gender-2026-10-10"


def read(path):
    return json.loads(path.read_text())


def esc(value):
    return html.escape(str(value), quote=True)


def main():
    meter = read(METER / "summary.json")
    voices = read(OUT / "summary.json")
    assert len(voices) == 7
    assert len(meter["per_case"]) == 14
    tests = read(OUT / "unit-tests.json")
    variants = {r["variant"]: r for r in meter["totals"]}
    small, large = variants["gpt41_grouped"], variants["gpt41_grouped_6_8"]
    saving = 100 * (1 - large["calculated_api_cost_usd"] / small["calculated_api_cost_usd"])
    spec = importlib.util.spec_from_file_location("report_styles", ROOT / "scripts/translation-v2-recharged-report.py")
    style = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(style)
    header = style.header("Translation v2 — development voices and GPT-4.1 grouping")
    header = re.sub(r"<p>10 October 2026.*?</p>", """<p>10 October 2026 — development v2 ON;
production v2 OFF. GPT-4.1 grouped 3–4 is the default. V1 remains intact. Nothing published.</p>""",
                    header, count=1, flags=re.S)
    success = sum(r["status"] == "completed" for r in voices)
    parts = [header, f"""<h2>Decision summary</h2>
<p><strong>Keep GPT-4.1, not mini.</strong> The creator rejected mini after finding reversed negation,
wrong meaning, wrong gender and adult “guys” translated as boys/children, despite zero structural flags.
The new prompt carries each speaker's detected gender and uses it for first-person agreement.
Referenced or addressed people retain their own gender from source/context; unknown gender is not guessed.</p>
<p>Default remains <strong>3–4 lines</strong>. Experimental 6–8 is <strong>{saving:.2f}% cheaper</strong>
in this fresh measured set. This is not independent evidence that its meaning is equally accurate.</p>
<div class="note"><strong>Zero structural flags is not a meaning guarantee.</strong> ID-set,
source-prefix, nonempty-text and half-length checks do not verify semantic accuracy.
Listen to the recordings and inspect the side-by-side text before release approval.</div>
<h2>Final metering — same seven clip/target cases, same frozen ASR</h2>
<table><thead><tr><th>GPT-4.1 grouping</th><th>Accepted / source lines</th><th>Needs review</th>
<th>Requests</th><th>Total translation cost USD</th><th>USD / source-minute</th></tr></thead><tbody>"""]
    for label, row in [("3–4 (default)", small), ("6–8 (experimental)", large)]:
        parts.append(f"<tr><td>{label}</td><td>{row['accepted_lines']} / {row['source_lines']}</td>"
                     f"<td>{row['needs_review']}</td><td>{row['requests']}</td>"
                     f"<td>${row['calculated_api_cost_usd']:.6f}</td>"
                     f"<td>${row['api_cost_usd_per_source_video_minute']:.9f}</td></tr>")
    parts.append(f"""</tbody></table><p>Denominator: {small['source_video_seconds']/60:.6f} original source-minutes
across seven translations, each clip/target counted once. Source durations include both targets for reused clips.
Costs use actual API prompt, cached-input and completion token usage, including retries:
$2 / million uncached input tokens, $0.50 / million cached input tokens, $8 / million output tokens.
STT, TTS, mixing, storage, hosting, tax and currency conversion are excluded.</p>
<p>Long recordings use actual 3–4-line groups for the default and 7–8-line groups for the 6–8 setting.
The four short clip/target cases contain one line each, so both settings use a one-line request.
Context is read-only. Outputs are joined by stable IDs; retries send only failed targets.</p>
<h3>Per-case final costs and flags</h3><table><thead><tr><th>Case / target</th><th>Lines</th>
<th>3–4 USD / source-minute</th><th>3–4 flags</th><th>6–8 USD / source-minute</th><th>6–8 flags</th></tr></thead><tbody>""")
    rows = {(r["variant"], r["clip"], r["target"]): r for r in meter["per_case"]}
    for a in [r for r in meter["per_case"] if r["variant"] == "gpt41_grouped"]:
        b = rows["gpt41_grouped_6_8", a["clip"], a["target"]]
        parts.append(f"<tr><td>{esc(a['clip'])} → {esc(a['target'])}</td><td>{a['source_lines']}</td>"
                     f"<td>${a['api_cost_usd_per_source_video_minute']:.9f}</td><td>{a['needs_review']}</td>"
                     f"<td>${b['api_cost_usd_per_source_video_minute']:.9f}</td><td>{b['needs_review']}</td></tr>")
    parts.append(f"""</tbody></table><h2>Fresh voiced pipeline: {success} / 7 completed</h2>
<p>Real extraction, automatic language detection, fresh STT, grouped GPT-4.1 translation,
existing voice generation, placement and final video/audio mux. No frozen-ASR or cached-translation
listening helper was substituted. Offline development runs do not enter customer billing,
history or live storage. This is not the authenticated website browser test.</p>
<table><thead><tr><th>Case / target</th><th>Status / attempt</th><th>Finished voices / lines</th>
<th>Source → output seconds</th><th>Overlaps / max speed</th><th>Error</th></tr></thead><tbody>""")
    for r in voices:
        output_duration = f"{r['output_duration_seconds']:.2f}" if r["output_duration_seconds"] else "—"
        parts.append(f"<tr><td>{esc(r['case'])} → {esc(r['target'])}</td>"
                     f"<td>{esc(r['status'])} / {r.get('attempt',1)}</td>"
                     f"<td>{r['completed_lines']} / {r['source_lines']}</td>"
                     f"<td>{r['source_duration_seconds']:.2f} → {output_duration}</td>"
                     f"<td>{r['voice_overlaps']} / {r['max_tempo']:.2f}×</td><td>{esc(r['error'] or 'None')}</td></tr>")
    parts.append(f"""</tbody></table><p>Completed files passed stream, whole-line, end-duration,
no-overlap, 0.15-second minimum-gap, maximum 1.3× speed and no-shortening checks.
Videos are delivered separately in the chat/Library, not embedded in this document.</p>
<h3>Issues retained, not hidden</h3><p>The first metering pass had two exact-source-prefix failures
in each group size. Both first short voiced targets were stopped before speech. Target payloads now
supply the original first-four-word array for verbatim echo; the strict validator remains unchanged.
The complete seven-case metering set was rerun after that fix and failed voiced cases were retried.
Unchanged successful voice placement/mixing checks were retained rather than regenerated.</p>
<p>The first Hindi-interview voice attempt stopped after 20/67 lines with Google HTTP 499.
Its failed evidence is retained. A fresh targeted retry uses the unchanged voice provider and
backoff policy; the table above shows the actual final outcome, not assumed success.</p>
<p>Automated Python suite: <strong>{tests['tests_run']} tests, {tests['failures']} failures,
{tests['errors']} errors</strong>. Original audio/STT/provider/timing/billing/storage/subtitle/deletion
stages remain unchanged by the grouped translation work.</p>
<h2>Release gate</h2><ol><li>Creator reviews these development voices and chooses/approves the grouping.</li>
<li>Only after approval: prepare website publication and browser-test anyvideotranslate.com:
sign in → upload → translate → watch → download → delete. Confirm deployed/workspace agreement.</li>
<li>Only after that succeeds: remove v1 splitting/translation and its meaning-review,
adjudication and repair modules; run tests. None of those removals has happened.</li></ol>""")
    with (OUT / "group-size-side-by-side.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["language", "line_number", "line_id", "speaker", "detected_gender",
                         "source", "gpt41_group_3_4", "gpt41_group_6_8", "flags_3_4", "flags_6_8"])
        for target, language in [("hi", "Hindi"), ("ml", "Malayalam")]:
            a = read(METER / "gpt41_grouped/interview" / target / "report.json")
            b = read(METER / "gpt41_grouped_6_8/interview" / target / "report.json")
            by_id = {row["source"]["id"]: row for row in b["lines"]}
            assert set(by_id) == {row["source"]["id"] for row in a["lines"]}
            parts.append(f'<div class="section"><h2>{language}: 3–4 versus 6–8</h2>'
                         "<p>Frozen source ASR for a fair grouping comparison; fresh voiced ASR can differ. "
                         "These are the model's full accepted targets, without semantic repair or shortening.</p>"
                         "<table><thead><tr><th style='width:8%'>Line / speaker</th><th style='width:30%'>English source</th>"
                         "<th>GPT-4.1 groups 3–4</th><th>GPT-4.1 groups 6–8</th></tr></thead><tbody>")
            for index, row in enumerate(a["lines"], 1):
                source, ra, rb = row["source"], row["result"], by_id[row["source"]["id"]]["result"]
                assert source["text"] == by_id[source["id"]]["source"]["text"]
                writer.writerow([language, index, source["id"], source["speaker"], source["gender"],
                                 source["text"], ra["text"], rb["text"], ra["reason"], rb["reason"]])
                parts.append(f"<tr><td>{index}<br>S{esc(source['speaker'])}<br>{esc(source['gender'])}</td>"
                             f"<td>{esc(source['text'])}</td><td class='target'>{esc(ra['text'] or ra['reason'])}</td>"
                             f"<td class='target'>{esc(rb['text'] or rb['reason'])}</td></tr>")
            parts.append("</tbody></table></div>")
    parts.append("</body></html>")
    document = "".join(parts)
    assert len(document.encode()) <= 5_242_880
    (OUT / "development-results.html").write_text(document)
    (OUT / "results.json").write_text(json.dumps({
        "default": {"model": "gpt-6.1-terra", "mode": "grouped", "group_size": [3,4]},
        "development_enabled": True, "production_enabled": False, "metering": meter["totals"],
        "initial_metering": read(INITIAL / "summary.json")["totals"], "voices": voices,
        "tests": tests, "website_browser_verified": False, "v1_removed": False,
        "requires_creator_approval": True}, ensure_ascii=False, indent=2))
    print(json.dumps({"voice_cases_completed": success, "html_bytes": len(document.encode()),
                      "paired_interview_rows": 134, "saving_percent": saving}, indent=2))


if __name__ == "__main__":
    main()
