"""No-network tests for grouped mini selection, safeguards and fallback."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import pipeline as p
import video_jobs as j
import translation_v2_shortening as s
from translation_v2_fitting import fit_line, fit_group


class GroupedShorteningTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        path = Path(self.temp.name)
        self.job = j.Job("7" * 32, path, path / "input.mp4", "ta", "en", None, 100, 1)
        self.sources = [p.Utterance(i * 2, i * 2 + 1.5, f"Keep {i+10} bags.", "0", "male")
                        for i in range(40)]
        self.specifications = []
        for i, source in enumerate(self.sources):
            text = f"{i+10} பைகளை இங்கே வையுங்கள்."
            self.job.transcript.append({"line_id": str(i), "text": text,
                "steps": {"translation": {"version": "v2", "status": "translated",
                                          "short_translation": ""},
                          "speech": {"length_checks": []}}})
            self.specifications.append((i, source, text, 1.8, 3))

    def response(self, model, payload, check, system, schema, operation):
        self.assertEqual(model, "gpt-6-luna")
        self.assertEqual(operation, "timing_shortening_group")
        self.assertIn("already validated", system)
        self.assertIn("never substantive meaning", system)
        self.assertIn("detected_gender", system)
        self.assertLessEqual(len(payload["target_lines"]), 16)
        return {"translations": [
            {"line_id": t["id"], "source_first_words": t["source_first_words"],
             "translation": f"{int(t['id'])+10} பைகளை வை.", "delivery_note": ""}
            for t in reversed(payload["target_lines"])]}

    def test_forty_overflowing_lines_use_three_requests_and_join_by_id(self):
        with patch.object(s, "_request", side_effect=self.response) as request:
            out = s.shorter_lines(self.job, self.specifications, lambda: None)
        self.assertEqual(request.call_count, 3)
        self.assertEqual(len(out), 40)
        self.assertTrue(all(isinstance(value, str) for value in out.values()))
        self.assertEqual(self.job.dub_stats["timing_rewrite_batches"], 3)
        self.assertTrue(all(r["steps"]["translation"]["timing_retry"]["attempts"] == 1
                            for r in self.job.transcript))

    def test_invalid_numbers_reject_only_that_candidate(self):
        def bad(*args):
            response = self.response(*args)
            response["translations"][0]["translation"] = "99 பைகளை வை."
            return response
        with patch.object(s, "_request", side_effect=bad):
            out = s.shorter_lines(self.job, self.specifications[:3], lambda: None)
        self.assertIsInstance(out[2], p.TranslationError)
        self.assertIsInstance(out[0], str)
        self.assertIsInstance(out[1], str)

    def test_duplicate_or_missing_ids_fail_without_individual_fallback(self):
        with patch.object(s, "_request", return_value={"translations": [
                {"line_id": "0"}, {"line_id": "0"}]}) as request:
            out = s.shorter_lines(self.job, self.specifications[:2], lambda: None)
        self.assertEqual(request.call_count, 1)
        self.assertTrue(all(isinstance(value, p.TranslationError) for value in out.values()))

    def test_unvalidated_lines_never_use_mini(self):
        self.job.transcript[0]["steps"]["translation"]["status"] = "needs_review"
        with patch.object(s, "_request") as request:
            out = s.shorter_lines(self.job, self.specifications[:1], lambda: None)
        request.assert_not_called()
        self.assertIsInstance(out[0], p.TranslationError)

    def test_provider_failure_keeps_every_accepted_line_without_paid_fallback(self):
        with patch.object(s, "_request", return_value={"_error": "provider_http_429"}) as request:
            out = s.shorter_lines(self.job, self.specifications[:16], lambda: None)
        self.assertEqual(request.call_count, 1)
        self.assertTrue(all(isinstance(value, p.TranslationError) for value in out.values()))

    def test_missing_acceptance_status_never_defaults_to_validated(self):
        self.job.transcript[0]["steps"]["translation"].pop("status")
        with patch.object(s, "_request") as request:
            out = s.shorter_lines(self.job, self.specifications[:1], lambda: None)
        request.assert_not_called()
        self.assertIsInstance(out[0], p.TranslationError)

    def test_changed_source_prefix_is_rejected(self):
        def bad(*args):
            response = self.response(*args)
            response["translations"][0]["source_first_words"] = ["Other", "words"]
            return response
        with patch.object(s, "_request", side_effect=bad):
            out = s.shorter_lines(self.job, self.specifications[:1], lambda: None)
        self.assertIsInstance(out[0], p.TranslationError)

    def test_cancel_is_not_converted_to_optional_failure(self):
        def check():
            raise j.JobCancelled()
        with patch.object(s, "_request") as request, self.assertRaises(j.JobCancelled):
            s.shorter_lines(self.job, self.specifications, check)
        request.assert_not_called()

    def test_invalid_line_id_type_never_crashes_optional_group(self):
        with patch.object(s, "_request", return_value={"translations": [{"line_id": ["0"]}]}):
            out = s.shorter_lines(self.job, self.specifications[:1], lambda: None)
        self.assertIsInstance(out[0], p.TranslationError)

    def test_grouped_fitting_keeps_candidate_cap_and_does_not_touch_fitting_lines(self):
        choices = {}
        for i in range(4):
            path = self.job.dir / f"voice_{i}.mp3"
            row = self.job.transcript[i]
            row["steps"]["speech"]["length_checks"].append({
                "accepted_path": path.name, "attempts": [{"seconds": 1 if i == 0 else 5}]})
            choices[i] = fit_line(self.job, i, self.sources[i], self.sources,
                                  row["text"], path, "", lambda: None, allow_rewrites=False)
        with (patch.object(s, "_request", return_value={"_error": "invalid"}) as request,
              patch("translation_v2_voice.checked_voice") as voice,
              ThreadPoolExecutor(max_workers=3) as pool):
            fit_group(self.job, self.sources, choices, [""] * 40, lambda: None, pool)
        self.assertEqual(request.call_count, 0)
        voice.assert_not_called()
        self.assertNotIn("timing_retry", self.job.transcript[0]["steps"]["translation"])
        for row in self.job.transcript[1:4]:
            self.assertEqual(row["steps"]["translation"]["independent_fitting"]["candidate_attempts"], 0)
            self.assertTrue(row["steps"]["translation"]["independent_fitting_complete"])
