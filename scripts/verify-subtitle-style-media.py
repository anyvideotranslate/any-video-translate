"""Offline real-FFmpeg style matrix; no provider calls, customer jobs or billing."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from subtitle_renders import render, run, make_frame, make_styled_frame, paths
from video_jobs import Job
from subtitles import style_geometry
import numpy as np

OUT = ROOT / "generated-artifacts/result-redesign"
OUT.mkdir(parents=True, exist_ok=True)
report = []
samples = {
    "hi": "यह असंभव है, क्योंकि यह एक अनुवाद है।",
    "ta": "இது ஒரு மொழிபெயர்ப்பு எடுத்துக்காட்டு.",
    "ks": "تُہِی چھِوا؟ یہ ایک عبارت ہے۔",
}
for label, w, h in [("portrait", 360, 640), ("landscape", 640, 360), ("square", 480, 480)]:
    directory = OUT / label
    directory.mkdir(exist_ok=True)
    source = directory / "output.mp4"
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "lavfi", "-i",
         f"color=c=0x243560:s={w}x{h}:r=12", "-f", "lavfi", "-i", "sine=frequency=440",
         "-t", "2", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", str(source)])
    make_frame(source, directory / "frame.jpg")
    for lang, text in samples.items():
        for size in ["small", "medium", "large"]:
            for position in ["bottom", "middle"]:
                job = Job("a"*32, directory, source, lang, "kn", None, 2, 1,
                          stage="done", subtitles_only=True,
                          transcript=[{"start": 0, "end": 2, "text": text}])
                render_id = f"{position}-{size}"
                render(job, type("Style", (), {"position": position, "size": size})(), render_id)
                _, output = paths(job, render_id)
                frame = directory / f"{lang}-{position}-{size}.jpg"
                make_frame(output, frame)
                rgb = run(["ffmpeg", "-v", "error", "-i", str(output), "-frames:v", "1",
                           "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]).stdout
                a = np.frombuffer(rgb, dtype=np.uint8).reshape(h, w, 3)
                mask = np.all(a > 180, axis=2)
                ys, xs = np.where(mask)
                assert len(xs) > 5, (label, lang, size, position, "no visible text")
                assert xs.min() > 1 and xs.max() < w-2, (label, lang, size, position, "clipping")
                if position == "middle":
                    assert h*.3 < (ys.min()+ys.max())/2 < h*.7
                else:
                    assert ys.max() > h*.8 and ys.max() < h*.98
                preview = directory / f"{lang}-{position}-{size}-preview.png"
                make_styled_frame(source, preview, lang, text, type("Style", (), {"position": position, "size": size})())
                preview_bytes = run(["ffmpeg", "-v", "error", "-i", str(preview), "-frames:v", "1",
                                     "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]).stdout
                scale = min(1, 640 / max(w, h))
                image = np.frombuffer(preview_bytes, dtype=np.uint8).reshape(round(h * scale), round(w * scale), 3)
                comparison = run(["ffmpeg", "-v", "error", "-i", str(output), "-frames:v", "1",
                                  "-vf", f"scale={round(w*scale)}:{round(h*scale)}",
                                  "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]).stdout
                actual = np.frombuffer(comparison, dtype=np.uint8).reshape(image.shape)
                # Preview is lossless; final H.264 introduces small compression
                # differences. Compare actual pixels, not CSS size constants.
                error = float(np.abs(image.astype(float) - actual.astype(float)).mean())
                assert error < 4, (label, lang, size, position, "preview differs from burned output", error)
                report.append({"geometry": label, "language": lang, "size": size, "position": position,
                               "preview_mean_pixel_error": round(error, 4),
                               "bounds": [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]})
(OUT / "media-matrix.json").write_text(json.dumps(report, indent=2))
print(f"PASS {len(report)} actual FFmpeg styled exports; no clipped text, all positions correct. Evidence: {OUT}")
