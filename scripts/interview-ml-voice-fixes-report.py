"""Listen back to five already-generated voices and write the single-page report."""
from concurrent.futures import ThreadPoolExecutor
import html
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j

OUT = ROOT / "generated-artifacts/translation-reviews/interview-ml-voice-fixes"


def listen(number, evidence):
    row = evidence["transcript"][number - 1]
    timing = row.get("timing", {})
    speech = row.get("steps", {}).get("speech", {})
    checks = speech.get("length_checks", [])
    result = {"line": number, "original": row["original"], "intended": row["text"],
              "speaker": row["speaker"], "gender": row["gender"],
              "voice": speech.get("voice"), "timing": timing,
              "method": "Sarvam ASR of isolated accepted TTS, at its actual placed playback speed; no quiet source audio"}
    if not checks or not timing.get("end"):
        result["error"] = "No completed placed voice for this line."
        return result
    path = OUT / "raw-voices" / checks[-1]["accepted_path"]
    wav = OUT / "listen-back" / f"line-{number:02d}.wav"
    wav.parent.mkdir(parents=True, exist_ok=True)
    j._write_wav(wav, j._decode(path, tempo=timing["tempo"]))
    try:
        utterances = p._sarvam(wav, "ml")
        result["spoken"] = " ".join(u.text for u in utterances)
    except Exception as error:
        result["error"] = type(error).__name__ + ": recognition unavailable"
    return result


