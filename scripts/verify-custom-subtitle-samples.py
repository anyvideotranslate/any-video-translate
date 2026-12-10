"""Exact nonstandard aspect-ratio samples vs actual videos; no paid operations."""
import base64
import json
import shutil
import sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from subtitle_renders import Style, sample_atlas, render, paths, run
from subtitle_sample_text import TEXT
from video_jobs import Job

out = ROOT / "generated-artifacts/subtitle-samples/custom"
out.mkdir(parents=True, exist_ok=True)
report = []
def pixels(path, width, height, resize=False):
    command = ["ffmpeg", "-v", "error", "-i", str(path)]
    if resize:
        command += ["-vf", f"scale={width}:{height}"]
    raw = run(command + ["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]).stdout
    return np.frombuffer(raw, dtype=np.uint8).reshape(height, width, 3)

for width, height in [(360, 780), (640, 480)]:
    directory = out / f"{width}x{height}"
    directory.mkdir(exist_ok=True)
    source = directory / "output.mp4"
    run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x243560:s={width}x{height}:r=12",
         "-t", "1", "-c:v", "libx264", "-threads", "1", str(source)])
    image = directory / "sample.png"
    image.write_bytes(base64.b64decode(sample_atlas(width, height, "hi").split(",", 1)[1]))
    factor = min(1, 640 / max(width, height))
    w, h = round(width * factor), round(height * factor)
    atlas = pixels(image, w * 3, h * 2)
    job = Job("c"*32, directory, source, "hi", "en", None, 1, 1, stage="done",
              subtitles_only=True, transcript=[{"start": 0, "end": 1, "text": TEXT["hi"]}])
    for row, position in enumerate(("bottom", "middle")):
        for col, size in enumerate(("small", "medium", "large")):
            render_id = f"{position}-{size}"
            render(job, Style(position=position, size=size), render_id)
            _, video = paths(job, render_id)
            actual = pixels(video, w, h, True)
            sample = atlas[row*h:(row+1)*h, col*w:(col+1)*w]
            error = float(np.abs(actual.astype(float)-sample.astype(float)).mean())
            assert error < 4, (width, height, render_id, error)
            report.append({"width": width, "height": height, "style": render_id, "mean_pixel_error": error})
(out / "verification.json").write_text(json.dumps(report, indent=2))
print(f"PASS {len(report)} custom-shape preview/video comparisons.")
