"""Create a controlled two-speaker rapid clip using real voices (provider usage).

Output is scratch media, not an account translation or credit transaction.
"""
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=True)
os.environ["JOBS_DIR"] = str(root / "isolated-history")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services/translation-worker"))
import numpy as np
from pipeline import synthesize_speech
from video_jobs import _decode, _write_wav, SR

dialogue = [
    ("a", "male", "We need to leave now. The last train departs in ten minutes, and we still have to collect our bags."),
    ("b", "female", "Wait, I left the tickets upstairs. Take the bags outside, and I will meet you at the station entrance."),
    ("a", "male", "All right. Please call me if the plan changes. I will wait beside the ticket machines near the main doors."),
]
chunks, annotations, cursor = [], [], 0
for i, (speaker, gender, text) in enumerate(dialogue):
    path = synthesize_speech(text, "en-US", speaker, gender, root / f"source_{i}")
    # Deliberately rapid delivery; generated dubbing itself never exceeds 1.5x.
    audio = _decode(path, tempo=1.8)
    annotations.append({"start": cursor / SR, "end": (cursor + len(audio)) / SR,
                        "text": text, "speaker": speaker, "gender": gender,
                        "diarized": True, "stt_provider": "controlled annotation"})
    chunks.append(audio)
    cursor += len(audio)
    gap = 3 if i == 1 else .03
    silence = np.zeros(round(gap * SR), dtype=np.float32)
    chunks.append(silence)
    cursor += len(silence)
_write_wav(root / "source.wav", np.concatenate(chunks))
(root / "annotations.json").write_text(json.dumps(annotations, indent=2))
subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=25",
                "-i", str(root / "source.wav"), "-shortest", "-c:v", "libx264", "-preset", "ultrafast",
                "-c:a", "aac", str(root / "rapid-dialogue.mp4")], check=True)
print(f"Created controlled two-speaker clip: {cursor / SR:.2f} seconds")