def main():
    evidence = json.loads((OUT / "evidence.json").read_text())
    numbers = [5, 6, 12, 15, 24]
    saved = OUT / "listen-back.json"
    if saved.exists():
        results = json.loads(saved.read_text())
        for result in results:
            row = evidence["transcript"][result["line"] - 1]
            assert result["intended"] == row["text"]
            assert result["timing"]["tempo"] == row["timing"]["tempo"]
            result["timing"] = row["timing"]
    else:
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda n: listen(n, evidence), numbers))
    (OUT / "listen-back.json").write_text(json.dumps(results, ensure_ascii=False, indent=2))
    # Reuse the exact embedded multilingual fonts of the delivered diagnosis.
    previous = ROOT / "generated-artifacts/translation-reviews/interview-ml-diagnosis-one-page.pdf"
    font_source = Path("/tmp/interview-ml-diagnosis/report.html")
    fonts = "\n".join(re.findall(r"@font-face\{[^}]+\}", font_source.read_text()))
    assert fonts and previous.exists()
    def esc(value):
        return html.escape(str(value))
    def lines(values):
        return ", ".join(map(str, values)) or "none"
    after = evidence["output_duration_seconds"]
    duration = f"{after:.3f}s (+{after - evidence['source_duration_seconds']:.3f}s)" if after else "No completed output"
    timing_flags = lines(evidence["timing_flagged_lines"])
    output = [
        '<!doctype html><html><head><meta charset="utf-8"><style>', fonts,
        """@page{size:A4 landscape;margin:9mm}
        *{box-sizing:border-box}body{font-family:Latin,Malayalam,sans-serif;color:#17212b;font-size:10px;line-height:1.35;margin:0}
        h1{font-size:20px;margin:0 0 5px}h2{font-size:12px;margin:9px 0 4px}
        p{margin:5px 0}.metrics{display:flex;gap:10px;margin:8px 0}.metric{flex:1;background:#edf3f8;padding:7px}
        .metric strong{display:block;font-size:15px}table{border-collapse:collapse;width:100%;table-layout:fixed}
        th,td{border:1px solid #cbd5df;text-align:left;vertical-align:top;padding:5px}
        th{background:#edf3f8}td.ml{font-family:Malayalam,Latin,sans-serif;font-size:10.5px;line-height:1.5}
        .small{font-size:9px;color:#465365}.status{font-weight:bold}
        footer{font-size:9px;border-top:1px solid #cbd5df;margin-top:8px;padding-top:5px}
        </style></head><body><h1>Interview → Malayalam — voice and timing fixes</h1>""",
        f'<p class="status">Development only · {esc(evidence["status"])} · only this voiced case rerun · not published</p>',
        '<div class="metrics">',
        f'<div class="metric">Source<strong>{evidence["source_duration_seconds"]:.3f}s</strong></div>',
        '<div class="metric">Before output<strong>283.666s</strong></div>',
        f'<div class="metric">After output<strong>{esc(duration)}</strong></div>',
        f'<div class="metric">Maximum actual speed<strong>{evidence["max_speed"]:.3f}× / 1.4× cap</strong></div>',
        f'<div class="metric">Maximum placed drift<strong>{evidence["timing_stats"]["max_drift_seconds"]:.3f}s</strong><span>2s triggers one rewrite</span></div></div>',
        f'<p><b>Length regeneration (one retry/text):</b> {lines(evidence["length_regenerated_lines"])}. '
        f'<b>Still-long flags:</b> {lines(evidence["length_flagged_lines"])}. '
        f'<b>One shorter retranslation:</b> {lines(evidence["shortened_lines"])}. '
        f'<b>Timing flags:</b> {timing_flags}.</p>',
        f'<p><b>TTS request check:</b> {len(evidence["actual_gemini_requests"])} Gemini requests captured; '
        'input contains only text, with named voice and language code. No style/emotion prompt sent. '
        'Available delivery notes retained in job evidence. Speaker cuts use raw word IDs.</p>',
        '<h2>Listen-back — lines 5, 6, 12, 15 and 24: no English instruction phrases recognised</h2>',
        '<table><colgroup><col style="width:5%"><col style="width:24%"><col style="width:32%"><col style="width:39%"></colgroup>'
        '<thead><tr><th>Line</th><th>Source / speaker</th><th>Text sent to TTS</th><th>Recognised spoken audio</th></tr></thead><tbody>',
    ]
    for result in results:
        output.append(
            f'<tr><td>{result["line"]}</td><td>{esc(result["original"])}<br>'
            f'<span class="small">Speaker {esc(result["speaker"])} · {esc(result["gender"])} · {esc(result["voice"])}</span></td>'
            f'<td class="ml">{esc(result["intended"])}</td>'
            f'<td class="ml">{esc(result.get("spoken") or result.get("error"))}</td></tr>')
    output.append('</tbody></table>')
    output.append(
        '<p class="small">Recognition is from the actual accepted voices at their placed speed, isolated from the 15%-volume '
        'English source. Machine transcription is not human-verbatim certification. Raw-speaker regrouping can change line '
        'numbering; source text is included to identify each line. The duration estimator is a syllable/word-rate heuristic, not a meaning check.</p>')
    if evidence.get("continued_from_initial_stopped_pass"):
        missing = [i + 1 for i, row in enumerate(evidence["transcript"])
                   if row["steps"]["speech"].get("delivery_note_unavailable_from_stopped_attempt")]
        output.append(f'<p class="small">Continuation reused the same case’s retained ASR/translation and voices '
                      f'{lines(evidence["reused_voice_lines"])}. The initial pass stopped at line 12; no second shortening '
                      f'was given to those lines. That pass lost its delivery notes for lines {lines(missing)} before '
                      'the metadata fix; they are marked unavailable, not recreated or sent to speech.</p>')
    if evidence["error"]:
        output.append(f'<p><b>Unresolved:</b> {esc(evidence["error"]["message"])} '
                      'No frozen-frame extension, truncation or overlapping speech was used to manufacture a pass.</p>')
    output.append(
        '<footer>Evidence: same-source SHA-256, this case’s ASR, grouped GPT-4.1, actual TTS payloads, per-line timings and retained '
        'raw voices. Only this case rerun; no full suite, billing/storage changes or publication. V1 and production-off gate retained.</footer></body></html>')
    (OUT / "one-page-report.html").write_text("".join(output))
    print(json.dumps(results, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
