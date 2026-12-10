"""Export the retained text comparison without claiming verified audio/meaning."""
import csv
import hashlib
import html
import json
from pathlib import Path
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "generated-artifacts/translation-v2-comparison"
MODELS = ["gpt-6-luna", "gpt-6.1-terra", "gemini-2.5-flash"]


def load(path):
    return json.loads(path.read_text())


def escape(value):
    return html.escape(str(value), quote=True)


def canonical(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold()
                   if c.isalnum() or unicodedata.category(c).startswith("M"))


def main():
    summary = load(DATA / "verified/summary.json")
    by_case = {}
    for row in summary:
        by_case.setdefault((row["clip"], row["target"]), {})[row["model"]] = row
    totals = {model: sum(r["needs_review"] for r in summary if r["model"] == model) for model in MODELS}
    parts = ["""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Translation v2 — retained comparison</title>
<style>
body{font:16px/1.55 system-ui,sans-serif;color:#182234;background:#f4f6fa;margin:0}
main{max-width:1440px;margin:auto;padding:32px}h1{font-size:34px;line-height:1.15}
h2{margin-top:36px}a{color:#194fa5}table{border-collapse:collapse;width:100%;background:white}
th,td{text-align:left;vertical-align:top;border:1px solid #dbe1eb;padding:12px}
th{background:#e9edf4}td{overflow-wrap:anywhere}.scroll{overflow-x:auto}
.pairs{min-width:1050px;table-layout:fixed}.pairs td{width:25%}
.meta{font-size:12px;color:#617088;display:block;margin-bottom:10px}
.flag{color:#9d3b00;background:#fff3df;padding:8px;display:block}
.note{background:white;border-left:4px solid #3566b0;padding:16px;margin:20px 0}
.warning{border-left-color:#a96700}summary{cursor:pointer;font-weight:650;padding:16px;background:#e9edf4}
details{margin:20px 0}nav{display:flex;flex-wrap:wrap;gap:16px}
input{padding:10px;border:1px solid #aebacd;border-radius:4px;width:min(600px,85%)}
code{font-size:12px}pre{white-space:pre-wrap;font-size:12px}
@media(max-width:650px){main{padding:18px}h1{font-size:28px}}
@media print{input,nav{display:none}details{display:block}main{padding:0}}
</style></head><body><main>
<p>10 October 2026 · Frozen ASR / text-stage experiment · Default switch OFF</p>
<h1>GPT-4.1 passes the requested simple checks;<br>meaning approval is still pending</h1>
<div class="note warning"><strong>Not a release approval.</strong> These runs compare text only.
No new dubbed videos were generated, and natural delivery/audio quality has not been verified.
Zero ID-join shifts does not prove zero meaning shifts or omissions.
V2 is off; nothing was published or deleted.</div>
<p>Seven clip/target cases, three model options, 207 reconstructed source lines per model.
Rejected candidates are deliberately withheld. All source/usable target pairs are below.</p>"""]
    parts.append("<table><tr><th>Model</th><th>Source lines</th><th>Needs review</th><th>ID-join shifts</th><th>Omissions / meaning shifts</th></tr>")
    for model in MODELS:
        parts.append(f"<tr><td>{escape(model)}</td><td>207</td><td>{totals[model]}</td>"
                     "<td>0</td><td>Not fully verified; no zero-error claim</td></tr>")
    parts.append("""</table><h2>What this proves — and what it does not</h2><ul>
<li><strong>206 automated Python tests pass:</strong> routing defaults off, ID joining, context limits,
five-request concurrency, two-attempt limit, rejected-text withholding, source metadata preservation,
v2-only 1.3x maximum speedup, no shortening and no overlapping placement.</li>
<li>STT was run before changing the existing pipeline; original clip hashes, raw provider responses,
source/config hashes and v1 failures were retained. V2 uses that same captured ASR, not new recognition.</li>
<li>Length means non-whitespace Unicode characters, with expected-length ratio 1.0 and a 50% cutoff.
This is an explicit heuristic, not a semantic validator; it needs wider language-pair calibration.</li>
<li>Some Sarvam “words” are whole paragraphs. They remain intact; no word times are invented.
Overlong coarse chunks/no usable pauses are flagged rather than split arbitrarily.</li>
<li>The independent AI meaning screen was inconclusive: some claimed full-review counts did not match
the accepted-line counts, and some suggested “omissions” were equivalent wording.
Those claims were not promoted into certified metrics. Human/audio review remains necessary.</li>
<li>One explicit-content clip involving minors was excluded from regeneration. Accessible clip data
and derived content were deleted at the creator's request; this exclusion is not a passed test.</li></ul>
<h2>Recovery and version boundaries</h2>
<p>Code recovery tag: <strong>pre-translation-v2</strong>,
<code>f9e19bc65ea614b8ed9941181bbdcc371b58c943</code>. This is not a database checkpoint.
The exact production source commit remains unverified, as previously disclosed and accepted.
The current v1 workspace baseline includes review layers absent from the earlier audited live job.
The earlier Hindi job had 16 entries with at least nine obvious omission/wrong-segment issues;
the new frozen baseline has 17 entries and is not the identical deployed run.</p>
<h2>Confirmed v1 Hindi misplacement examples</h2>
<p>These are two directly inspected wrong-target entries, not a claim that the remaining baseline
entries are correct. The first also omits substantive source dialogue.</p>""")
    interview = load(DATA / "before/interview/report.json")
    hindi = next(r for r in interview["results"] if r["target"] == "hi")
    parts.append("<table><tr><th>Source entry</th><th>Saved v1 target</th><th>Finding</th></tr>")
    for index in [13, 15]:
        parts.append(f"<tr><td>{escape(interview['utterances'][index]['text'])}</td>"
                     f"<td>{escape(hindi['translations'][index])}</td>"
                     "<td>Repeats earlier entry 11 dialogue instead of this source.</td></tr>")
    parts.append("</table><h2>Per-clip results</h2><nav>")
    for index, (case, target) in enumerate(by_case):
        parts.append(f'<a href="#case-{index}">{escape(case)} → {escape(target)}</a>')
    parts.append("</nav><p><label>Find a word or stable line ID: <input id='find' type='search' placeholder='Filter visible source/target rows'></label></p>")
    csv_rows = []
    provenance = {}
    for index, ((case, target), models) in enumerate(by_case.items()):
        before = load(DATA / "before" / case / "report.json")
        baseline = next(r for r in before["results"] if r["target"] == target)
        reports = {m: load(DATA / "verified" / case / target / (m + ".json")) for m in MODELS}
        first = reports[MODELS[0]]["lines"]
        source_matches = canonical(" ".join(u["text"] for u in before["utterances"])) == canonical(
            " ".join(l["source"]["text"] for l in first))
        provenance[f"{case}|{target}"] = {"source_content_conserved": source_matches,
                                         "lines": len(first)}
        parts.append(f"<section id='case-{index}'><h2>{escape(case)} → {escape(target)}</h2>")
        parts.append(f"<p>V1 status: <strong>{escape(baseline['status'])}</strong>; "
                     f"{len(before['utterances'])} old entries → {len(first)} v2 entries. "
                     f"Canonical source-content conservation: <strong>{'exact match' if source_matches else 'not an exact match; inspect source timings'}</strong>.</p>")
        parts.append("<table><tr><th>Version/model</th><th>Needs review</th><th>ID shifts</th><th>Meaning shifts</th><th>Omissions</th></tr>")
        parts.append(f"<tr><td>V1 workspace baseline</td><td>Not this validation design</td><td>Not measured</td>"
                     f"<td>{'At least 2 confirmed' if case == 'interview' and target == 'hi' else 'Not fully verified / no completed output'}</td>"
                     f"<td>{'At least 1 confirmed' if case == 'interview' and target == 'hi' else 'Not fully verified / no completed output'}</td></tr>")
        for model in MODELS:
            r = models[model]
            parts.append(f"<tr><td>{escape(model)}</td><td>{r['needs_review']}</td><td>{r['id_mapping_shifts']}</td>"
                         "<td>Not fully verified</td><td>Not fully verified</td></tr>")
        parts.append("</table><details><summary>V1 source/target pairs and failures</summary><table><tr><th>Source</th><th>V1 target</th></tr>")
        for i, u in enumerate(before["utterances"]):
            text = baseline["translations"][i] if baseline["status"] == "completed" else "No usable completed baseline output"
            parts.append(f"<tr class='pair'><td>{escape(u['text'])}</td><td>{escape(text)}</td></tr>")
            csv_rows.append([case, target, "v1", "workspace baseline", f"v1_{i}", u["start"],
                             u["end"], u["text"], text, baseline["status"], ""])
        parts.append("</table></details><details open><summary>V2 source and all three model outputs</summary><div class='scroll'><table class='pairs'><tr><th>Source / stable ID</th>")
        parts.extend(f"<th>{escape(m)}</th>" for m in MODELS)
        parts.append("</tr>")
        outputs = {m: {l["source"]["id"]: l for l in reports[m]["lines"]} for m in MODELS}
        for line in first:
            source = line["source"]
            parts.append(f"<tr class='pair'><td><span class='meta'>{escape(source['id'])}<br>"
                         f"{source['start']:.2f}–{source['end']:.2f}s · {escape(source['boundary'])}</span>"
                         f"{escape(source['text'])}</td>")
            for model in MODELS:
                result = outputs[model][source["id"]]["result"]
                if result["status"] == "needs_review":
                    content = f"<span class='flag'>Needs review — {escape(result['reason'])}<br>Candidate withheld</span>"
                else:
                    content = escape(result["text"])
                parts.append(f"<td>{content}<span class='meta'>{len(result['attempts'])} attempt(s)</span></td>")
                csv_rows.append([case, target, "v2", model, source["id"], source["start"], source["end"],
                                 source["text"], result["text"], result["status"], result["reason"]])
            parts.append("</tr>")
        parts.append("</table></div></details></section>")
    parts.append("""<h2>Approval gate</h2><p>Do not enable v2, publish, or delete v1 until the creator
approves the comparison. This report does not claim full end-to-end dubbed-video testing,
zero omissions, or agreement between the production source commit and the workspace.</p>
<script>document.getElementById('find').addEventListener('input',e=>{
const q=e.target.value.toLocaleLowerCase();
document.querySelectorAll('.pair').forEach(r=>r.hidden=!r.textContent.toLocaleLowerCase().includes(q));
if(q)document.querySelectorAll('details').forEach(d=>d.open=true);
});</script></main></body></html>""")
    document = "".join(parts)
    assert len(document.encode()) <= 5_242_880
    (DATA / "translation-v2-comparison.html").write_text(document)
    with (DATA / "translation-v2-source-target-pairs.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["clip", "target", "version", "model", "line_id", "start", "end",
                         "source", "translation", "status", "review_reason"])
        writer.writerows(csv_rows)
    hashes = {m: hashlib.sha256((ROOT / "services/translation-worker" / m).read_bytes()).hexdigest()
              for m in ["translation_v2.py", "translation_v2_client.py"]}
    assert all(r["source_hashes"] == hashes for r in summary), "Results are not for the current v2 source"
    (DATA / "verified/provenance.json").write_text(json.dumps(provenance, indent=2))
    print(json.dumps({"report_bytes": len(document.encode()), "pair_rows": len(csv_rows),
                      "source_conservation": provenance, "needs_review": totals}, indent=2))


if __name__ == "__main__":
    main()
