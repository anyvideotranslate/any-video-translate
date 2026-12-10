"""Malformed reviews may recover; wrong dialogue and cancellation may not bypass review."""
import json
import unittest
from unittest.mock import Mock, patch

import httpx
import pipeline as p
from meaning_adjudication import adjudicate, literal_meanings
from meaning_coverage import coverage_failures
from meaning_review_protocol import ATTEMPTS, ReviewUnavailable


def response(value=None, refusal=None):
    message = {"content": json.dumps(value), "refusal": refusal}
    return httpx.Response(200, json={"choices": [{"message": message}]},
                          request=httpx.Request("POST", "https://provider.invalid"))


class ReviewRecoveryTests(unittest.TestCase):
    def test_coverage_cannot_borrow_another_paragraphs_target_and_keeps_global_indices(self):
        source = "Keep the red pillow on the bed and the blue bag on the chair before you go outside and close the door behind you very carefully."
        missing = response({"line_0": {"fact_0": {
            "source_kind": "substantive", "target_evidence": "not present",
            "reason": "The actions are missing.", "has_material_error": False}}})
        request = Mock(side_effect=[missing, missing])
        errors = coverage_failures(
            [source, source], [p.TranslatedLine("Go outside."), p.TranslatedLine("Play later.")],
            "English", request, {},
        )
        self.assertEqual([error[0] for error in errors], [0, 1])
        for i, call in enumerate(request.call_args_list):
            payload = json.loads(call.kwargs["json"]["messages"][1]["content"])
            self.assertEqual(set(payload["lines"]), {"line_0"})
            self.assertEqual(payload["lines"]["line_0"]["literal_target_english"],
                             ["Go outside.", "Play later."][i])

    def test_adjudication_keeps_each_source_and_candidate_in_an_isolated_request(self):
        def decision(key):
            return response({"checks": {key: {"source_evidence": "", "translation_evidence": "",
                            "reason": "No established material error.", "has_material_error": False}}})
        request = Mock(side_effect=[decision("line_0"), decision("line_1")])
        results = adjudicate(["Close the door.", "Keep the bag."],
                             [p.TranslatedLine("Close the door."), p.TranslatedLine("Keep the bag.")],
                             [(0, "alleged error", ""), (1, "alleged error", "")], "English", request, {})
        self.assertEqual(set(results), {0, 1})
        for i, call in enumerate(request.call_args_list):
            payload = json.loads(call.kwargs["json"]["messages"][1]["content"])
            self.assertEqual(set(payload["lines"]), {f"line_{i}"})
            self.assertEqual(payload["lines"][f"line_{i}"]["original"],
                             ["Close the door.", "Keep the bag."][i])

    def test_target_interpretation_recovers_without_receiving_source_or_mutating_payload(self):
        request = Mock(side_effect=[response({}), response({"line_0": "Thank you."})])
        self.assertEqual(literal_meanings([p.TranslatedLine("നന്ദി")], "Malayalam", request, {}),
                         ["Thank you."])
        first, second = [call.kwargs["json"] for call in request.call_args_list]
        self.assertEqual(len(first["messages"]), 2)
        self.assertEqual(len(second["messages"]), 4)
        self.assertEqual(second["messages"][-2], {"role": "assistant", "content": "{}"})
        self.assertNotIn("original", json.dumps(second))
        self.assertNotIn("Thank you.", json.dumps(second))

    def test_invalid_quote_is_reviewed_again_but_confirmed_omission_still_fails(self):
        source = "Keep the red pillow on the bed and the blue bag on the chair before you go outside and close the door behind you very carefully."
        def fact(evidence, verdict):
            return {"line_0": {"fact_0": {"source_kind": "substantive", "target_evidence": evidence,
                                         "reason": "The pillow is missing.", "has_material_error": verdict}}}
        request = Mock(side_effect=[response(fact("An invented quote.", False)),
                                    response(fact("not present", False))])
        failed = coverage_failures([source], [p.TranslatedLine("Go outside.")], "English", request, {})
        self.assertEqual(len(failed), 1)
        self.assertEqual(request.call_count, 2)
        correction = request.call_args_list[1].kwargs["json"]["messages"][-1]["content"]
        self.assertIn("line_0.fact_0.target_evidence", correction)
        self.assertIn("line_0.literal_target_english", correction)

    def test_valid_accepted_coverage_does_not_retry(self):
        source = "Keep the pillow on the bed, clean up the room, then close the door carefully before you go outside to meet the other people."
        request = Mock(return_value=response({"line_0": {"fact_0": {
            "source_kind": "substantive", "target_evidence": source,
            "reason": "All details present.", "has_material_error": False}}}))
        self.assertEqual(coverage_failures([source], [p.TranslatedLine(source)], "English", request, {}), [])
        self.assertEqual(request.call_count, 1)

    def test_permanent_invalid_review_stops_with_safe_stage_reason(self):
        request = Mock(return_value=response({}))
        with self.assertRaises(ReviewUnavailable) as raised:
            literal_meanings([p.TranslatedLine("Yes")], "English", request, {})
        self.assertEqual(request.call_count, ATTEMPTS)
        self.assertEqual(raised.exception.stage, "target interpretation")
        self.assertEqual(raised.exception.reason, "invalid literal meanings")
        self.assertNotIn("Bearer", str(raised.exception))

    def test_refusal_is_not_retried_or_overridden(self):
        request = Mock(return_value=response(refusal="Provider refusal"))
        with self.assertRaises(ReviewUnavailable) as raised:
            literal_meanings([p.TranslatedLine("Yes")], "English", request, {})
        self.assertEqual(request.call_count, 1)
        self.assertEqual(raised.exception.reason, "provider refused review")

    def test_content_filter_is_not_treated_as_repairable_json(self):
        filtered = httpx.Response(200, json={"choices": [{
            "message": {"content": None}, "finish_reason": "content_filter"}]},
            request=httpx.Request("POST", "https://provider.invalid"))
        request = Mock(return_value=filtered)
        with self.assertRaises(ReviewUnavailable):
            literal_meanings([p.TranslatedLine("Yes")], "English", request, {})
        self.assertEqual(request.call_count, 1)

    def test_cancellation_prevents_another_review_call(self):
        request = Mock(return_value=response({}))
        def cancel():
            if request.call_count:
                raise RuntimeError("cancelled")
        with self.assertRaisesRegex(RuntimeError, "cancelled"):
            literal_meanings([p.TranslatedLine("Yes")], "English", request, {}, cancel)
        self.assertEqual(request.call_count, 1)

    def test_failed_comparison_reports_stage_in_public_translation_error(self):
        with patch.object(p, "_literal_meanings", return_value=["Yes"]), \
             patch.object(p, "_request", return_value=response({"checks": {}})):
            with self.assertRaisesRegex(p.TranslationError, "comparison: invalid meaning checks"):
                p._meaning_failures(["Yes"], [p.TranslatedLine("അതെ")], "ml")
