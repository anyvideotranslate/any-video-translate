"""Real container matrix; no external providers, customer charges or persistent storage."""
import asyncio
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
import httpx

from audio_output import media_tracks
import translation_previews as previews
import video_jobs as jobs


class AudioOnlyOptionsTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.media = {}
        for name, opts in {
            "voice.m4a": ["-c:a", "aac"],
            "voice.mp3": ["-c:a", "libmp3lame"],
            "whatsapp.opus": ["-c:a", "libopus"],
            "audio-only.mp4": ["-c:a", "aac"],
            "video.mp4": ["-c:v", "libx264", "-c:a", "aac", "-shortest"],
            "silent-video.mp4": ["-c:v", "libx264", "-an"],
        }.items():
            output = cls.root / name
            inputs = ["-f", "lavfi", "-i", "sine=duration=0.25"]
            if name in ("video.mp4", "silent-video.mp4"):
                inputs = ["-f", "lavfi", "-i", "color=s=32x32:d=0.25"] + (
                    inputs if name == "video.mp4" else [])
            subprocess.run(["ffmpeg", "-v", "error", *inputs, *opts, str(output)], check=True)
            cls.media[name] = output

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root_patch = patch.object(jobs, "JOBS_DIR", Path(self.directory.name))
        self.root_patch.start()
        self.billing = AsyncMock()
        self.billing_patch = patch.object(jobs, "_billing_request", self.billing)
        self.billing_patch.start()
        self.stt_patch = patch.object(previews, "transcribe_utterances")
        self.stt = self.stt_patch.start()
        self.app = FastAPI()
        self.app.include_router(previews.router)
        self.app.include_router(jobs.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),
            base_url="http://test", headers={"x-translation-user-id": "audio-guard-fixture"})
        self.storage_patch = patch.object(previews, "_storage", None)
        self.storage_patch.start()
        self.persist_patch = patch.object(jobs, "_persist_job")
        self.persist_patch.start()

    async def asyncTearDown(self):
        await self.client.aclose()
        previews.PREVIEWS.clear()
        jobs.ACTIVE_UPLOADS.clear()
        self.persist_patch.stop()
        self.storage_patch.stop()
        self.stt_patch.stop()
        self.billing_patch.stop()
        self.root_patch.stop()
        self.directory.cleanup()

    async def stage(self, name):
        return await self.client.post("/previews", data={"target_lang": "en", "stage_only": "true"},
            files={"file": (name, self.media[name].read_bytes())})

    async def test_real_format_matrix_and_authoritative_flags(self):
        for name, path in self.media.items():
            with self.subTest(name=name):
                expected = {"has_video": name in ("video.mp4", "silent-video.mp4"),
                            "has_audio": name != "silent-video.mp4"}
                self.assertEqual(media_tracks(path), expected)
                response = await self.stage(name)
                if not expected["has_audio"]:
                    self.assertEqual(response.status_code, 400, response.text)
                    self.assertEqual(response.json()["detail"], "This video has no speech to translate")
                else:
                    self.assertEqual(response.status_code, 200, response.text)
                    for key in expected:
                        self.assertEqual(response.json()[key], expected[key])
        self.billing.assert_not_awaited()
        self.stt.assert_not_called()

    async def test_audio_subtitle_preparations_rejected_before_quote_or_providers(self):
        for name in ("voice.m4a", "voice.mp3", "whatsapp.opus", "audio-only.mp4"):
            key = (await self.stage(name)).json()["preview_id"]
            for flag in ("subtitles_only", "add_subtitles"):
                for endpoint in ("prepare", "quote"):
                    with self.subTest(name=name, flag=flag, endpoint=endpoint):
                        r = await self.client.post(f"/previews/{key}/{endpoint}",
                            json={"target_lang": "en", flag: True})
                        self.assertEqual(r.status_code, 400, r.text)
                        self.assertIn("subtitles aren", r.json()["detail"])
        self.billing.assert_not_awaited()
        self.stt.assert_not_called()

    async def test_direct_audio_subtitle_jobs_rejected_before_reservation(self):
        for name in ("voice.m4a", "voice.mp3", "whatsapp.opus", "audio-only.mp4", "silent-video.mp4"):
            for flag in ("subtitles_only", "add_subtitles"):
                with self.subTest(name=name, flag=flag):
                    r = await self.client.post("/jobs",
                        data={"target_lang": "en", flag: "true",
                              "confirmed_minutes": "5", "confirmed_multiplier": "1"},
                        files={"file": (name, self.media[name].read_bytes())})
                    self.assertEqual(r.status_code, 400, r.text)
        self.billing.assert_not_awaited()

    async def test_restored_legacy_preview_is_probed_before_subtitle_quote(self):
        key = (await self.stage("audio-only.mp4")).json()["preview_id"]
        value = previews.PREVIEWS[key]
        value.has_video = value.has_audio = None
        r = await self.client.post(f"/previews/{key}/quote",
            json={"target_lang": "en", "add_subtitles": True})
        self.assertEqual(r.status_code, 400, r.text)
        self.assertFalse(value.has_video)
        self.billing.assert_not_awaited()
