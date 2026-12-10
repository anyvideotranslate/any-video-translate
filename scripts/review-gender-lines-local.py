"""Read retained evidence only. No transcription, translation or paid TTS calls."""
import csv
import html
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"services/translation-worker"))
import pipeline as p
import voice_gender as v
from line_gender_review import analyze

OUT = ROOT/"generated-artifacts/gender-finishing-diagnosis-2026-10-12"


def main():
    rows = json.loads((OUT/"paid-result.json").read_text())["transcript"]
    if "--format-only" in sys.argv:
        write_reports(json.loads((OUT/"line-gender-review.json").read_text()), rows)
        return
    cold = time.monotonic()
    load_error = None
    try:
        v.initialize()
    except Exception as error:
        load_error = str(error)
    warmup_seconds = time.monotonic()-cold
    with patch.object(p.HTTP, "request", side_effect=AssertionError("Paid/provider calls are forbidden")):
        result = analyze(OUT/"original-speech.wav", rows)
    result.update({"warmup_seconds": round(warmup_seconds, 4), "load_error": load_error,
                   "model": "JaesungHuh/voice-gender-classifier ECAPA-TDNN (ONNX, float32)",
                   "license": "MIT", "model_bytes": v.MODEL_PATH.stat().st_size if v.MODEL_PATH.exists() else None,
                   "paid_calls": 0, "source": "Saved paid-result.json transcript and original-speech.wav"})
    (OUT/"line-gender-review.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    write_reports(result, rows)
    print(json.dumps({k: value for k, value in result.items() if k != "lines"}, indent=2))


def write_reports(result, rows):
    size = result["model_bytes"]
    size_text = f"{size:,} bytes ({size/1e6:.2f} MB)" if size is not None else "unavailable locally"
    fields = ["line", "start", "end", "speaker_id", "text", "predicted_gender", "confidence",
              "model_gender", "model_confidence", "method", "pitch_hz", "assigned_gender", "voice_id",
              "group_is_mixed", "speaking_seconds", "sample_seconds"]
    with (OUT/"line-gender-review.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows({**r, "model_confidence": r["confidence"],
                          "confidence": r["confidence"] if r["method"] == "ecapa_line" else None}
                         for r in result["lines"])
    table = []
    for r in result["lines"]:
        score = f'{r["confidence"]*100:.1f}%' if r["confidence"] is not None else "—"
        prediction_score = score if r["method"] == "ecapa_line" else "—"
        excerpt = " ".join(r["text"].split()[:8])
        cells = [str(r["line"]), f'{r["start"]:.2f}', r["speaker_id"], excerpt,
                 r["predicted_gender"], prediction_score, r["model_gender"] or "—", score,
                 r["method"], r["assigned_gender"], r["voice_id"]]
        table.append("<tr>"+"".join("<td>"+html.escape(s)+"</td>" for s in cells)+"</tr>")
    budget = "PASSED" if result["budget_met"] else "FAILED — not enabled in translation jobs"
    group_rows = "".join(
        "<tr>"+"".join("<td>"+html.escape(value)+"</td>" for value in [
            speaker, group["majority_gender"], f'{group["sample_seconds"]:.2f}',
            f'{group["minority_fraction"]*100:.2f}%', "Yes" if group["mixed"] else "No"
        ])+"</tr>" for speaker, group in result["groups"].items())
    document = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Every-line gender review</title>
<style>body{{font:16px system-ui;max-width:1500px;margin:32px auto;padding:0 20px;color:#172033;background:#fff}}
table{{border-collapse:collapse;width:100%;font-size:14px}}th,td{{text-align:left;padding:9px;border-bottom:1px solid #ddd;vertical-align:top}}
th{{background:#edf2f7;position:sticky;top:0}}tbody tr:nth-child(even){{background:#f8fafc}}.scroll{{overflow:auto}}pre{{white-space:pre-wrap}}
strong{{color:#9b1c1c}}</style><h1>Every-line gender review</h1>
<p><strong>Approval pending. No paid calls. No publishing. Live translation behavior has not been changed.</strong></p>
<p>Saved courtroom transcript: {len(rows)} lines. All lines sampled, at most 3 seconds each,
at most 60 seconds per source ID, across the whole timeline.</p>
<p>Model: {html.escape(result['model'])}. Licence: MIT.
File: {size_text}.
Analysis: <b>{result['analysis_seconds']:.4f} s</b>; 3-second budget: <strong>{budget}</strong>.
Separate startup/load and warm-up: {result['warmup_seconds']:.4f} s.</p>
<p>Model score is an uncalibrated posterior, not accuracy. If a line's score is below 80%, its predicted gender uses
the old 165 Hz pitch boundary, where pitch is measurable. Prediction confidence is blank for pitch/unknown results:
the separate model score belongs to the model gender, not to the pitch decision.
Unknown means insufficient evidence; group assignment fills it without a line-specific guess.</p>
<p>Votes are weighted by full line speaking duration. A split requires the minority to account for at least 25%
of the group's speaking time across at least 3 lines. Otherwise every line keeps the majority gender.
Split groups reuse the same male and female voice IDs everywhere; no per-line voice is created.
This does not identify separate people of the same gender.</p>
<h2>Group votes</h2><table><thead><tr><th>Source ID</th><th>Majority gender</th>
<th>Sampled audio (s)</th><th>Opposite-gender speaking time</th><th>Split?</th></tr></thead>
<tbody>{group_rows}</tbody></table>
<h2>All {len(rows)} lines</h2><div class="scroll"><table><thead><tr>
<th>Line</th><th>Start (s)</th><th>Source ID</th><th>First words</th><th>Predicted gender</th>
<th>Prediction confidence</th><th>Model gender</th><th>Model score</th><th>Method</th><th>Group assignment</th><th>Stable voice ID</th>
</tr></thead><tbody>{''.join(table)}</tbody></table></div>
<p>Full transcripts, intervals and sampling spans are retained in the companion JSON and CSV.
Source labels and time intervals are those in the saved transcript, not manual corrections.
The table is raw evidence for your video review, not a claim of accurate speaker identities.</p></html>"""
    (OUT/"line-gender-review.html").write_text(document)


if __name__ == "__main__":
    main()
