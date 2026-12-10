import asyncio
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
import video_jobs as jobs
import subtitle_renders as exports
from subtitles import style_geometry, write_captions, width, wrap


class GeometryTests(unittest.TestCase):
    def test_duration_limits_grow_without_a_short_fixed_cap(self):
        self.assertEqual(exports.render_timeout(1), 300)
        self.assertEqual(exports.render_timeout(115), 810)
        self.assertGreater(exports.render_timeout(3600), exports.render_timeout(115))

    def test_output_pixel_floor_and_all_three_sizes_are_distinct(self):
        for frame in [(640, 360), (360, 640), (1920, 1080), (1080, 1920)]:
            fonts = [style_geometry(frame, size=size, language="hi")[1] for size in ("small", "medium", "large")]
            self.assertLess(fonts[0], fonts[1])
            self.assertLess(fonts[1], fonts[2])

    def test_portrait_hindi_sample_preserves_words_and_complete_phrase(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            write_captions(directory, [{"start": 0, "end": 2, "text": "अनुवाद का नमूना"}],
                           "hi", True, (360, 640), 2, "bottom", "large")
            blocks = [block for block in (directory/"subtitles.srt").read_text().split("\n\n") if block.strip()]
            self.assertEqual(len(blocks), 1, "A sample phrase should not be fragmented across pages")
            lines = blocks[0].splitlines()[2:]
            self.assertLessEqual(len(lines), 2)
            self.assertEqual(" ".join(lines), "अनुवाद का नमूना")

    def test_font_tracks_height_and_position_is_middle_or_bottom(self):
        for frame in [(1920, 1080), (1080, 1920), (1080, 1080)]:
            for size, ratio in [("small", .035), ("medium", .045), ("large", .060)]:
                height, font, limit = style_geometry(frame, "middle", size)
                self.assertAlmostEqual(font / height, ratio * 2.1, delta=.001)
                self.assertLessEqual(limit * font * .5, 1740)
                with tempfile.TemporaryDirectory() as d:
                    write_captions(Path(d), [{"start": 0, "end": 4, "text": "यह एक नमूना अनुवाद है और यह पूरा पढ़ा जा सकता है।"}],
                                   "hi", True, frame, 4, "middle", size)
                    ass = (Path(d) / "captions.ass").read_text()
                    self.assertIn(f",{font},&H00FFFFFF", ass)
                    self.assertIn(",0,5,90,90,", ass)
                    for cue in (Path(d) / "subtitles.srt").read_text().split("\n\n"):
                        if cue.strip():
                            self.assertLessEqual(len(cue.splitlines()[2:]), 2)

    def test_portrait_indic_arabic_and_long_words_fit_without_losing_characters(self):
        limit = style_geometry((1080, 1920), size="large")[2]
        for text in ["தமிழ்மொழிபெயர்ப்புமிகவும்நீளமானது", "यह असंभव है क्योंकि यह बहुत लंबा वाक्य है",
                     "یہ ایک بہت طویل عبارت ہے جو پوری نظر آنی چاہیے", "LongUnbrokenWordWithNoSpacesAtAll"]:
            lines = wrap(text, limit)
            self.assertTrue(all(width(l) <= limit for l in lines))
            self.assertEqual("".join(text.split()), "".join("".join(lines).split()))


class ExportRoutesTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.directory = Path(self.temp.name)
        self.job = jobs.Job("a" * 32, self.directory, self.directory / "input.mp4",
                            "hi", "kn", None, 2, 1, stage="done", finished=time.time(),
                            owner_id="fixture-owner", filename="test.mp4",
                            transcript=[{"start": 0, "end": 2, "text": "यह परीक्षण है।"}])
        self.patches = [
            patch.object(jobs, "JOBS", {self.job.id: self.job}),
            patch.object(jobs, "_storage", None),
            patch.object(jobs, "_billing_request", side_effect=AssertionError("Restyling must not bill")),
        ]
        for p in self.patches:
            p.start()
        app = FastAPI()
        app.include_router(exports.router)
        app.include_router(jobs.router)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture",
                                       headers={"x-translation-user-id": "fixture-owner"})
        self.path = f"/jobs/{self.job.id}/subtitle-renders"

    async def asyncTearDown(self):
        await self.client.aclose()
        for p in reversed(self.patches):
            p.stop()
        exports._running.clear()
        self.temp.cleanup()

    async def test_owner_terminal_audio_and_style_guards(self):
        self.assertEqual((await self.client.post(self.path, json={"size": "huge"})).status_code, 422)
        self.assertEqual((await self.client.post(self.path, json={}, headers={"x-translation-user-id": "other"})).status_code, 404)
        self.job.stage = "dubbing"
        self.assertEqual((await self.client.post(self.path, json={})).status_code, 409)
        self.job.stage, self.job.audio_only = "done", True
        self.assertEqual((await self.client.post(self.path, json={})).status_code, 400)

    async def test_desktop_srt_for_dub_without_original_subtitles_uses_saved_text(self):
        self.assertFalse(self.job.add_subtitles)
        response = await self.client.get(f"/jobs/{self.job.id}/subtitles")
        self.assertEqual(response.status_code, 200)
        self.assertIn("यह परीक्षण है।", response.text)
        self.assertIn("-->", response.text)

    async def test_frame_styles_are_owned_validated_and_use_saved_target_text(self):
        self.assertEqual((await self.client.get(f"/jobs/{self.job.id}/frame?size=giant")).status_code, 422)
        self.assertEqual((await self.client.get(f"/jobs/{self.job.id}/frame?position=middle",
                         headers={"x-translation-user-id": "other"})).status_code, 404)
        (self.directory / "output.mp4").write_bytes(b"fixture")
        def preview(source, output, language, text, style):
            self.assertEqual(language, "hi")
            self.assertEqual(text, "यह परीक्षण है।")
            self.assertEqual((style.position, style.size), ("middle", "large"))
            output.write_bytes(b"png-fixture")
        with patch.object(exports, "make_styled_frame", side_effect=preview) as renderer:
            r = await self.client.get(f"/jobs/{self.job.id}/frame?position=middle&size=large")
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.content, b"png-fixture")
            self.assertEqual(r.headers["content-type"], "image/png")
            self.assertEqual(renderer.call_count, 1)

    async def test_rerender_and_download_reuses_media_without_charge_or_new_job(self):
        def fake_render(job, style, render_id):
            d, out = exports.paths(job, render_id)
            d.mkdir(parents=True)
            out.write_bytes(b"fixture-mp4")
        with patch.object(exports, "render", side_effect=fake_render) as render:
            started = await self.client.post(self.path, json={"position": "middle", "size": "large"})
            self.assertEqual(started.status_code, 200)
            for _ in range(30):
                ready = await self.client.get(f"{self.path}/middle-large")
                if ready.json()["status"] == "ready":
                    break
                await asyncio.sleep(.01)
            self.assertEqual(ready.json()["status"], "ready")
            result = await self.client.get(f"{self.path}/middle-large/download")
            self.assertEqual(result.content, b"fixture-mp4")
            self.assertEqual((await self.client.post(self.path, json={"position": "middle", "size": "large"})).json()["status"], "ready")
            self.assertEqual(render.call_count, 1)
        self.assertEqual(self.job.stage, "done")
        self.assertEqual(len(jobs.JOBS), 1)

    async def test_errors_are_private_retryable_and_expiry_applies_to_cached_export(self):
        with patch.object(exports, "render", side_effect=RuntimeError("PRIVATE source transcript")):
            await self.client.post(self.path, json={})
            await asyncio.sleep(.03)
            state = await self.client.get(f"{self.path}/bottom-medium")
            self.assertEqual(state.json()["status"], "failed")
            self.assertNotIn("PRIVATE", state.text)
        self.job.finished = time.time() - jobs.RESULT_TTL_SEC - 1
        self.assertIn((await self.client.get(f"{self.path}/bottom-medium")).status_code, [404, 410])

    async def test_translation_time_render_is_reused_without_encoding(self):
        self.job.add_subtitles = True
        self.job.subtitle_render_version = exports.RENDER_VERSION
        (self.directory / "download.mp4").write_bytes(b"already-rendered")
        with patch.object(exports, "render", side_effect=AssertionError("Must reuse job output")):
            response = await self.client.post(self.path, json={})
            self.assertEqual(response.json()["status"], "ready")
            self.assertEqual(response.json()["progress"], 100)
            result = await self.client.get(f"{self.path}/bottom-medium/download")
            self.assertEqual(result.content, b"already-rendered")

    async def test_custom_sample_is_owned_and_never_reads_customer_media(self):
        path = f"/jobs/{self.job.id}/subtitle-sample?width=360&height=780"
        with patch.object(exports, "sample_atlas", return_value="data:image/png;base64,c2FtcGxl") as sample:
            response = await self.client.get(path)
            self.assertEqual(response.status_code, 200)
            sample.assert_called_once_with(360, 780, "hi")
            self.assertEqual((await self.client.get(path, headers={"x-translation-user-id": "other"})).status_code, 404)
            self.assertEqual((await self.client.get(f"/jobs/{self.job.id}/subtitle-sample?width=8192&height=8192")).status_code, 422)

    async def test_completion_prepares_without_download_and_reports_encoder_progress(self):
        import threading
        started, release = threading.Event(), threading.Event()
        def fake_render(job, style, render_id):
            exports._states[(job.id, render_id)] = {"progress": 40, "attempt": 1}
            started.set()
            release.wait(2)
        try:
            with patch.object(exports, "render", side_effect=fake_render):
                exports.prepare(self.job)
                self.assertTrue(await asyncio.to_thread(started.wait, 1))
                state = await self.client.get(f"{self.path}/bottom-medium")
                self.assertEqual(state.json()["progress"], 40)
                self.assertEqual(state.json()["status"], "rendering")
        finally:
            release.set()
            await asyncio.to_thread(exports._running[(self.job.id, "bottom-medium")].result)


