"""No provider calls: normal-first policy, overflow selection and grouped review."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pipeline as p
import video_jobs as j
from translation_v2_fitting import fit_line
from translation_v2_overflow import plan_shortening, repair_overflow, placed_end
import translation_v2_shortening_review as review


class MeaningFirstTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        d = Path(self.directory.name)
        self.job = j.Job("b" * 32, d, d / "input.mp4", "en", "en", None, 10, 0)
        self.sources = [p.Utterance(0, 1, "I just keep 10 bags.", "0", "male"),
                        p.Utterance(1, 2, "I must not drop the box.", "1", "female")]
        for i, source in enumerate(self.sources):
            path = d / f"tts_{i:04d}.mp3"
            path.touch()
            self.job.transcript.append({
                "line_id": str(i), "text": source.text, "original": source.text,
                "timing": {"start": i * 6.15, "end": i * 6.15 + 6, "tempo": 1.4},
                "steps": {"translation": {"version": "v2", "status": "translated",
                                         "normal_translation": source.text,
                                         "short_translation": "Drop the box."},
                          "speech": {"length_checks": [{"accepted_path": path.name,
                                                       "attempts": [{"seconds": 8.4}]}]}}})
        self.job.dub_cursor_samples = round(12.15 * j.SR)

    def check(self):
        pass

    def test_local_overflow_does_not_consume_backup_or_call_mini_or_tts(self):
        row = self.job.transcript[0]
        path = self.job.dir / "tts_0000.mp3"
        with patch("translation_v2_voice.checked_voice") as voice, patch("translation_v2_voice.shorter_line") as mini:
            result = fit_line(self.job, 0, self.sources[0], self.sources, row["text"],
                              path, "", self.check, allow_rewrites=False)
        self.assertEqual(result, (path, self.sources[0].text))
        self.assertTrue(row["steps"]["translation"]["independent_fitting_complete"])
        voice.assert_not_called()
        mini.assert_not_called()

    def test_global_allowance_prevents_all_shortening_calls(self):
        with patch("translation_v2_shortening.shorter_lines") as shrink:
            repair_overflow(self.job, self.sources, np.zeros(j.SR * 13), self.check)
        shrink.assert_not_called()  # 12.15 <= source 10 + allowance 3

    def test_later_silence_absorbs_drift(self):
        self.sources[1].start = 9
        self.job.transcript[0]["timing"] = {"start": 0, "end": 6}
        self.job.transcript[1]["timing"] = {"start": 9, "end": 11}
        self.assertEqual(plan_shortening(self.job, self.sources), [])
        self.assertEqual(placed_end(self.sources, [6, 2]), 11)

    def test_only_overflow_contributing_lines_are_planned(self):
        self.sources[1].start = 9
        self.job.transcript[0]["timing"] = {"start": 0, "end": 6}
        self.job.transcript[1]["timing"] = {"start": 9, "end": 18}
        specs = plan_shortening(self.job, self.sources)
        self.assertEqual([s[0] for s in specs], [1])

    def test_no_filler_keeps_normal_even_when_over_allowance(self):
        self.sources[0].text = "Keep 10 bags."
        self.sources[1].text = "Never drop the box."
        self.job.dub_cursor_samples = j.SR * 20
        self.job.transcript[1]["timing"]["end"] = 20
        with patch("translation_v2_shortening.shorter_lines") as shrink:
            repair_overflow(self.job, self.sources, np.zeros(j.SR * 20), self.check)
        shrink.assert_not_called()
        self.assertEqual(self.job.transcript[1]["text"], "I must not drop the box.")

    def response(self, model, payload, check, system, schema, schema_name):
        self.assertEqual(model, "gpt-6-luna")
        self.assertEqual(schema_name, "timing_shortening_meaning_review")
        return {"reviews": [{"line_id": e["line_id"], "loses_meaning": "no",
                             "reason": "Only unambiguous subject/filler removed."}
                            for e in payload["entries"]]}

    def test_all_deletions_reviewed_in_one_request(self):
        with patch.object(review, "_request", side_effect=self.response) as request:
            safe = review.review_shortened(self.job, self.sources,
                                           {0: "keep 10 bags.", 1: "must not drop the box."}, self.check)
        self.assertEqual(set(safe), {0, 1})
        self.assertEqual(request.call_count, 1)
        self.assertEqual(len(request.call_args.args[1]["entries"]), 2)

    def test_yes_verdict_discards_candidate(self):
        with patch.object(review, "_request", return_value={"reviews": [{
                "line_id": "0", "loses_meaning": "yes", "reason": "Actor would be ambiguous."}]}) as request:
            safe = review.review_shortened(self.job, self.sources, {0: "keep 10 bags."}, self.check)
        self.assertEqual(safe, {})
        self.assertEqual(request.call_count, 1)
        self.assertEqual(self.job.transcript[1]["text"], "I must not drop the box.")

    def test_must_not_to_cannot_rejected_without_spending_on_review(self):
        with patch.object(review, "_request") as request:
            self.assertEqual(review.review_shortened(
                self.job, self.sources, {1: "I cannot drop the box."}, self.check), {})
        request.assert_not_called()

    def test_action_fact_number_name_negation_loss_requires_yes_verdict(self):
        for normal, short, reason in [
            ("I just got stomped.", "I just got.", "Action lost"),
            ("I have 10 bags.", "I have bags.", "Number lost"),
            ("I told Maya.", "I told.", "Name lost"),
            ("I must not drop it.", "I must drop it.", "Negation lost"),
            ("Legos hurt really bad.", "Legos hurt.", "Intensity lost"),
        ]:
            self.job.transcript[0]["steps"]["translation"]["normal_translation"] = normal
            with patch.object(review, "_request", return_value={"reviews": [{
                    "line_id": "0", "loses_meaning": "yes", "reason": reason}]}):
                self.assertEqual(review.review_shortened(
                    self.job, self.sources, {0: short}, self.check), {})

    def test_missing_duplicate_unknown_or_uncertain_reviews_fail_closed(self):
        for response in [{"reviews": []}, {"reviews": [
                {"line_id": "x", "loses_meaning": "no", "reason": "Fine."}]},
                {"reviews": [{"line_id": "0", "loses_meaning": "no", "reason": ""}]},
                {"reviews": [{"line_id": "0", "loses_meaning": "maybe", "reason": "Unsure."}]}]:
            with patch.object(review, "_request", return_value=response) as request:
                self.assertEqual(review.review_shortened(
                    self.job, self.sources, {0: "keep 10 bags."}, self.check), {})
            self.assertEqual(request.call_count, 1)

    def test_provider_failure_keeps_normal_without_review_retry(self):
        with patch.object(review, "_request", side_effect=RuntimeError("unavailable")) as request:
            self.assertEqual(review.review_shortened(
                self.job, self.sources, {0: "keep 10 bags."}, self.check), {})
        self.assertEqual(request.call_count, 1)

    def test_fewer_cutting_seconds_selected_first(self):
        self.job.duration = 2
        self.job.transcript[0]["timing"] = {"start": 0, "end": 2, "tempo": 1.4}
        self.job.transcript[1]["timing"] = {"start": 2.15, "end": 9.15, "tempo": 1.4}
        self.assertEqual([s[0] for s in plan_shortening(self.job, self.sources)], [0, 1])

    def test_number_or_negation_loss_locally_rejected_even_if_reviewer_would_say_no(self):
        for short in ["I just keep bags.", "I must drop the box."]:
            i = int("box" in short)
            with patch.object(review, "_request") as request:
                self.assertEqual(review.review_shortened(self.job, self.sources, {i: short}, self.check), {})
            request.assert_not_called()

    def test_malayalam_grammar_time_or_quality_words_are_not_filler(self):
        self.job.target_lang = "ml"
        for normal, short in [
            ("നീ 10 വർഷം കഴിഞ്ഞ് എവിടെയിരിക്കും എന്ന് ഞാൻ പറയാം.",
             "നീ 10 വർഷം കഴിഞ്ഞ് എവിടെയിരിക്കും ഞാൻ പറയാം."),
            ("ഞാൻ അപ്പോൾ വിചാരിച്ചു.", "ഞാൻ വിചാരിച്ചു."),
            ("നിന്റെ 24 മണിക്കൂർ നന്നായി നിയന്ത്രിക്കണം.", "നിന്റെ 24 മണിക്കൂർ നിയന്ത്രിക്കണം."),
        ]:
            self.job.transcript[0]["steps"]["translation"]["normal_translation"] = normal
            with patch.object(review, "_request") as request:
                self.assertEqual(review.review_shortened(
                    self.job, self.sources, {0: short}, self.check), {})
            request.assert_not_called()

    def test_adjacent_repetition_still_needs_meaning_review(self):
        self.job.transcript[0]["steps"]["translation"]["normal_translation"] = "I I keep 10 bags."
        with patch.object(review, "_request", side_effect=self.response) as request:
            safe = review.review_shortened(self.job, self.sources, {0: "I keep 10 bags."}, self.check)
        self.assertEqual(safe, {0: "I keep 10 bags."})
        self.assertEqual(request.call_count, 1)

    def test_unknown_language_words_are_not_assumed_filler(self):
        self.assertFalse(review.filler_only("alpha beta gamma", "beta gamma", "unknown"))

    def test_unchanged_normal_needs_no_review(self):
        with patch.object(review, "_request") as request:
            self.assertEqual(review.review_shortened(self.job, self.sources,
                              {0: self.sources[0].text}, self.check), {})
        request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
