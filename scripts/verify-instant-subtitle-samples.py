"""Compare the actual shipped sprite crops with actual encoded video frames."""
import json
import sys
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from subtitle_renders import render, paths, run, Style, make_styled_frame
from video_jobs import Job

OUT = ROOT / "generated-artifacts/subtitle-samples"
TEXT = json.loads((OUT / "samples.json").read_text())
source = OUT / "background.mp4"
report = []
def pixels(file, height, width):
    data = run(["ffmpeg", "-v", "error", "-i", str(file), "-frames:v", "1",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]).stdout
    return np.frombuffer(data, dtype=np.uint8).reshape(height, width, 3)
for shape, w, h in [("landscape", 640, 360), ("portrait", 360, 640), ("square", 480, 480)]:
    source = OUT / f"background-{shape}.mp4"
    for language, text in TEXT.items():
        web = ROOT / f"artifacts/avt-website/public/subtitle-samples/{shape}/{language}.png"
        sprite = pixels(web, h*2, w*3)
        native = ROOT / f"artifacts/blank-expo-app/assets/subtitle-samples/{shape}/{language}.png"
        assert native.read_bytes() == web.read_bytes()
        directory = OUT / "video-comparisons" / shape / language
        directory.mkdir(parents=True, exist_ok=True)
        job = Job("a"*32, directory, source, language, "en", None, 1, 1,
                  stage="done", subtitles_only=True, transcript=[{"start": 0, "end": 1, "text": text}])
        import shutil
        shutil.copyfile(source, directory / "output.mp4")
        previous = None
        for row, position in enumerate(["bottom", "middle"]):
            for col, size in enumerate(["small", "medium", "large"]):
                render_id = f"{position}-{size}"
                render(job, Style(position=position, size=size), render_id)
                _, video = paths(job, render_id)
                actual = pixels(video, h, w)
                sample = sprite[row*h:(row+1)*h, col*w:(col+1)*w]
                error = float(np.abs(sample.astype(float) - actual.astype(float)).mean())
                assert error < 4, (shape, language, render_id, error)
                if previous is not None:
                    assert not np.array_equal(previous, sample), (shape, language, render_id, "identical sizes")
                previous = sample
                y, x = np.where(np.all(actual > 180, axis=2))
                assert len(x) > 10 and x.min() > 1 and x.max() < w-2, (shape, language, render_id, "clipped/missing text")
                report.append({"shape": shape, "language": language, "style": render_id, "mean_pixel_error": error})
    print(f"PASS {shape} preview/output comparisons", flush=True)

# Quantify single-line glyphs, rather than font-size constants or page height.
sizes = {}
source = OUT / "background-landscape.mp4"
for language, word in {"en":"Subtitle", "hi":"अनुवाद", "ta":"வசனம்", "kn":"ಕನ್ನಡ", "ar":"الترجمة", "ur":"مثال"}.items():
    heights = []
    for size, target in [("small", .035), ("medium", .045), ("large", .060)]:
        image = OUT / f"measure-{language}-{size}.png"
        make_styled_frame(source, image, language, word, Style(position="middle", size=size))
        y, x = np.where(np.all(pixels(image, 360, 640) > 180, axis=2))
        height = int(y.max() - y.min() + 1)
        assert .7 * target <= height / 360 <= 1.45 * target, (language, size, height / 360, target)
        heights.append(height)
    assert heights[1] >= heights[0] * 1.15 and heights[2] >= heights[1] * 1.15, (language, heights)
    sizes[language] = heights
(OUT / "verification.json").write_text(json.dumps({"comparisons": report, "visible_glyph_heights": sizes}, indent=2))
print(f"PASS {len(report)} shipped-preview vs actual-video comparisons; all six styles across {len(TEXT)} font groups.")
print("Visible glyph heights, small/medium/large on 360px-high video:", sizes)