class EncoderRetryTests(unittest.TestCase):
    def test_retry_once_copies_audio_and_uses_scaled_deadline(self):
        import subprocess
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            job = jobs.Job("b"*32, directory, directory/"input.mp4", "hi", "en", None, 115, 2)
            output = directory / "finished.mp4"
            calls = []
            def fake_run(command, **kw):
                calls.append((command, kw))
                if len(calls) == 1:
                    raise subprocess.TimeoutExpired(command, 810)
                (directory / "pending.mp4").write_bytes(b"encoded")
            with patch.object(exports, "run", side_effect=fake_run):
                exports.encode(job, job.input_path, directory, output, 115)
            self.assertEqual(len(calls), 2)
            self.assertEqual(output.read_bytes(), b"encoded")
            command, options = calls[1]
            self.assertEqual(command[command.index("-c:a")+1], "copy")
            self.assertEqual(command[command.index("-preset")+1], "ultrafast")
            self.assertEqual(options["timeout"], 810)

    def test_second_failure_is_terminal_and_removes_pending(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            job = jobs.Job("b"*32, directory, directory/"input.mp4", "hi", "en", None, 115, 2)
            with patch.object(exports, "run", side_effect=RuntimeError("encoder unavailable")) as run:
                with self.assertRaises(RuntimeError):
                    exports.encode(job, job.input_path, directory, directory/"finished.mp4", 115)
                self.assertEqual(run.call_count, 2)
                self.assertFalse((directory/"pending.mp4").exists())


if __name__ == "__main__":
    unittest.main()
