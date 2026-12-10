"""Create a self-contained pacing report from the real Hindi recording run."""
import html
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "verification/slow-speaking-hindi"
report = json.loads((DEST / "report.json").read_text())
escape = html.escape


def seconds(value):
    return "Not available" if value is None else f"{value:.2f}s"


def stamp(value):
    return f"{int(value // 60):02d}:{value % 60:05.2f}"


rows = ""
for timing in report.get("pacing", []):
    line = report["transcript"][timing["line"] - 1]
    ratio = timing["hindi_to_source_span_ratio"]
    ratio_label = "Not available" if ratio is None else f"{ratio:.2f}×"
    rows += (
        f"<tr><td>{timing['line']}</td>"
        f"<td>{stamp(timing['source_start'])}–{stamp(timing['source_end'])}</td>"
        f"<td>{seconds(timing['source_span_sec'])}</td>"
        f"<td>{stamp(timing['hindi_start'])}–{stamp(timing['hindi_end'])}</td>"
        f"<td>{seconds(timing['hindi_voice_sec'])}</td>"
        f"<td>{ratio_label}</td>"
    )
    rows += (
        f"<td>{timing['tempo']:.2f}×</td>"
        f"<td>{seconds(timing['onset_drift_sec'])}</td>"
        f"<td>{seconds(timing['remaining_slot_sec'])}</td></tr>"
        f"<tr class='text'><td colspan='9'><strong>Original:</strong> {escape(line.get('original', ''))}"
        f"<br><strong>Hindi:</strong> {escape(line['text'])}</td></tr>"
    )

pace = report.get("pacing", [])
shorter = sum(p["hindi_voice_sec"] < p["source_span_sec"] * .8 for p in pace)
long_gaps = sum(p["remaining_slot_sec"] >= 2 for p in pace)
median = report.get("median_hindi_to_source_span_ratio")
ratio_summary = "Not available" if median is None else f"{median:.2f}×"
stats = report.get("timing_stats", {})
error = f"<p><strong>Failure:</strong> {escape(report['error'])}</p>" if report.get("error") else ""
harness_note = (
    "<p>The media was successfully rendered, but the verification folder layout caused a scratch-cleanup error afterward. "
    "The completed video was inspected and fully decoded without another provider call; the initial error report is retained. "
    "This is a verification-harness failure, not a Gemini generation failure.</p>"
    if report.get("harness_note") else ""
)
page = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Slow-speaking video — Hindi pacing test</title>
<style>body{{font:16px/1.6 system-ui,sans-serif;background:#faf7f0;color:#24173a;margin:0}}
main{{max-width:1200px;margin:auto;padding:28px 20px}}h1,h2{{line-height:1.2}}
.notice{{background:#fff1e1;border-left:5px solid #ab451d;padding:18px}}
table{{width:100%;border-collapse:collapse;background:white;font-size:14px}}
th,td{{padding:9px;text-align:left;border-bottom:1px solid #ddd;vertical-align:top}}
.scroll{{overflow:auto}}.text td{{background:#f4f0e8}}code{{overflow-wrap:anywhere}}
</style><main><h1>Slow-speaking video translated to Hindi</h1>
<p>Full uploaded recording · current restored Gemini preference · no pipeline changes during this test.</p>
<div class="notice"><strong>Generation: {escape(report['status'])}</strong>{harness_note}
<p><strong>Creator feedback:</strong> {escape(report.get('creator_review', 'Not yet reviewed.'))}</p>
<p>Timing measurements alone are not listening approval. Independent meaning and emotion review remains incomplete.
Nothing was published. No customer credits or shared jobs were touched; actual provider usage was billable.</p></div>
<h2>Measured results</h2><ul>
<li>Original duration: {seconds(report.get('duration_sec'))}. Translated duration: {seconds(report.get('output_duration_sec'))}.</li>
<li>Detected source: {escape(report.get('detected_source') or 'Not detected')}. Target: Hindi (hi-IN).
Actual speech provider: {escape(', '.join(report.get('speech_providers', [])) or 'Not completed')}.</li>
<li>Timed dialogue intervals: {report.get('timed_lines', 0)}. Overlapping voices: {report.get('voice_overlaps', 'Not verified')}.</li>
<li>Accelerated lines: {stats.get('sped_up_lines', 0)}. Shortened lines: {stats.get('shortened_lines', 0)}.
Shifted lines: {stats.get('shifted_lines', 0)}. Maximum timing drift: {seconds(stats.get('max_drift_seconds'))}.</li>
<li>Median Hindi voice duration / source dialogue span: {ratio_summary}.
Hindi is at least 20% shorter in {shorter} of {len(pace)} intervals.</li>
<li>{long_gaps} intervals have at least two seconds left before the next source dialogue starts or the video ends.</li>
<li>Pipeline unchanged during run: {report.get('pipeline_unchanged_during_run', 'Not finished')}.</li></ul>
<h2>What this says about slow pacing</h2>
<p>The source was transcribed into {report.get('timed_lines', 0)} intervals, including very short sentence fragments.
For example, the opening “We” and “are the higher self of the one” were translated as separate lines.
Hindi word order can depend on the full sentence, so preserving fragment onsets does not prove coherent, natural Hindi phrasing.</p>
<p>The source-span comparison includes any pauses within a transcribed interval. It is not a word-level speaking-rate score.
A shorter Hindi interval can be a shorter translation, natural Hindi delivery, or missing source pauses.</p>
<p>The current timing fitter accelerates voices only when they would exceed their available slot. It does <strong>not</strong>
slow shorter generated voices to stretch them to the original speaker's slow pace, nor reproduce pauses inside a source interval.
Dialogue starts follow source interval starts unless earlier Hindi dialogue needs more time.
Shorter Hindi lines finish early and leave silence until the next interval; this is not exact pause or pace matching.</p>
<p>Gemini receives the original existing natural-delivery/emotion prompt. Restoring Gemini did not introduce source-derived
slow-speaking instructions. The Hindi output uses the existing overlay setting: original audio remains quietly underneath,
not at full volume. This is not a music-isolation test.</p>
<h2>Every dialogue interval</h2>
<p>Fit tempo 1.00× means no post-generation speed change. Slot remainder is relative to the original source slot;
it is not an exact gap after drift. Use source and Hindi time ranges below to inspect matching sections in the two videos.</p>
<div class="scroll"><table><thead><tr><th>Line</th><th>Source interval</th><th>Source span</th>
<th>Hindi placement</th><th>Hindi duration</th><th>Span ratio</th><th>Fit tempo</th>
<th>Start drift</th><th>Slot remainder</th></tr></thead><tbody>{rows}</tbody></table></div>
<h2>Retained evidence</h2><p><code>verification/slow-speaking-hindi/report.json</code> contains the full original/Hindi
transcript, provider records, output hash and per-line timings. The unchanged pipeline source snapshot is retained
beside it. The previous Before, rejected After and corrected comparison recordings were not modified.</p>
{error}
</main></html>"""
(DEST / "pacing-report.html").write_text(page)
print("Saved verification/slow-speaking-hindi/pacing-report.html")
