"""Manual real-provider check. Does not submit jobs or adjust customer credits.

Run with the API's Python dependencies on PYTHONPATH. Provider usage is billed.
Use a short rapid-dialogue excerpt; output stays in the supplied scratch folder.
"""
import argparse
import json
import os
from pathlib import Path
import sys

parser = argparse.ArgumentParser()
parser.add_argument("clip", type=Path)
parser.add_argument("--output-dir", type=Path, required=True)
parser.add_argument("--target", default="sv-SE")
parser.add_argument("--source", default="auto")
parser.add_argument("--annotations", type=Path, help="Known source-line timings for a controlled clip; skips STT only.")
args = parser.parse_args()
args.output_dir.mkdir(parents=True, exist_ok=True)
os.environ["JOBS_DIR"] = str(args.output_dir / "isolated-history")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services/translation-worker"))

import video_jobs as jobs
from pipeline import Utterance

if args.annotations:
    annotations = json.loads(args.annotations.read_text())
    known_lines = [Utterance(**line) for line in annotations]
    jobs.transcribe_utterances = lambda *a, **kw: known_lines

duration = jobs._probe_duration(args.clip)
if not duration or duration > 30:
    raise SystemExit("Use a short, non-empty clip of at most 30 seconds.")
job = jobs.Job("rapid-dialogue-verification", args.output_dir, args.clip.resolve(),
               args.target, args.source, None, duration, 1, audio_mode="mute")
jobs._process(job)
timings = [line["timing"] for line in job.transcript]
if len(timings) < 2:
    raise SystemExit("Inconclusive: this excerpt produced fewer than two timed lines.")
overlaps = sum(current["start"] < previous["end"] for previous, current in zip(timings, timings[1:]))
minimum_gap = min(current["start"] - previous["end"] for previous, current in zip(timings, timings[1:]))
if overlaps or minimum_gap < jobs.VOICE_GAP_SECONDS - 1 / jobs.SR:
    raise SystemExit("Voice overlap or insufficient inter-line gap detected.")
summary = {
    "line_count": len(timings), "speaker_count": len({line["speaker"] for line in job.transcript}),
    "detected_source": job.detected_language, "target": args.target,
    "transcription": "known clip annotations" if args.annotations else "live provider",
    "overlaps": overlaps, "minimum_gap_seconds": round(minimum_gap, 6),
    **job.dub_stats,
    "timings": timings,
}
(args.output_dir / "timing-report.json").write_text(json.dumps(summary, indent=2))
print(json.dumps({key: value for key, value in summary.items() if key != "timings"}, indent=2))
