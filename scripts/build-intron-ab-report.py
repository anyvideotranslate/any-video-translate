"""Private, blind one-page summary and videos; never include the provider key."""
import hashlib
import html
import json
from pathlib import Path
import sqlite3
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/intron-ab"
FLAGS = ("extra_words", "english_words", "repeats", "missing_words")
escape = lambda value: html.escape(str(value), quote=True)


def main():
    owner_names = "--owner-provider-names" in sys.argv
    summary = json.loads((OUT / "summary.json").read_text())
    key = json.loads((OUT / "ADMIN-ONLY-provider-key.json").read_text())
    cases = summary["cases"]
    if summary["status"] != "completed" or len(cases) != 9:
        raise RuntimeError("No complete report: nine reviewed language pairs are required.")
    rows, details, blind = [], [], []
    count = 0
    expected_files = set()
    for case in cases:
        labels = {}
        line_count = len(case["listen_back"]["expected_lines"])
        reviewed = case["listen_back"]["reviews"]
        for label in ("A", "B"):
            output = case["outputs"][label]
            video = OUT / "videos" / output["file"]
            if not video.exists():
                raise RuntimeError("An expected blind video is missing.")
            expected_files.add(video.name)
            count += 1
            review_rows = [row for row in reviewed if row["label"] == label]
            if len(review_rows) != line_count:
                raise RuntimeError("Every line must have an automated review for both labels.")
            flags = [sum(bool(row[k]) for row in review_rows) for k in FLAGS]
            labels[label] = {
                "file": output["file"], "output_seconds": output["seconds"],
                "speech_seconds": output["timing"]["native_seconds"],
                "tempo": output["timing"]["tempo"], "flags": flags,
                "uncertain_lines": sum(bool(row["uncertainty"].strip()) for row in review_rows),
                "sha256": hashlib.sha256(video.read_bytes()).hexdigest()}
        # Ensure exactly the same final script went to both providers.
        common_hash = hashlib.sha256(case["common_text"].encode()).hexdigest()
        for provider in key[case["clip"]].values():
            audit = case["voices"][provider]
            if case["shared_timing_rewrite"]:
                audit = audit["shared_retry"]
            if audit["input_sha256"] != common_hash:
                raise RuntimeError("Final provider text hashes differ; comparison remains blocked.")
        links = {}
        display_order = ("intron", "spitch") if owner_names else ("A", "B")
        provider_labels = {label: key[case["clip"]][label] for label in ("A", "B")}
        for provider_or_label in display_order:
            label = (next(lbl for lbl, provider in provider_labels.items()
                          if provider == provider_or_label) if owner_names else provider_or_label)
            item = labels[label]
            name = provider_or_label.capitalize() if owner_names else label
            links[provider_or_label] = (
                f'<a class="play" href="videos/{escape(item["file"])}">{name}: '
                f'{item["output_seconds"]:.2f}s</a>'
                f'<span class="sub">speech {item["speech_seconds"]:.2f}s · '
                f'{item["tempo"]:.2f}×</span>')
        flag_labels = display_order
        flag_label_1 = (next(label for label, provider in provider_labels.items()
                             if provider == flag_labels[0]) if owner_names else flag_labels[0])
        flag_label_2 = (next(label for label, provider in provider_labels.items()
                             if provider == flag_labels[1]) if owner_names else flag_labels[1])
        rows.append(
            f'<tr><td>{escape(case["clip"])}</td><td>{escape(case["language"])}</td>'
            f'<td>{case["source_seconds"]:.2f}s</td><td>{links[flag_labels[0]]}</td><td>{links[flag_labels[1]]}</td>'
            f'<td class="flags">{escape(flag_labels[0].capitalize() if owner_names else flag_labels[0])}: '
            f'{"/".join(map(str,labels[flag_label_1]["flags"]))}<br>'
            f'{escape(flag_labels[1].capitalize() if owner_names else flag_labels[1])}: '
            f'{"/".join(map(str,labels[flag_label_2]["flags"]))}</td>'
            f'<td>{line_count} × 2<br>{"Yes" if case["shared_timing_rewrite"] else "No"} rewrite</td></tr>')
        detail_rows = "".join(
            f'<tr><td>{escape(provider_labels[r["label"]].capitalize() if owner_names else r["label"])}</td><td>{escape(r["line_id"])}</td>'
            + "".join(f'<td>{escape("; ".join(r[k])) or "—"}</td>' for k in FLAGS)
            + f'<td>{escape(r["uncertainty"]) or "—"}</td></tr>' for r in reviewed)
        details.append(
            f'<details><summary>{escape(case["clip"])} · {escape(case["language"])} — every-line flags</summary>'
            f'<div class="scroll"><table><tr><th>{"Provider" if owner_names else "Label"}</th><th>Line</th><th>Extras</th>'
            '<th>English</th><th>Repeats</th><th>Missing</th><th>ASR uncertainty</th></tr>'
            f'{detail_rows}</table></div></details>')
        blind.append({"clip": case["clip"], "language": case["language"],
                      "source_seconds": case["source_seconds"], "labels": labels,
                      "common_text": case["common_text"], "common_text_sha256": common_hash,
                      "source_english": " ".join(row["original"] for row in case["source_lines"]),
                      "listen_back": {label: json.loads(
                          (OUT / case["clip"].replace(" ", "-") / case["code"] /
                           f"listen-back-{label}.json").read_text())["transcript"]
                                      for label in ("A", "B")},
                      "automated_review": case["listen_back"],
                      "shared_timing_rewrite": case["shared_timing_rewrite"]})
    if count != 18 or {p.name for p in (OUT / "videos").glob("*.mp4")} != expected_files:
        raise RuntimeError("Video manifest is not exactly the approved 18-file set.")
    with sqlite3.connect(ROOT / "generated-artifacts/intron-usage/usage.sqlite") as db:
        usage_rows = db.execute("SELECT kind,SUM(seconds),COUNT(*) FROM usage GROUP BY kind").fetchall()
    minutes = {kind: (seconds or 0) / 60 for kind, seconds, _ in usage_rows}
    usage = summary["intron_usage"]
    flagged = sum(any(item["flags"]) for case in blind for item in case["labels"].values())
    report = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{"Private provider-named comparison" if owner_names else "Private blind dubbing comparison"}</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#f6f5f9;color:#241d32;font:14px/1.5 system-ui,sans-serif}}
