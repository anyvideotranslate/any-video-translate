import math
import unicodedata
import unittest
from unittest.mock import AsyncMock, MagicMock, patch
from types import SimpleNamespace

import httpx
import translation_v2 as v
from translation_v2_grouped import translate_groups
from translation_v2_numbers import ascii_digits, numbers_match
from processing_deadlines import CURRENT, ProcessingBudget, ProcessingTimeout, http_timeout


def line(identifier="a", text="Pay 24 dollars."):
    return v.SourceLine(identifier, 0, 2, text, "0", "male", "fixture", "sentence")


def reply(source, text="भुगतान 25 डॉलर है।"):
    return {"line_id": source.id, "source_first_words": v.first_words(source.text),
            "translation": text, "delivery_note": ""}


class SystemFailureBillingTests(unittest.IsolatedAsyncioTestCase):
    async def test_actual_failure_requests_full_refund_but_user_stop_does_not(self):
        import video_jobs as jobs
        for stopped in (False, True):
            with self.subTest(user_stop=stopped):
                job = SimpleNamespace(owner_id="fixture-owner", id="fixture-job",
                    stage="queued", stop_requested=stopped, dir=MagicMock(), input_path=None)
                job.dir.glob.return_value = []
                with patch.object(jobs, "_persist_job"):
                    jobs._fail(job, "Speech service failed.")
                self.assertEqual(job.stage, "failed")
                request = AsyncMock(return_value={"state": "cancelled"})
                with patch.object(jobs, "_billing_request", request):
                    self.assertEqual(await jobs._release_credit_hold(job), "cancelled")
                expected = {"systemFailure": True} if not stopped else {}
                request.assert_awaited_once_with("release", job.owner_id, job.id, **expected)


class BoundedTranslationTests(unittest.TestCase):
    def test_every_unicode_decimal_digit_normalizes(self):
        checked = 0
        for point in range(0x110000):
            c = chr(point)
            if c.isdecimal():
                self.assertEqual(ascii_digits(c), str(unicodedata.decimal(c)))
                checked += 1
        self.assertGreater(checked, 600)
        self.assertTrue(numbers_match("Pay 1234.50 dollars.", "ادفع ١٬٢٣٤٫٥٠ دولار"))
        for text in ("۱۲۳", "१२३", "১২৩", "௧௨௩", "๑๒๓", "１２３", "𝟙𝟚𝟛"):
            self.assertTrue(numbers_match("123", text))
        self.assertFalse(numbers_match("24 24", "٢٤"))
        self.assertFalse(numbers_match("24", "٢٦"))

    def test_saved_arabic_written_numbers_are_equivalent(self):
        self.assertTrue(numbers_match("You have one flop movie.", "لديكِ فيلم فاشل واحد."))
        self.assertTrue(numbers_match("Two years back, you charged 1 lakh.", "منذ سنتين كنت تتقاضى 1 لك."))
        self.assertFalse(numbers_match("You have one movie.", "لديك فيلمان 3"))
        self.assertFalse(numbers_match("24 hours", "واحد ساعة"))

    def test_single_path_has_only_initial_and_one_idless_recovery(self):
        calls = []
        source = line()
        def request(model, payload, check):
            calls.append(payload)
            return reply(source)
        result = v.translate_lines([source], "Hindi", "gpt-6.1-terra", request)["a"]
        self.assertEqual(len(calls), 2)
        self.assertFalse(calls[0].get("_idless_fallback"))
        self.assertTrue(calls[1]["_idless_fallback"])
        self.assertTrue(result.reason.startswith("validation_review_required:"))
        self.assertEqual(result.text, "भुगतान 25 डॉलर है।")

    def test_grouped_path_shares_two_attempt_cap_and_does_not_retry_good_lines(self):
        sources = [line(str(i)) for i in range(4)]
        calls = []
        def request(model, payload, check):
            calls.append(payload)
            if payload.get("_idless_fallback"):
                return {"translation": "भुगतान 25 डॉलर है।", "delivery_note": ""}
            return {"translations": [reply(s, "भुगतान 25 डॉलर है।" if s.id == "0"
                                           else "भुगतान 24 डॉलर है।") for s in sources]}
        results = translate_groups(sources, "Hindi", "gpt-6.1-terra", request)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(results["0"].attempts), 2)
        self.assertTrue(all(len(results[str(i)].attempts) == 1 for i in range(1, 4)))

    def test_many_suspect_lines_fail_instead_of_silently_dubbing_garbage(self):
        sources = [line(str(i)) for i in range(4)]
        def request(model, payload, check):
            return reply(next(s for s in sources if s.id == payload["target_line"]["id"]))
        with self.assertRaisesRegex(ValueError, "Too many"):
            v.translate_lines(sources, "Hindi", "gpt-6.1-terra", request)

    def test_empty_output_always_fails_after_two_attempts(self):
        calls = []
        def request(model, payload, check):
            calls.append(payload)
            return {"translation": "", "delivery_note": ""}
        with self.assertRaisesRegex(ValueError, "empty or unusable"):
            v.translate_lines([line()], "Hindi", "gpt-6.1-terra", request)
        self.assertEqual(len(calls), 2)

    def test_openai_429_has_no_internal_retry_loop(self):
        import translation_v2_client as client
        import pipeline as p
        from provider_admission import OPENAI_BUDGET
        response = httpx.Response(429, json={"error": "rate limited"},
                                  request=httpx.Request("POST", "https://api.openai.com"))
        with patch.object(p.HTTP, "request", return_value=response) as request, \
             patch.object(client, "_pace_openai"), patch.object(client, "_cooldown_openai"), \
             patch.object(OPENAI_BUDGET, "admit", return_value="fixture"):
            result = client._request_impl("gpt-6.1-terra", {}, lambda: None, "system", {}, "test")
        self.assertEqual(request.call_count, 1)
        self.assertEqual(result["_error"], "provider_rate_limit")

    def test_inactivity_is_120_plus_one_60_second_recovery(self):
        now = [0.]
        budget = ProcessingBudget(100, clock=lambda: now[0])
        budget.stage("dubbing")
        now[0] = 119.9
        budget.check()
        self.assertFalse(budget.recovery_used)
        now[0] = 120
        budget.check()
        self.assertTrue(budget.recovering)
        now[0] = 179.9
        budget.check()
        now[0] = 180
        with self.assertRaises(ProcessingTimeout):
            budget.check()

    def test_progress_recovery_cannot_grant_a_second_window(self):
        now = [0.]
        budget = ProcessingBudget(100, clock=lambda: now[0])
        budget.stage("dubbing")
        now[0] = 120
        budget.check()
        now[0] = 130
        budget.advance("translations", 1)
        now[0] = 249.9
        budget.check()
        now[0] = 250
        with self.assertRaises(ProcessingTimeout):
            budget.check()

    def test_heartbeats_do_not_count_as_progress_and_long_files_scale(self):
        now = [0.]
        budget = ProcessingBudget(3600, clock=lambda: now[0])
        self.assertGreater(budget.step_limit(), ProcessingBudget(50).step_limit())
        budget.advance("translations", 1)
        now[0] = 119
        budget.advance("translations", 1)
        self.assertEqual(budget.last_progress, 0)
        token = CURRENT.set(budget)
        try:
            bounded = http_timeout(httpx.Timeout(None))
            self.assertLessEqual(bounded.read, 61)
            self.assertTrue(math.isfinite(bounded.connect))
        finally:
            CURRENT.reset(token)


if __name__ == "__main__":
    unittest.main()
