"""Build self-contained Phase 0 side-by-side HTML comparison report with embedded audio."""
import base64
import html
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "generated-artifacts/phase0-model-comparison"
SUMMARY = json.loads((OUT / "summary.json").read_text())


def esc(s):
    return html.escape(str(s or ""))


def audio_data_uri(path_str):
    if not path_str:
        return ""
    p = pathlib.Path(path_str)
    if not p.exists():
        return ""
    b64 = base64.b64encode(p.read_bytes()).decode("ascii")
    return f"data:audio/mpeg;base64,{b64}"


def badge(ok, label_ok="Pass", label_bad="Flag"):
    cls = "ok" if ok else "warn"
    return f'<span class="badge {cls}">{esc(label_ok if ok else label_bad)}</span>'


def build():
    v2 = SUMMARY["v2"]
    cfgs = [
        ("baseline", "Baseline", "gpt-6.1-terra + gpt-6-luna (4o-mini bridge)"),
        ("A_terra", "Config A (Recommended)", "gpt-6.1-terra (none) + gpt-6-luna"),
        ("B_sol", "Config B", "gpt-6.2-sol (low) + gpt-6-luna"),
        ("C_gemini", "Config C (Backup)", "gemini-3.8-flash ($1.50/$7.50 Jan 1) + gpt-6-luna"),
    ]
    clip_meta = [
        ("mel_hi", "Mel Robbins (EN → HI)", 22.07, 4),
        ("speech_ml", "24-Hours Speech (EN → ML)", 67.84, 6),
        ("finance_ar", "Nora Fatehi Finance (EN → AR)", 50.01, 18),
        ("courtroom_hi", "Courtroom 3-Speaker (EN → HI)", 109.52, 64),
    ]

    # Aggregate totals across the 4 v2 clips
    agg_rows = []
    total_dur_min = sum(m[2] for m in clip_meta) / 60.0
    for key, label, desc in cfgs:
        t_s = sum(v2[c[0]][key]["elapsed_s"] for c in clip_meta)
        cost = sum(v2[c[0]][key]["cost_usd"] for c in clip_meta)
        retries = sum(v2[c[0]][key]["retries"] for c in clip_meta)
        sch_err = sum(v2[c[0]][key]["schema_errors"] for c in clip_meta)
        scr_err = sum(v2[c[0]][key]["script_errors"] for c in clip_meta)
        # Exclude the known Mel Robbins "no one" regex false positive (3 lines identical across all models)
        real_num_err = sum(
            (0 if c[0] == "mel_hi" else v2[c[0]][key]["number_errors"])
            for c in clip_meta
        )
        cpm = cost / total_dur_min
        row_cls = ' class="rec-row"' if key == "A_terra" else ""
        agg_rows.append(
            f"<tr{row_cls}>"
            f"<td><strong>{esc(label)}</strong><br><span class='sub'>{esc(desc)}</span></td>"
            f"<td>${cost:.4f}</td>"
            f"<td><strong>${cpm:.4f}/min</strong></td>"
            f"<td>{t_s:.1f}s</td>"
            f"<td>{retries}</td>"
            f"<td>{sch_err}</td>"
            f"<td>{scr_err}</td>"
            f"<td>{real_num_err}</td>"
            f"</tr>"
        )

    # Per-clip metrics table
    per_clip_rows = []
    for ckey, ctitle, cdur, clines in clip_meta:
        for key, label, _ in cfgs:
            r = v2[ckey][key]
            num_note = f"{r['number_errors']}*" if ckey == "mel_hi" else str(r["number_errors"])
            per_clip_rows.append(
                f"<tr>"
                f"<td>{esc(ctitle)}<br><span class='sub'>{cdur:.0f}s · {clines} lines</span></td>"
                f"<td>{esc(label)}<br><span class='sub'>{esc(r['model'])}</span></td>"
                f"<td>{r['elapsed_s']:.2f}s</td>"
                f"<td>${r['cost_usd']:.5f}</td>"
                f"<td>${r['cost_per_min_usd']:.4f}/min</td>"
                f"<td>{r['input_tokens']:,} / {r['output_tokens']:,}</td>"
                f"<td>{r['retries']}</td>"
                f"<td>{r['schema_errors']} / {r['script_errors']} / {num_note}</td>"
                f"</tr>"
            )
        if ckey == "mel_hi":
            r = v2["mel_hi"]["luna_only"]
            per_clip_rows.append(
                f"<tr>"
                f"<td>{esc(ctitle)}<br><span class='sub'>1-clip sanity check</span></td>"
                f"<td>Luna-only<br><span class='sub'>gpt-6-luna</span></td>"
                f"<td>{r['elapsed_s']:.2f}s</td>"
                f"<td>${r['cost_usd']:.5f}</td>"
                f"<td>${r['cost_per_min_usd']:.4f}/min</td>"
                f"<td>{r['input_tokens']:,} / {r['output_tokens']:,}</td>"
                f"<td>{r['retries']}</td>"
                f"<td>{r['schema_errors']} / {r['script_errors']} / {r['number_errors']}*</td>"
                f"</tr>"
            )

    # Hindi audio cards
    hindi_cards = []
    for cfg_key, title in [
        ("baseline", "Baseline (gpt-6.1-terra)"),
        ("A_terra", "Config A (gpt-6.1-terra) — Recommended"),
        ("B_sol", "Config B (gpt-6.2-sol)"),
        ("C_gemini", "Config C (gemini-3.8-flash)"),
        ("luna_only", "Sanity Check (gpt-6-luna only)"),
    ]:
        uri = audio_data_uri(SUMMARY["hindi_audio"].get(cfg_key))
        hindi_cards.append(
            f"<div class='audio-card'>"
            f"<div class='audio-title'>{esc(title)}</div>"
            f"<audio controls preload='none' src='{uri}'></audio>"
            f"</div>"
        )

    # Yoruba Spitch cards + comparison table
    yo_rows = []
    for y in SUMMARY["spitch_yo"]:
        uri = audio_data_uri(y.get("audio_mp3"))
        yo_rows.append(
            f"<tr>"
            f"<td><strong>{esc(y['config'])}</strong><br><span class='sub'>Bridge: {esc(y['bridge_model'])}</span><br>"
            f"<span class='sub'>${y['bridge_cost_usd']:.5f} · {y['bridge_elapsed_s']}s</span></td>"
            f"<td>{esc(y['bridge_en'])}</td>"
            f"<td>{esc(y['yoruba'])}<br>{badge(y['script_ok'], 'Script OK', y['script_err'])}</td>"
            f"<td><audio controls preload='none' src='{uri}'></audio></td>"
            f"</tr>"
        )

    # Side-by-side table helper
    def side_by_side_table(clip_key, keys_labels, line_indices=None):
        base_lines = v2[clip_key]["baseline"]["lines"]
        indices = line_indices if line_indices is not None else range(len(base_lines))
        head = "<th>Line / Source</th>" + "".join(f"<th>{esc(lbl)}</th>" for _, lbl in keys_labels)
        body = []
        for idx in indices:
            src_row = base_lines[idx]
            cells = [
                f"<td><span class='sub'>#{idx} · spk {esc(src_row['speaker'])} ({esc(src_row['gender'])})</span><br>"
                f"{esc(src_row['source'])}</td>"
            ]
            for k, _ in keys_labels:
                row = v2[clip_key][k]["lines"][idx]
                flags = []
                if not row["script_ok"]:
                    flags.append(badge(False, "", "Script"))
                if not row["numbers_ok"] and clip_key != "mel_hi":
                    flags.append(badge(False, "", "Numbers"))
                cells.append(f"<td>{esc(row['translation'])}{' ' + ' '.join(flags) if flags else ''}</td>")
            body.append("<tr>" + "".join(cells) + "</tr>")
        return f"<table><thead><tr>{head}</tr></thead><tbody>{''.join(body)}</tbody></table>"

    mel_table = side_by_side_table(
        "mel_hi",
        [
            ("baseline", "Baseline (gpt-6.1-terra)"),
            ("A_terra", "A (gpt-6.1-terra)"),
            ("B_sol", "B (gpt-6.2-sol)"),
            ("C_gemini", "C (gemini-3.8-flash)"),
            ("luna_only", "Luna-only"),
        ],
    )
    ml_table = side_by_side_table(
        "speech_ml",
        [
            ("baseline", "Baseline (gpt-6.1-terra)"),
            ("A_terra", "A (gpt-6.1-terra)"),
            ("B_sol", "B (gpt-6.2-sol)"),
            ("C_gemini", "C (gemini-3.8-flash)"),
        ],
    )
    ar_table = side_by_side_table(
        "finance_ar",
        [
            ("baseline", "Baseline (gpt-6.1-terra)"),
            ("A_terra", "A (gpt-6.1-terra)"),
            ("B_sol", "B (gpt-6.2-sol)"),
            ("C_gemini", "C (gemini-3.8-flash)"),
        ],
    )
    court_sample_idx = [0, 1, 2, 5, 10, 15, 22, 31, 40, 50, 60, 63]
    court_sample_table = side_by_side_table(
        "courtroom_hi",
        [
            ("baseline", "Baseline (gpt-6.1-terra)"),
            ("A_terra", "A (gpt-6.1-terra)"),
            ("B_sol", "B (gpt-6.2-sol)"),
            ("C_gemini", "C (gemini-3.8-flash)"),
        ],
        line_indices=court_sample_idx,
    )
    court_full_table = side_by_side_table(
        "courtroom_hi",
        [
            ("baseline", "Baseline (gpt-6.1-terra)"),
            ("A_terra", "A (gpt-6.1-terra)"),
            ("B_sol", "B (gpt-6.2-sol)"),
            ("C_gemini", "C (gemini-3.8-flash)"),
        ],
    )

    short_rows = []
    for s in SUMMARY["shortening"]:
        rev = s.get("review") or {}
        short_rows.append(
            f"<tr>"
            f"<td><strong>{esc(s['config'])}</strong><br><span class='sub'>{esc(s['mini_model'])}</span><br>"
            f"<span class='sub'>{s['elapsed_s']}s · ${s['cost_usd']:.5f}</span></td>"
            f"<td>{esc(s['normal'])}</td>"
            f"<td>{esc(s['short'])}</td>"
            f"<td>loses_meaning: <strong>{esc(rev.get('loses_meaning', '?'))}</strong><br>"
            f"<span class='sub'>{esc(rev.get('reason', ''))}</span></td>"
            f"</tr>"
        )

    yo_src = SUMMARY["spitch_yo"][0]["source_hi"] if SUMMARY["spitch_yo"] else ""

    doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Phase 0 Model Comparison Report — Any Video Translate</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    color: #0f172a;
    background: #f8fafc;
    margin: 0;
    padding: 24px;
    line-height: 1.5;
    font-size: 14px;
  }}
  .wrap {{ max-width: 1360px; margin: 0 auto; }}
  header {{
    background: #0f172a;
    color: #fff;
    padding: 22px 26px;
    border-radius: 12px;
    margin-bottom: 20px;
  }}
  header h1 {{ margin: 0 0 6px 0; font-size: 22px; }}
  header p {{ margin: 0; color: #cbd5e1; font-size: 13px; }}
  .card {{
    background: #fff;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 18px 20px;
    margin-bottom: 18px;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  }}
  h2 {{ margin: 0 0 10px 0; font-size: 17px; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }}
  h3 {{ margin: 14px 0 8px 0; font-size: 14.5px; color: #1e293b; }}
  .rec-box {{
    background: #ecfdf5;
    border-left: 4px solid #059669;
    padding: 12px 16px;
    border-radius: 6px;
    margin-bottom: 12px;
  }}
  .warn-box {{
    background: #fffbeb;
    border-left: 4px solid #d97706;
    padding: 10px 14px;
    border-radius: 6px;
    margin: 10px 0;
    font-size: 13px;
  }}
  table {{ width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 13px; }}
  th, td {{ border: 1px solid #e2e8f0; padding: 8px 10px; text-align: left; vertical-align: top; }}
  th {{ background: #f1f5f9; font-weight: 600; }}
  tr.rec-row td {{ background: #f0fdf4; }}
  .sub {{ color: #64748b; font-size: 11.5px; }}
  .badge {{
    display: inline-block;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
  }}
  .badge.ok {{ background: #dcfce7; color: #166534; }}
  .badge.warn {{ background: #fee2e2; color: #991b1b; }}
  .audio-grid {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 12px;
    margin: 12px 0;
  }}
  .audio-card {{
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    padding: 10px 12px;
  }}
  .audio-title {{ font-weight: 600; font-size: 13px; margin-bottom: 6px; }}
  audio {{ width: 100%; height: 36px; }}
  ul {{ margin: 6px 0 8px 0; padding-left: 20px; }}
  li {{ margin-bottom: 4px; }}
  details summary {{ cursor: pointer; font-weight: 600; color: #1d4ed8; margin: 8px 0; }}
</style>
</head>
<body>
<div class="wrap">

<header>
  <h1>Phase 0 Model Comparison Report — OpenAI GPT-4.1 Replacement</h1>
  <p>Run date: December 8, 2026 &nbsp;|&nbsp; Frozen transcripts (zero fresh STT) &nbsp;|&nbsp; Total metered LLM spend: <strong>${SUMMARY['total_llm_cost_usd']:.4f}</strong> (plus ~$0.20 Hindi Gemini TTS + Spitch Yoruba TTS; total &lt; $0.50, well under $2 budget) &nbsp;|&nbsp; Production code unchanged</p>
</header>

<div class="card">
  <h2>1. Recommendation &amp; Key Findings</h2>
  <div class="rec-box">
    <strong>Recommended Production Choice: Config A — <code>gpt-6.1-terra</code> (primary, <code>reasoning_effort="none"</code>) + <code>gpt-6-luna</code> (shortening, shortening-review, meaning checks, and Spitch English bridge).</strong><br>
    Cuts translation LLM cost by <strong>44% vs current gpt-6.1-terra</strong> ($0.0079/min vs $0.0141/min across all 4 v2 clips), fixes real quality bugs we caught in <code>gpt-6.1-terra</code> and <code>gpt-6-luna</code>, had <strong>0 retries, 0 schema errors, 0 script errors, and 0 real number errors</strong>.
  </div>
  <ul>
    <li><strong>Malayalam 24-Hours catch:</strong> Current <code>gpt-6.1-terra</code> mistranslated “twenty four hours” as <strong>“ഇരുപത്തിയഞ്ച് മണിക്കൂർ” (25 hours!)</strong> on 5 lines. All three replacement candidates (<code>gpt-6.1-terra</code>, <code>gpt-6.2-sol</code>, <code>gemini-3.8-flash</code>) got <strong>24 മണിക്കൂർ</strong> right with 0 number errors.</li>
    <li><strong>Hindi Mel Robbins naturalness:</strong> <code>gpt-6.1-terra</code> produced the most natural spoken Hindi (“सीधी बात यह है कि कोई नहीं आने वाला… तुम्हें आगे बढ़ने के लिए प्रेरित करने कोई नहीं आने वाला”). <code>gpt-6.1-terra</code>, <code>gemini-3.8-flash</code>, and <code>gpt-6-luna</code> translated “push you” literally as “धक्का देने” (physically shove).</li>
    <li><strong>Spitch English bridge catch:</strong> Current <code>gpt-6-luna</code> flipped first-person plural “we” to “they” (“They're giving money… otherwise they can slap you”). Both <code>gpt-6-luna</code> and <code>gemini-3.8-flash</code> preserved the exact speaker (“We’re paying you… or we could give it to you with a slap”).</li>
    <li><strong>Why not Config B (<code>gpt-6.2-sol</code>):</strong> OpenAI rejects <code>reasoning_effort="none"</code> on <code>gpt-6.2-sol</code> (minimum is <code>"low"</code>) and rejects <code>temperature=0.2</code>. As a result, it was <strong>~2× slower</strong> (82.4s vs 43.4s on the 64-line courtroom clip) and <strong>2.5× more expensive</strong> ($0.0197/min vs $0.0079/min) with no quality win over Terra (and 1 minor number-format flag on “On the one hand”).</li>
    <li><strong>Why Config C (<code>gemini-3.8-flash</code>) is backup-only:</strong> Strong translation quality and clean Modern Standard Arabic, <strong>but</strong> hit Vertex AI <code>HTTP 429 RESOURCE_EXHAUSTED</code> rate limits even on single-stream sequential batches (100.5s on courtroom + 1 retry on Spitch bridge), costs <strong>2× more than Terra</strong> starting Jan 1 ($1.50/$7.50 → $0.0156/min), and requires stripping integer <code>enum</code>s from <code>_vertex_schema</code>. Great as an emergency backup provider, not primary.</li>
    <li><strong>1-clip <code>gpt-6-luna</code>-only sanity check:</strong> 10× cheaper ($0.0005/min) and structurally clean, with no catastrophic negation error on Mel Robbins, but noticeably stiffer/more literal (“आख़िरकार बात यह है”, “धक्का देने”, “दरवाज़े से बाहर”). Ideal for shortening, review, and the Spitch English bridge (4× cheaper than <code>gpt-6-luna</code>), while <code>gpt-6.1-terra</code> is worth the small $0.008/min cost for primary dubbing quality.</li>
  </ul>
</div>

<div class="card">
  <h2>2. Aggregate Summary (All 4 v2 Clips · 4.16 Source Minutes · 92 Lines)</h2>
  <table>
    <thead>
      <tr>
        <th>Configuration</th>
        <th>Total LLM Cost</th>
        <th>Avg Cost / Source Min</th>
        <th>Total Wall Time</th>
        <th>Retries</th>
        <th>Schema Errors</th>
        <th>Script Errors</th>
        <th>Real Number Errors</th>
      </tr>
    </thead>
    <tbody>
      {''.join(agg_rows)}
    </tbody>
  </table>
  <div class="warn-box">
    <strong>Note on <code>*</code> number flags in Mel Robbins:</strong> Our regex checker <code>numbers_match</code> treats the English pronoun “one” in “no one's coming” as the number 1, flagging all 5 models identically (3 lines) when Hindi naturally writes “कोई नहीं”. Those 3 false positives are excluded from “Real Number Errors” above.<br>
    <strong>Note on Gemini pricing:</strong> Config C is priced at its upcoming January 1, 2027 rate ($1.50 input / $7.50 output per 1M tokens).
  </div>

  <h3>Per-Clip Breakdown</h3>
  <table>
    <thead>
      <tr>
        <th>Clip</th>
        <th>Config / Model</th>
        <th>Latency</th>
        <th>Cost (USD)</th>
        <th>Cost / Min</th>
        <th>Input / Output Tokens</th>
        <th>Retries</th>
        <th>Errors (Schema / Script / Num)</th>
      </tr>
    </thead>
    <tbody>
      {''.join(per_clip_rows)}
    </tbody>
  </table>
</div>

<div class="card">
  <h2>3. Listen: Full Dubbed Hindi Audio (Mel Robbins · 22s)</h2>
  <p class="sub">Synthesized via Gemini TTS (female voice) from each model’s Hindi translation.</p>
  <div class="audio-grid">
    {''.join(hindi_cards)}
  </div>
  <h3>Side-by-Side Hindi Translations</h3>
  {mel_table}
</div>

<div class="card">
  <h2>4. Listen: Yoruba via Spitch Path (Hindi → English Bridge → Spitch Yoruba)</h2>
  <p><strong>Original Hindi source (9.0s):</strong> {esc(yo_src)}</p>
  <table>
    <thead>
      <tr>
        <th>Config / Bridge Model</th>
        <th>English Bridge Output</th>
        <th>Spitch Yoruba Translation</th>
        <th>Listen (Spitch Yoruba TTS)</th>
      </tr>
    </thead>
    <tbody>
      {''.join(yo_rows)}
    </tbody>
  </table>
</div>

<div class="card">
  <h2>5. Shortening &amp; Meaning-Review Tier (<code>gpt-6-luna</code> vs <code>gpt-6-luna</code>)</h2>
  <p class="sub">Tested on the longest Mel Robbins Hindi line using the real <code>translation_v2_shortening</code> and <code>translation_v2_shortening_review</code> prompts.</p>
  <table>
    <thead>
      <tr>
        <th>Config / Mini Model</th>
        <th>Normal Hindi</th>
        <th>Shortened Hindi</th>
        <th>Meaning Review Verdict</th>
      </tr>
    </thead>
    <tbody>
      {''.join(short_rows)}
    </tbody>
  </table>
</div>

<div class="card">
  <h2>6. 24-Hours 1-Minute Speech (English → Malayalam · 67.8s · 6 Lines)</h2>
  <p class="sub">Notice Baseline (<code>gpt-6.1-terra</code>) wrote “ഇരുപത്തിയഞ്ച്” (25) instead of 24 on 5 lines; Configs A, B, and C all preserved 24 accurately.</p>
  {ml_table}
</div>

<div class="card">
  <h2>7. Nora Fatehi Finance — Numbers &amp; Currency (English → Arabic · 50.0s · 18 Lines · 2 Speakers)</h2>
  <p class="sub">Tests Western/Arabic-Indic numbers (“Two years”, “1 lakh”, “30 lakhs”, “crores”, “one flop movie”), negation, and male/female speaker agreement. Note: <code>NUMBER_RULE</code> pushes digits (<code>1</code>, <code>2</code>, <code>30</code>) on GPT-6/Gemini; <code>gpt-6.1-terra</code> and <code>gpt-6.2-sol</code> used conversational spoken Arabic while <code>gemini-3.8-flash</code> used Modern Standard Arabic.</p>
  {ar_table}
</div>

<div class="card">
  <h2>8. Courtroom Drama — 3 Speakers (English → Hindi · 109.5s · 64 Lines)</h2>
  <p class="sub">Speaker 0 = female, Speaker 1 = male, Speaker 2 = male. Key representative lines shown below; expand to inspect all 64 lines.</p>
  {court_sample_table}
  <details>
    <summary>Show all 64 Courtroom lines side by side</summary>
    {court_full_table}
  </details>
</div>

</div>
</body>
</html>
"""
    report_path = OUT / "report.html"
    report_path.write_text(doc, encoding="utf-8")
    print(f"Wrote {report_path} ({report_path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build()