main{{max-width:1120px;margin:auto;padding:30px 24px}}h1{{font-size:27px;margin:0 0 8px}}
.meta,.sub{{color:#665e72}}.sub{{display:block;font-size:11px}}.notice{{padding:14px 18px;background:#fff2dc;border:1px solid #ead4a8;margin:20px 0}}
.stats{{display:flex;gap:30px;flex-wrap:wrap;padding:14px 0}}.stats strong{{font-size:22px;display:block}}
table{{width:100%;border-collapse:collapse;background:white}}th,td{{padding:9px;text-align:left;border-bottom:1px solid #e5e1eb;vertical-align:top}}
th{{font-size:12px;color:#64586f;background:#eeebf3}}.scroll{{overflow:auto}}.flags{{white-space:nowrap;font-variant-numeric:tabular-nums}}
a{{color:#5a35ab}}.play{{font-weight:650}}h2{{font-size:18px;margin-top:24px}}details{{padding:10px 0;border-bottom:1px solid #ddd}}summary{{cursor:pointer}}
dialog{{border:0;padding:20px;border-radius:8px;width:min(94vw,900px)}}dialog video{{display:block;max-height:72vh;width:100%;background:#111}}dialog::backdrop{{background:#000b}}
button{{padding:7px 15px;cursor:pointer}}footer{{font-size:12px;color:#665e72;margin-top:20px}}
@media print{{@page{{size:A4 landscape;margin:12mm}}body{{background:white;font-size:10px;line-height:1.25}}main{{padding:0}}h1{{font-size:22px}}
td,th{{padding:4px}}th,.sub{{font-size:9px}}.notice{{margin:8px 0;padding:7px}}.stats{{padding:5px 0}}.stats strong{{font-size:18px}}
.audit,dialog{{display:none}}h2{{margin-top:12px}}a{{text-decoration:none;color:inherit}}footer{{font-size:9px;margin-top:12px}}footer p{{margin:8px 0}}}}
</style><main><h1>{"Private provider-named comparison" if owner_names else "Private blind dubbing comparison"}</h1>
<div class="meta">10 October 2026 · English to Yorùbá, Hausa and Igbo · three source clips · owner review only</div>
<div class="notice"><strong>Not released to testers. Automated flags are not native-speaker approval.</strong>
Both voices received identical final text and identical placement rules. {"Provider names are shown only in this owner report; the original random A/B assignments were retained per clip." if owner_names else "A/B was randomized once per clip and retained through the approved continuation."}
Live users remain on Spitch; Intron live routing is OFF. Nothing was published.</div>
<div class="stats"><div><strong>18 / 18</strong>blind videos</div>
<div><strong>{flagged} / 18</strong>videos with automated content flags</div>
<div><strong>{usage["minutes"]:.3f} min</strong>recorded Intron TTS + STT</div>
<div><strong>{sum(len(c["listen_back"]["reviews"]) for c in cases)}</strong>line/label reviews</div></div>
<div class="scroll"><table><thead><tr><th>Clip</th><th>Language</th><th>Source</th><th>{"Intron" if owner_names else "A"} output / native speech</th>
<th>{"Spitch" if owner_names else "B"} output / native speech</th><th>Flagged lines<br>Extra / English / Repeat / Missing</th>
<th>Reviewed lines<br>Shared rewrite</th></tr></thead><tbody>{"".join(rows)}</tbody></table></div>
<footer><p><strong>How to use:</strong> Extract the ZIP and open comparison-report.html alongside its videos folder.
Click A or B to play. Print this summary as one landscape page; detailed line flags are excluded from print.</p>
<p><strong>Timing:</strong> output duration includes silence and, when needed, up to two seconds of video extension.
Native speech duration is before tempo fitting; maximum tempo is 1.4×. No local word truncation or overlapping voices.</p>
<p><strong>Usage:</strong> TTS {minutes.get("tts",0):.3f} min; STT {minutes.get("stt",0):.3f} min.
Includes the original failed-download generation (provider-reported 7 seconds), replacements and timing retries.
Other generated durations were measured from audio. Unknown requests: {usage["unknown_requests"]}.
45-minute warning: {"reached" if usage["warning_at_45"] else "not reached"}.
The account-wide free-hour balance and billing rounding have not been verified. No customer credits were debited.</p>
<p><strong>Review limitations:</strong> both tracks were transcribed using Intron STT with model corrections disabled.
The 12 short-clip videos used blinded GPT-4.1 line review. The six long-clip videos used deterministic normalized
token alignment after an AI review failed its coverage check; English detection there is heuristic and not exhaustive.
This is transcript-based automated listen-back, not human listening,
verified audible defects or a provider recommendation. ASR errors and provider-specific recognition bias remain possible.
Shorter speech may indicate missing content; consult the flags rather than judging voice quality from duration alone.</p>
<p><strong>Approval boundary:</strong> one original batch plus one explicitly approved continuation. The saved first
English transcript and Yoruba text were reused. No further paid run is authorized. The full 67.84-second third clip was explicitly approved.</p></footer>
<section class="audit"><h2>Every-line automated evidence</h2>{"".join(details)}</section>
<dialog id="player"><button id="close">Close</button><h2 id="caption"></h2><video id="video" controls preload="metadata"></video></dialog>
<script>const player=document.getElementById('player'),video=document.getElementById('video');
document.querySelectorAll('.play').forEach(a=>a.addEventListener('click',e=>{{e.preventDefault();
document.getElementById('caption').textContent=a.getAttribute('href').split('/').pop();
video.src=a.getAttribute('href');player.showModal();}}));
document.getElementById('close').onclick=()=>{{video.pause();player.close();}};
player.addEventListener('close',()=>video.pause());</script></main></html>"""
    if len(report.encode()) > 5 * 1024 * 1024:
        raise RuntimeError("Private report exceeded its size limit.")
    report_path = OUT / ("comparison-report-provider-names.html" if owner_names else "comparison-report.html")
    report_path.write_text(report)
    if owner_names:
        print(json.dumps({"report": str(report_path), "provider_names": True,
                          "blind_zip_unchanged": True}))
        return
    evidence = OUT / "blind-listen-back-flags.json"
    evidence.write_text(json.dumps({"release_to_testers": "blocked_pending_owner_review",
                                    "intron_usage": usage, "cases": blind}, ensure_ascii=False, indent=2))
    archive = OUT / "blind-comparison-videos.zip"
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_STORED) as bundle:
        bundle.write(report_path, report_path.name)
        bundle.write(evidence, evidence.name)
        for name in sorted(expected_files):
            bundle.write(OUT / "videos" / name, "videos/" + name)
    print(json.dumps({"videos": count, "flagged_videos": flagged, "intron_minutes": usage["minutes"],
                      "report_bytes": report_path.stat().st_size, "zip_bytes": archive.stat().st_size}))


if __name__ == "__main__":
    main()
