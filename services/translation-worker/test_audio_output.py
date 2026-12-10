"""Generated real media only. No STT, TTS, billing or external provider calls."""
import json
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
import httpx
from fastapi import FastAPI
from audio_output import configure, download_name, output_name, render_audio
import video_jobs as jobs
from job_storage import JobStorage
from test_job_storage import MemoryObjects

def probe(path):
    return json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams","-show_format","-of","json",str(path)]))

class AudioOutputTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_formats_and_fallback_preview_remain_audio_through_download_and_storage(self):
        for index,(ext,codec) in enumerate([("m4a","aac"),("mp3","libmp3lame"),("wav","pcm_s16le"),
                                          ("ogg","libopus"),("opus","libopus"),("flac","flac")]):
            with self.subTest(extension=ext), tempfile.TemporaryDirectory() as directory:
                root=Path(directory)
                original=root/f"input.{ext}"
                subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","sine=frequency=440:duration=1.2",
                                "-c:a",codec,str(original)],check=True)
                dub=root/"dub.wav"
                subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","sine=frequency=660:duration=1.3",str(dub)],check=True)
                job=jobs.Job(f"{index+1:032x}",root,original,"ta","en",None,1.2,5,
                    filename=f"Family voice note.{ext}",owner_id="fixture",audio_mode="mute",
                    stage="done",finished=time.time(),add_subtitles=True)
                configure(job)
                self.assertTrue(job.audio_only)
                expected_ext=ext if ext!="flac" else "m4a"
                self.assertEqual(job.output_extension,expected_ext)
                self.assertEqual(download_name(job),f"Family voice note (Tamil).{expected_ext}")
                out=root/output_name(job)
                render_audio(job,dub,out)
                streams=probe(out)["streams"]
                self.assertTrue(all(s["codec_type"]=="audio" for s in streams))
                self.assertEqual(streams[0]["codec_name"],{"m4a":"aac","mp3":"mp3","wav":"pcm_s16le","ogg":"opus","opus":"opus"}[expected_ext])
                self.assertGreaterEqual(float(probe(out)["format"]["duration"]),1.2)
                preview=out if expected_ext=="m4a" else root/"preview.m4a"
                self.assertEqual(probe(preview)["streams"][0]["codec_name"],"aac")
                objects=MemoryObjects()
                storage=JobStorage(objects,namespace="audio-fixture")
                storage.save(job)
                for path in [out,preview,root/"original-preview.m4a",original]:
                    storage.upload(job,path)
                snapshot=next(storage.snapshots())
                self.assertEqual(snapshot["output_extension"],expected_ext)
                self.assertTrue(snapshot["audio_only"])
                fields={k:v for k,v in snapshot.items() if k not in {"version","unit_version","input_name","providers_used"}}
                restored=jobs.Job(dir=root,input_path=original,email=None,
                    providers_used=set(snapshot["providers_used"]),**fields)
                self.assertEqual(output_name(restored),out.name)
                app=FastAPI();app.include_router(jobs.router)
                with patch.dict(jobs.JOBS,{job.id:restored}),patch.object(jobs,"_storage",storage):
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as client:
                        headers={"x-translation-user-id":"fixture"}
                        for kind in ("result","download"):
                            response=await client.get(f"/jobs/{job.id}/{kind}",headers=headers)
                            self.assertEqual(response.status_code,200,response.text[:100])
                            self.assertEqual(response.headers["content-type"],job.output_mime)
                            self.assertIn(expected_ext,response.headers["content-disposition"])
                            self.assertEqual(response.content,out.read_bytes())
                        response=await client.get(f"/jobs/{job.id}/preview",headers=headers)
                        self.assertEqual(response.status_code,200)
                        self.assertEqual(response.headers["content-type"],"audio/mp4")
                        self.assertEqual(response.content,preview.read_bytes())
                storage.delete(restored)
                for key, payload in objects.objects.items():
                    self.assertTrue(key.startswith("avt-object-history/audio-fixture/job/"))
                    self.assertEqual(set(json.loads(payload)), {"id", "kind"})

    def test_actual_video_stays_mp4_and_attached_art_is_not_moving_video(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            video=root/"input.mov"
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=red:s=32x32:d=0.2",
                            "-f","lavfi","-i","sine=duration=0.2","-c:v","libx264","-c:a","aac","-shortest",str(video)],check=True)
            job=jobs.Job("f"*32,root,video,"en","en",None,.2,5,filename="sample.mov")
            configure(job)
            self.assertFalse(job.audio_only);self.assertEqual(job.output_extension,"mp4")
            # Realistic ffprobe output for an MP3 embedded cover: never synthesize a video box.
            with patch("audio_output.subprocess.run") as run:
                run.return_value.stdout=json.dumps({"streams":[{"codec_type":"audio"},
                    {"codec_type":"video","disposition":{"attached_pic":1}}]})
                job.filename="cover.mp3";configure(job)
            self.assertTrue(job.audio_only);self.assertEqual(job.output_extension,"mp3")
