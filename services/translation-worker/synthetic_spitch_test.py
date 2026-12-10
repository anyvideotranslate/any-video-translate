"""Opt-in paid-provider smoke test. No customer reservation or billing mutation.

Run only when explicitly requested. Uses the same account-wide quota gateway.
Generated source speech is NOT evidence of recognition accuracy on real recordings.
"""
import json
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from unittest.mock import patch
import pipeline as p
import spitch_api
import video_jobs as jobs


def main():
    output = Path(__file__).resolve().parent.parent / "attached_assets" / "spitch_synthetic_test"
    output.mkdir(parents=True, exist_ok=True)
    original = "Ẹ káàrọ̀. Orúkọ mi ni Adé. Mo fẹ́ lọ sí ọjà láti ra oúnjẹ."
    access = p.AFRICAN_ACCESS.set(True)
    price = p.AFRICAN_PRICE.set(4)
    try:
        source_wav = output / "synthetic_yoruba_source.wav"
        marked = original
        if not source_wav.exists():
            print("Generating clearly labelled synthetic Yoruba source.", flush=True)
            marked = p._spitch_text("diacritics", {"text": original, "language": "yo"})
            audio = spitch_api.synthesize(marked, "yo", "femi",
                sleep=lambda seconds: p._sleep_with_cancellation(seconds, None), check=lambda: None)
            source_wav.write_bytes(audio)
        duration = p._audio_duration(source_wav)
        fonts = list((output.parent.parent / "node_modules").glob(
            ".pnpm/@expo-google-fonts+nunito*/node_modules/@expo-google-fonts/nunito/700Bold/*.ttf"))
        vf = []
        if fonts:
            vf = ["-vf", f"drawtext=fontfile={fonts[0]}:text='SYNTHETIC YORUBA TEST':fontcolor=white:fontsize=32:x=(w-text_w)/2:y=(h-text_h)/2"]
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x24173a:s=960x540:r=25",
            "-i", str(source_wav), "-t", str(duration), *vf, "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-movflags", "+faststart", str(output / "synthetic_yoruba_source.mp4")], check=True)
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            source = directory / "input.mp4"
            shutil.copyfile(output / "synthetic_yoruba_source.mp4", source)
            job = jobs.Job(uuid.uuid4().hex, directory, source, "yo", "yo", None, duration, 4,
                audio_mode="mute", filename="synthetic_yoruba_source.mp4", african_access=True, confirmed_multiplier=4)
            def checkpoint(job):
                print(f"Pipeline stage: {job.stage}", flush=True)
            # Exercise real provider calls, voice preparation, threaded synthesis,
            # timing and MP4 muxing, without pretending this is a customer job.
            with patch.object(jobs, "_persist_job", side_effect=checkpoint), patch.object(jobs, "_schedule_history"):
                jobs._process(job)
            shutil.copyfile(directory / "output.mp4", output / "synthetic_yoruba_roundtrip.mp4")
            report = {"sample_type": "synthetic generated speech, NOT a real recording",
                "path": "Yoruba → English (GPT-4o mini) → Yoruba (Spitch), Yoruba diacritics, Spitch voice",
                "source_text": original, "source_tone_marked": marked, "source_voice": "femi",
                "duration_seconds": duration, "providers": sorted(job.providers_used), "lines": job.transcript,
                "limitations": "No native-speaker review; no real-recording accuracy measurement; no other language quality claim."}
            (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
            print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
            print("SYNTHETIC_TEST_COMPLETE", flush=True)
    finally:
        p.AFRICAN_ACCESS.reset(access)
        p.AFRICAN_PRICE.reset(price)


if __name__ == "__main__":
    main()
