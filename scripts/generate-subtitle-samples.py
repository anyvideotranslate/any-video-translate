"""Regenerate bounded static six-style atlases using the final libass renderer.
No customer media, provider requests or billing. Outputs small deployable assets.
"""
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from subtitle_renders import make_styled_frame, run, Style
from subtitle_sample_text import TEXT
OUT = ROOT / "generated-artifacts/subtitle-samples"
WEB = ROOT / "artifacts/avt-website/public/subtitle-samples"
NATIVE = ROOT / "artifacts/blank-expo-app/assets/subtitle-samples"
for directory in [OUT, WEB, NATIVE]:
    directory.mkdir(parents=True, exist_ok=True)
for shape, w, h in [("landscape", 640, 360), ("portrait", 360, 640), ("square", 480, 480)]:
    if len(sys.argv) > 1 and shape != sys.argv[1]:
        continue
    source = OUT / f"background-{shape}.mp4"
    run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x243560:s={w}x{h}:r=1",
         "-t", "1", "-c:v", "libx264", "-threads", "1", str(source)])
    for language, text in TEXT.items():
        files = []
        for position in ["bottom", "middle"]:
            for size in ["small", "medium", "large"]:
                output = OUT / f"{shape}-{language}-{position}-{size}.png"
                make_styled_frame(source, output, language, text, Style(position=position, size=size))
                files += ["-i", str(output)]
        atlas = WEB / shape / f"{language}.png"
        atlas.parent.mkdir(parents=True, exist_ok=True)
        run(["ffmpeg", "-v", "error", "-y", *files, "-filter_complex",
             f"xstack=inputs=6:layout=0_0|{w}_0|{w*2}_0|0_{h}|{w}_{h}|{w*2}_{h}",
             "-frames:v", "1", "-threads", "1", str(atlas)])
        native = NATIVE / shape / atlas.name
        native.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(atlas, native)
        if shape == "landscape":
            shutil.copyfile(atlas, WEB / atlas.name)
            shutil.copyfile(atlas, NATIVE / atlas.name)
    print(f"Generated {shape} atlases", flush=True)
shutil.copyfile(OUT / "background-landscape.mp4", OUT / "background.mp4")
(OUT / "samples.json").write_text(json.dumps(TEXT, ensure_ascii=False, indent=2))
print(f"Generated {len(TEXT)} six-style atlases, identical for website and app.")
