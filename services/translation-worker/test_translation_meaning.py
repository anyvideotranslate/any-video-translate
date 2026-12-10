"""Provider fixtures: wrong-line content must never reach speech unchecked."""
import json
import unittest
from unittest.mock import patch
import httpx
import pipeline as p


def reply(value):
    if isinstance(value.get("checks"), dict):
        value = {**value, "checks": {k: {"verdict": v, "reason": "", "corrected_text": ""}
                                   if isinstance(v, str) else v for k, v in value["checks"].items()}}
    return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(value)}}]},
                          request=httpx.Request("POST", "https://provider.invalid"))


class MeaningTests(unittest.TestCase):
    def setUp(self):
        interpretations = patch.object(p, "_literal_meanings",
                                       side_effect=lambda lines, *args: ["fixture interpretation"] * len(lines))
        interpretations.start()
        self.addCleanup(interpretations.stop)
        coverage = patch.object(p, "_coverage_failures", return_value=[])
        coverage.start()
        self.addCleanup(coverage.stop)
        def confirmed(batch, lines, failures, *args):
            return {i: {"supported": True, "reason": reason} for i, reason, _ in failures}
        adjudicator = patch.object(p, "_adjudicate_meaning", side_effect=confirmed)
        adjudicator.start()
        self.addCleanup(adjudicator.stop)

    def test_rejected_line_is_repaired_alone_and_good_delivery_is_preserved(self):
        responses = [
            reply({"translations": {"line_0": {"text": "നന്ദി", "delivery_note": "cheerful"},
                                     "line_1": {"text": "മുടിയിൽ എത്തി", "delivery_note": "calm"}}}),
            reply({"checks": {"line_0": "ok", "line_1": "wrong_meaning"}}),
            reply({"translations": {"line_0": {"text": "തലയണയിൽ", "delivery_note": "urgent"}}}),
            reply({"checks": {"line_0": "ok"}}),
        ]
        with patch.object(p, "_request", side_effect=responses) as request:
            lines = p._translate_batch(["Thank you.", "On the pillow."], [], "ml")
        self.assertEqual([l.text for l in lines], ["നന്ദി", "തലയണയിൽ"])
        self.assertEqual(lines[0].delivery_note, "cheerful")
        self.assertEqual(lines[1].delivery_note, "calm")
        isolated = json.loads(request.call_args_list[2].kwargs["json"]["messages"][1]["content"])
        self.assertEqual(isolated["lines"], {"line_0": "On the pillow."})
        self.assertEqual(isolated["meaning_feedback"]["candidate"], "മുടിയിൽ എത്തി")

    def test_repeated_missing_meaning_fails_instead_of_dubbing_it(self):
        responses = []
        for _ in range(2):
            responses.extend([reply({"translations": {"line_0": {"text": "നന്ദി", "delivery_note": ""}}}),
                              reply({"checks": {"line_0": "missing_meaning"}})])
        with patch.object(p, "_request", side_effect=responses):
            with self.assertRaises(p.TranslationError):
                p._translate_batch(["Thank you. Keep the bag on the pillow."], [], "ml")

    def test_malformed_or_missing_review_is_not_a_silent_pass(self):
        for checks in [None, {}, {"line_0": "probably"}, {"line_0": "ok", "line_1": "ok"}]:
            with self.subTest(checks=checks), patch.object(p, "_request", return_value=reply({"checks": checks})):
                with self.assertRaises(p.TranslationError):
                    p._meaning_failures(["Thank you."], [p.TranslatedLine("നന്ദി")], "ml")

    def test_cancelled_review_does_not_return_a_verified_translation(self):
        cancelled = False
        def check():
            if cancelled:
                raise RuntimeError("fixture cancelled")
        def response(*args, **kwargs):
            nonlocal cancelled
            cancelled = True
            return reply({"checks": {"line_0": "ok"}})
        with patch.object(p, "_request", side_effect=response):
            with self.assertRaisesRegex(RuntimeError, "fixture cancelled"):
                p._meaning_failures(["Thank you."], [p.TranslatedLine("നന്ദി")], "ml", check)

    def test_review_feedback_guides_the_second_single_line_attempt(self):
        responses = [
            reply({"translations": {"line_0": {"text": "ഇല്ല", "delivery_note": ""}}}),
            reply({"checks": {"line_0": {"verdict": "wrong_meaning", "reason": "Negation was added",
                                         "corrected_text": "അതെ"}}}),
            reply({"translations": {"line_0": {"text": "അതെ", "delivery_note": ""}}}),
            reply({"checks": {"line_0": "ok"}}),
        ]
        with patch.object(p, "_request", side_effect=responses) as request:
            result = p._translate_batch(["Yes"], [], "ml", available_seconds=[.1],
                                        previous_translations=["ഇല്ല"])
        self.assertEqual(result[0].text, "അതെ")
        second = json.loads(request.call_args_list[2].kwargs["json"]["messages"][1]["content"])
        self.assertEqual(second["meaning_feedback"]["issue"], "Negation was added")
        self.assertNotIn("suggested_translation", second["meaning_feedback"])
        self.assertNotIn("available_seconds", second)
        self.assertNotIn("previous_translations", second)


def judgment(supported, source="", target="", reason=""):
    return reply({"checks": {"line_0": {"has_material_error": supported, "source_evidence": source,
                                        "translation_evidence": target, "reason": reason}}})


