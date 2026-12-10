"""Real offline mux beyond the allowance: deliver, admin flag, moving tail."""
import json
from pathlib import Path
import socket
import subprocess
import sys
from unittest.mock import patch
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import pipeline as p
import video_jobs as j


def denied(*args, **kwargs):
    raise AssertionError("No network in free moving-frame verification")


def main():
    socket.socket.connect = denied
    socket.create_connection = denied
    directory = ROOT / "generated-artifacts/dubbing-cache-analysis/moving-fixture"
    directory.mkdir(parents=True, exist_ok=True)
    source = directory / "input.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i",
                    "testsrc2=duration=4:size=160x96:rate=12",
                    "-f", "lavfi", "-i", "sine=frequency=110:duration=4",
                    "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(source)],
                   check=True)
    job = j.Job("c" * 32, directory, source, "ta", "en", None, 4, 0)
    utts = [p.Utterance(0, 2, "Hello.", "0", "male"),
            p.Utterance(2, 4, "Goodbye.", "1", "female")]
    job.transcript = [{"text": "வணக்கம்.", "original": "Hello.",
                       "steps": {"translation": {"version": "v2"}}},
                      {"text": "போய் வருகிறேன்.", "original": "Goodbye.",
                       "steps": {"translation": {"version": "v2"}}}]

    def dub(track, *args, **kwargs):
        track.resize(j.SR * 8, refcheck=False)
        track[:] = .1 * np.sin(np.arange(j.SR * 8) * 2 * np.pi * 330 / j.SR)
        job.dub_cursor_samples = j.SR * 8
        job.completed_lines = 2
        job.completed_duration_sec = 4

    with (patch.dict("os.environ", {"TRANSLATION_V2_ENABLED": "true"}),
          patch("translation_v2_streaming.enabled", return_value=False),
          patch.object(j, "transcribe_utterances", return_value=utts),
          patch("translation_v2_jobs.prepare", return_value=(utts, ["வணக்கம்.", "போய் வருகிறேன்."], ["", ""])),
          patch.object(j, "_dub_lines", side_effect=dub),
          patch("translation_v2_overflow.repair_overflow") as final_pass):
        j._process_inner(job)
    assert final_pass.call_count == 1
    output = directory / "output.mp4"
    duration = j._probe_duration(output)
    assert duration >= 8 and job.public()["over_length"]
    hashes = subprocess.run(["ffmpeg", "-v", "error", "-ss", "7", "-i", str(output),
                             "-an", "-f", "framemd5", "-"], check=True, capture_output=True, text=True)
    distinct = {line.split(",")[-1].strip() for line in hashes.stdout.splitlines() if not line.startswith("#")}
    assert len(distinct) >= 3
    report = {"network_calls": 0, "source_seconds": 4, "allowance_seconds": 3,
              "output_seconds": duration, "whole_overlong_result_delivered": output.exists(),
              "admin_over_length": job.public()["over_length"], "final_pass_invocations": 1,
              "distinct_final_second_frames": len(distinct), "fixture": "Synthetic moving video and tones, not speech"}
    (directory.parent / "moving-verification.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
