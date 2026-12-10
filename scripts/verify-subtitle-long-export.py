"""115-second synthetic export: background preparation, real progress and copied audio."""
import hashlib
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/translation-worker"))
import subtitle_renders as exports
from video_jobs import Job

directory = ROOT / "generated-artifacts/subtitle-samples/long-export"
directory.mkdir(parents=True, exist_ok=True)
source = directory / "output.mp4"
exports.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=360x640:r=12",
             "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
             "-t", "115", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "2", "-c:a", "aac", str(source)])
job = Job("d"*32, directory, source, "mr", "en", None, 115, 2, stage="done",
          transcript=[{"start": 0, "end": 115, "text": "अनुवाद का नमूना"}])
start = time.monotonic()
render_id = exports.prepare(job)
observed = []
future = exports._running[(job.id, render_id)]
while not future.done():
    state = exports.status(job, render_id)
    observed.append(state["progress"])
    time.sleep(.1)
future.result()
_, video = exports.paths(job, render_id)
assert exports.status(job, render_id)["status"] == "ready"
assert any(0 < percent < 100 for percent in observed), observed
def audio_hash(path):
    data = exports.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:a:0",
                        "-c:a", "copy", "-f", "adts", "-"]).stdout
    return hashlib.sha256(data).hexdigest()
assert audio_hash(source) == audio_hash(video), "Audio was changed"
def probe(path):
    return json.loads(exports.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
                                  "-show_entries", "stream=nb_read_frames:format=duration", "-of", "json", str(path)]).stdout)
before, after = probe(source), probe(video)
assert before["streams"][0]["nb_read_frames"] == after["streams"][0]["nb_read_frames"]
assert abs(float(before["format"]["duration"])-float(after["format"]["duration"])) < .1
report = {"synthetic_duration_seconds": 115, "elapsed_seconds": time.monotonic()-start,
          "per_attempt_limit_seconds": exports.render_timeout(115),
          "observed_encoder_percentages": sorted(set(observed)), "audio_unchanged": True,
          "frames_before": before["streams"][0]["nb_read_frames"], "frames_after": after["streams"][0]["nb_read_frames"]}
(directory / "verification.json").write_text(json.dumps(report, indent=2))
print(json.dumps(report, indent=2))
