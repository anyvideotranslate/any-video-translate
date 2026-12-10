import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from starlette.requests import Request
import video_jobs as jobs

GUEST = "guest_" + "a" * 64

def request(owner, aliases=(), method="GET"):
    return Request({"type": "http", "method": method, "path": "/jobs", "headers": [
        (b"x-translation-user-id", owner.encode()),
        (b"x-translation-previous-owners", json.dumps(list(aliases)).encode()),
    ]})

class GuestLibraryTests(unittest.IsolatedAsyncioTestCase):
    def job(self, **overrides):
        values = dict(id="b" * 32, owner_id=GUEST, finished=time.time()-10,
                      stage="done", created=time.time()-30, filename="clip.mp4",
                      target_lang="hi", source_lang="en", audio_only=False,
                      audio_mode="mute", add_subtitles=False, subtitles_only=False)
        values.update(overrides)
        return SimpleNamespace(**values)

    async def test_transferred_library_is_visible_to_account_not_other_accounts(self):
        job = self.job()
        with patch.object(jobs, "JOBS", {job.id: job}):
            self.assertIs(jobs._get_owned(job.id, request("account", [GUEST])), job)
            self.assertIsNone(jobs._get_owned(job.id, request("other"), required=False))
            result = await jobs.library_jobs(request("account", [GUEST]))
            self.assertEqual([item["job_id"] for item in result["jobs"]], [job.id])

    async def test_original_expiry_is_not_extended_and_post_cannot_use_alias(self):
        expired = self.job(finished=time.time()-jobs.RESULT_TTL_SEC-1)
        with patch.object(jobs, "JOBS", {expired.id: expired}):
            self.assertIsNone(jobs._get_owned(expired.id, request("account", [GUEST]), required=False))
            self.assertEqual((await jobs.library_jobs(request("account", [GUEST])))["jobs"], [])
        job = self.job()
        with patch.object(jobs, "JOBS", {job.id: job}):
            self.assertIsNone(jobs._get_owned(job.id, request("account", [GUEST], "POST"), required=False))

    async def test_invalid_alias_and_removed_media_are_never_returned(self):
        removed = self.job(stage="removed")
        with patch.object(jobs, "JOBS", {removed.id: removed}):
            self.assertEqual((await jobs.library_jobs(request("account", [GUEST])))["jobs"], [])
            self.assertNotIn("unrelated-account", jobs._readable_owners(request("account", ["unrelated-account"])))
