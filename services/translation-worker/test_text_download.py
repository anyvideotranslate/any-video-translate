"""Owned UTF-8 downloads; no provider calls, billing or production state."""
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import httpx
from fastapi import FastAPI
import video_jobs as jobs


class TextDownloadTests(unittest.IsolatedAsyncioTestCase):
    async def test_owned_text_download_works_without_subtitles_and_blocks_other_users(self):
        with tempfile.TemporaryDirectory() as d:
            job = SimpleNamespace(id="text-fixture", owner_id="fixture", finished=time.time(),
                                  stage="done", dir=Path(d), add_subtitles=False, audio_only=False,
                                  transcript=[{"text":"आम्। தமிழ்!", "speaker":"a"}])
            app = FastAPI()
            app.include_router(jobs.router)
            with patch.dict(jobs.JOBS, {job.id: job}), patch.object(jobs, "_sweep"), patch.object(jobs, "_storage", None):
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture") as client:
                    response = await client.get(f"/jobs/{job.id}/text", headers={"x-translation-user-id":"fixture"})
                    self.assertEqual(response.status_code, 200)
                    self.assertIn("text/plain", response.headers["content-type"])
                    self.assertIn("utf-8", response.headers["content-type"])
                    self.assertEqual(response.content.decode("utf-8"), "आम्।\nதமிழ்!\n")
                    self.assertIn(".txt", response.headers["content-disposition"])
                    denied = await client.get(f"/jobs/{job.id}/text", headers={"x-translation-user-id":"other"})
                    self.assertEqual(denied.status_code, 404)
                    job.finished = time.time() - jobs.RESULT_TTL_SEC - 1
                    expired = await client.get(f"/jobs/{job.id}/text", headers={"x-translation-user-id":"fixture"})
                    self.assertEqual(expired.status_code, 410)


if __name__ == "__main__":
    unittest.main()