class AdjudicationTests(unittest.TestCase):
    def setUp(self):
        self.real_interpretation = p._literal_meanings
        interpretations = patch.object(p, "_literal_meanings",
                                       side_effect=lambda lines, *args: ["fixture interpretation"] * len(lines))
        self.interpretations = interpretations.start()
        self.addCleanup(interpretations.stop)
        coverage = patch.object(p, "_coverage_failures", return_value=[])
        coverage.start()
        self.addCleanup(coverage.stop)

    def test_complex_target_interpretation_never_receives_the_source(self):
        self.interpretations.side_effect = self.real_interpretation
        source = "Keep the pillow on the bed, then clean up the room. " * 3
        responses = [reply({"line_0": "Keep the cloth on the bed."}),
                     reply({"checks": {"line_0": {"verdict": "wrong_meaning",
                           "reason": "Pillow became cloth and cleaning is omitted", "corrected_text": ""}}}),
                     judgment(True, "clean up the room", "not present", "Cleaning is missing.")]
        with patch.object(p, "_request", side_effect=responses) as request:
            failures = p._meaning_failures([source], [p.TranslatedLine("തുണി കിടക്കയിൽ വെക്കൂ.")], "ml")
        self.assertTrue(failures)
        interpretation = json.loads(request.call_args_list[0].kwargs["json"]["messages"][1]["content"])
        self.assertNotIn("original", interpretation)
        self.assertNotIn(source, json.dumps(interpretation))
        review = json.loads(request.call_args_list[1].kwargs["json"]["messages"][1]["content"])
        self.assertEqual(review["lines"]["line_0"]["literal_target_english"], "Keep the cloth on the bed.")
        properties = request.call_args_list[1].kwargs["json"]["response_format"]["json_schema"]["schema"][
            "properties"]["checks"]["properties"]["line_0"]["properties"]
        self.assertEqual(list(properties)[-1], "verdict")

    def test_clause_omission_is_not_overruled_by_a_broad_ok_review(self):
        source = "The shot scattered everywhere. Then I tried to clean things up after she found the mess. " * 2
        self.interpretations.return_value = ["The shot scattered. She found the mess."]
        self.interpretations.side_effect = None
        with patch.object(p, "_request", return_value=reply({"checks": {"line_0": "ok"}})), \
             patch.object(p, "_coverage_failures", return_value=[(0, "Cleanup action missing", "")]):
            self.assertEqual(p._meaning_failures([source], [p.TranslatedLine("സംഭവം.")], "ml"),
                             [(0, "Cleanup action missing", "")])

    def test_ambiguous_fragment_is_not_rejected_just_for_possible_clearer_wording(self):
        responses = [reply({"checks": {"line_0": {"verdict": "wrong_meaning",
                     "reason": "Reasonable translation of an unclear source, but could be clearer", "corrected_text": ""}}}),
                     judgment(False, reason="Ambiguity is in the original; no material difference.")]
        lines = [p.TranslatedLine("इस उपकरण को बारबेट्सुरी भाषा में जाना जाता है", "calm")]
        with patch.object(p, "_request", side_effect=responses) as request:
            self.assertEqual(p._meaning_failures(
                ["known to this instrument in the language, Barbetsuri"], lines, "hi-IN"), [])
        self.assertEqual(lines[0].delivery_note, "calm")
        self.assertEqual(lines[0].adjudication["status"], "no_material_error")
        self.assertEqual(request.call_args.kwargs["json"]["model"], p.ADJUDICATION_MODEL)

    def test_substantive_omission_still_requires_repair(self):
        responses = [reply({"checks": {"line_0": {"verdict": "missing_meaning",
                     "reason": "Color omitted", "corrected_text": "ചുവന്ന തലയണ"}}}),
                     judgment(True, "red", "not present", "The red color is missing.")]
        with patch.object(p, "_request", side_effect=responses):
            result = p._meaning_failures(["My pillow is red."], [p.TranslatedLine("എന്റെ തലയണ.")], "ml")
        self.assertEqual(result, [(0, "The red color is missing.", "ചുവന്ന തലയണ")])

    def test_malformed_judgment_or_invented_evidence_never_bypasses_review(self):
        for decision in [judgment("false"), judgment(True, "a nonexistent claim", "not present")]:
            with self.subTest(decision=decision), patch.object(p, "_request", side_effect=[
                reply({"checks": {"line_0": "missing_meaning"}}), decision, decision, decision]):
                with self.assertRaises(p.TranslationError):
                    p._meaning_failures(["The bag is here."], [p.TranslatedLine("ഇവിടെ.")], "ml")

    def test_cancellation_during_adjudication_is_not_swallowed(self):
        cancelled, calls = False, 0
        def check():
            if cancelled:
                raise RuntimeError("fixture cancelled")
        def response(*args, **kwargs):
            nonlocal cancelled, calls
            calls += 1
            if calls == 1:
                return reply({"checks": {"line_0": "wrong_meaning"}})
            cancelled = True
            return judgment(False)
        with patch.object(p, "_request", side_effect=response):
            with self.assertRaisesRegex(RuntimeError, "fixture cancelled"):
                p._meaning_failures(["Yes"], [p.TranslatedLine("അതെ")], "ml", check)
