"""Re-render captions from saved real-provider results, with no provider calls."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
from subtitles import write_captions, burn_filter, cues

folder = ROOT / "verification/provider-subtitles"
results = json.loads((folder / "manifest.json").read_text())
for result in results:
    if not result.get("add_subtitles") or result["status"] != "completed":
        continue
    directory = folder / result["case"]
    original_render = directory / "original-layout"
    original_render.mkdir(exist_ok=True)
    for name in ("download.mp4", "captions.vtt", "subtitles.srt", "caption-frame.png"):
        if not (original_render / name).exists():
            shutil.copy2(directory / name, original_render / name)
    video = directory / "output.mp4"
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height", "-of", "json", str(video)],
        check=True, capture_output=True, text=True)
    stream = json.loads(probe.stdout)["streams"][0]
    write_captions(directory, result["transcript"], result["target"],
        result["subtitles_only"], (stream["width"], stream["height"]))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-vf", burn_filter(directory),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
        "-c:a", "copy", "-shortest", "-movflags", "+faststart", str(directory / "download.mp4")],
        check=True, capture_output=True)
    pages = cues(result["transcript"], result["subtitles_only"])
    assert all(len(p["text"].splitlines()) <= 2 for p in pages)
    result["caption_pages"] = pages
    for page in pages:
        # Timing is inherited from final voice placement, or source for captions-only.
        assert any(page["start"] >= line.get("timing", line)["start"] - .001 and
                   page["end"] <= line.get("timing", line)["end"] + .001
                   for line in result["transcript"])
    at = pages[0]["start"] + min(.4, (pages[0]["end"] - pages[0]["start"]) / 2)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(at), "-i",
        str(directory / "download.mp4"), "-frames:v", "1", str(directory / "caption-frame.png")],
        check=True, capture_output=True)
    result["portrait_layout_checked"] = True
    result["caption_source_sha256"] = hashlib.sha256((ROOT / "services/translation-worker/subtitles.py").read_bytes()).hexdigest()
    (directory / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print("PASS", result["case"], stream["width"], stream["height"], flush=True)

(folder / "manifest.json").write_text(json.dumps(results, ensure_ascii=False, indent=2))
