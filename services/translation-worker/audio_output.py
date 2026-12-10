"""Audio containers, real stream classification and portable download names."""
import json
from pathlib import Path
import re
import subprocess

FORMATS = {
    "m4a": ("audio/mp4", ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]),
    "mp3": ("audio/mpeg", ["-c:a", "libmp3lame", "-b:a", "192k"]),
    "wav": ("audio/wav", ["-c:a", "pcm_s16le"]),
    "ogg": ("audio/ogg", ["-c:a", "libopus", "-b:a", "96k"]),
    "opus": ("audio/ogg", ["-c:a", "libopus", "-b:a", "96k", "-f", "ogg"]),
}

def media_tracks(path):
    from processing_deadlines import timeout
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json",
                            str(path)], capture_output=True, text=True, check=True, timeout=timeout(30))
    streams = json.loads(probe.stdout)["streams"]
    return {"has_video": any(s["codec_type"] == "video" and
        not s.get("disposition", {}).get("attached_pic") for s in streams),
        "has_audio": any(s["codec_type"] == "audio" for s in streams)}

def require_dubbable_tracks(tracks, add_subtitles=False, subtitles_only=False):
    from fastapi import HTTPException
    if not tracks["has_audio"]:
        raise HTTPException(400, "This video has no speech to translate")
    if not tracks["has_video"] and (add_subtitles or subtitles_only):
        raise HTTPException(400, "Audio file: subtitles aren’t available.")

def configure(job):
    tracks = media_tracks(job.input_path)
    job.audio_only = not tracks["has_video"]
    if job.audio_only:
        ext = Path(job.filename).suffix.lower().lstrip(".")
        job.output_extension = "ogg" if ext == "oga" else ext if ext in FORMATS else "m4a"
        job.output_mime = FORMATS[job.output_extension][0]

def output_name(job):
    return "output." + job.output_extension

def download_name(job):
    from pipeline import TARGET_NAMES
    stem = Path(job.filename).stem
    language = TARGET_NAMES.get(job.target_lang.replace("_", "-").split("-")[0], job.target_lang)
    # Keep Unicode and spaces; remove path separators, controls and unsafe OS characters.
    clean = lambda s: re.sub(r'[\x00-\x1f\x7f/\\<>:"|?*]', "_", s).strip(" .")[:150]
    return f"{clean(stem) or 'translation'} ({clean(language)}).{job.output_extension}"

def render_audio(job, dub_wav, out):
    from video_jobs import _ffmpeg, _audio_filter, SR
    from translation_metrics import measure
    trim = ["-t", str(max(job.completed_duration_sec, job.dub_cursor_samples / SR))] if job.partial else []
    mix = "[0:a:0]volume=1,asetpts=PTS-STARTPTS[a]" if job.subtitles_only else _audio_filter(job)
    with measure("finishing_audio_mix_encode"):
        _ffmpeg("-i", job.input_path, "-i", dub_wav, "-filter_complex", mix, "-map", "[a]", "-vn",
                *trim, *FORMATS[job.output_extension][1], out, job=job)
    # Previews are playback-only. Exports always use output.<original format>.
    if job.output_extension != "m4a":
        _ffmpeg("-i", out, "-vn", *FORMATS["m4a"][1], job.dir / "preview.m4a", job=job)
    _ffmpeg("-i", job.input_path, "-vn", *FORMATS["m4a"][1], job.dir / "original-preview.m4a", job=job)
    job.dub_stats.setdefault("finishing", {}).update(video_mode="audio_only", pixels_reencoded=False)
