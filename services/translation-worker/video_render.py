"""Audio preparation, lossless timestamp retiming and safe full-encode fallback."""
import json
import subprocess
import time

from translation_metrics import measure


def video_info(path):
    from processing_deadlines import timeout
    result = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                             "-show_entries", "stream=codec_name,duration,start_time,width,height:stream_side_data=rotation:stream_tags=rotate",
                             "-of", "json", str(path)], capture_output=True, text=True, check=True, timeout=timeout(30))
    streams = json.loads(result.stdout).get("streams", [])
    return streams[0] if streams else None


def render(job, dub_wav, out, overflow):
    if getattr(job, "audio_only", False):
        from audio_output import render_audio
        return render_audio(job, dub_wav, out)
    from video_jobs import _audio_filter, _ffmpeg, _probe_duration, _check_cancelled, PipelineError, SR
    stats = job.dub_stats.setdefault("finishing", {})
    partial_seconds = max(job.completed_duration_sec, job.dub_cursor_samples/SR)
    trim = ["-t", str(partial_seconds)] if job.partial else []
    factor = (job.duration+overflow)/job.duration if overflow else 1
    audio = job.dir/"mixed-audio.m4a"
    video = job.dir/"processed-video.mp4"
    mix = "[0:a:0]volume=1,asetpts=PTS-STARTPTS[a]" if job.subtitles_only else _audio_filter(job)
    begin = time.monotonic()
    with measure("finishing_audio_mix_encode"):
        _ffmpeg("-i", job.input_path, "-i", dub_wav, "-filter_complex", mix, "-map", "[a]",
                *trim, "-c:a", "aac", "-b:a", "128k", audio, job=job)
    stats["audio_mix_encode_seconds"] = round(time.monotonic()-begin, 4)
    with measure("finishing_input_probe"):
        info = video_info(job.input_path)
    video_input = job.input_path
    begin = time.monotonic()
    with measure("finishing_video_processing"):
        if info:
            if info.get("width") and info.get("height"):
                from subtitles import display_size
                job.video_width, job.video_height = display_size(info)
            # No pixel edits and no joins. Validate the conservative fast path.
            compatible = (info.get("codec_name") == "h264"
                          and 0 <= float(info.get("start_time") or 0) <= 1
                          and float(info.get("duration") or 0) >= job.duration-.2)
            mode = "full_reencode"
            reason = "partial_video" if job.partial else "incompatible_codec_or_timeline"
            if compatible and not job.partial:
                try:
                    retime = ["-bsf:v", f"setts=pts=(PTS-STARTPTS)*{factor:.9f}:dts=(DTS-STARTPTS)*{factor:.9f}:duration=DURATION*{factor:.9f}"] if overflow else []
                    _ffmpeg("-i", job.input_path, "-map", "0:v:0", "-an", "-c:v", "copy",
                            *retime, video, job=job)
                    duration = _probe_duration(video)
                    if duration is None or abs(duration-job.duration*factor) > .2:
                        raise PipelineError("Copied video timestamps did not match the complete dialogue.")
                    mode = "timestamp_stream_copy" if overflow else "stream_copy"
                    reason = ""
                except (subprocess.CalledProcessError, PipelineError):
                    _check_cancelled(job)
                    reason = "timestamp_copy_validation_failed"
            if mode == "full_reencode":
                encode_started = time.monotonic()
                filters = ["-vf", f"setpts=(PTS-STARTPTS)*{factor:.9f}"] if overflow else []
                with measure("finishing_full_reencode"):
                    _ffmpeg("-i", job.input_path, "-map", "0:v:0", "-an", *filters,
                            *trim, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                            "-pix_fmt", "yuv420p", video, job=job)
                stats["full_reencode_seconds"] = round(time.monotonic()-encode_started, 4)
            stats.update({"video_mode": mode, "fallback_reason": reason, "stretch_factor": factor,
                          "segment_joins": 0, "pixels_reencoded": mode == "full_reencode"})
            video_input = video
        else:
            stats["video_mode"] = "audio_only"
    stats["video_processing_seconds"] = round(time.monotonic()-begin, 4)
    begin = time.monotonic()
    with measure("finishing_mux_faststart"):
        _ffmpeg("-i", video_input, "-i", audio, "-map", "0:v:0?", "-map", "1:a:0",
                *trim, "-c:v", "copy", "-c:a", "copy", "-movflags", "+faststart", out, job=job)
    stats["mux_faststart_seconds"] = round(time.monotonic()-begin, 4)
