import json
import unittest
from unittest.mock import Mock

import httpx
import pipeline as p
from meaning_coverage import coverage_failures


class CoverageTests(unittest.TestCase):
    def test_missing_substantive_evidence_cannot_receive_a_false_no_error_flag(self):
        source = "I tried to clean things up after she found the mess and saw that it was scattered all over her bag and other belongings."
        request = Mock(return_value=httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
            "line_0": {"fact_0": {"source_kind": "substantive", "target_evidence": "not present",
                                 "reason": "The cleanup action is missing.", "has_material_error": False}}}
        )}}]}))
        failures = coverage_failures([source], [p.TranslatedLine("The mess scattered over her bag.")],
                                    "English", request, {})
        self.assertEqual(len(failures), 1)
        self.assertIn("cleanup", failures[0][1])

    def test_omitted_filler_is_not_a_substantive_error(self):
        source = "Yeah, " * 25
        request = Mock(return_value=httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
            "line_0": {"fact_0": {"source_kind": "filler", "target_evidence": "not present",
                                 "reason": "Repeated conversational filler omitted.", "has_material_error": True}}}
        )}}]}))
        self.assertEqual(coverage_failures([source], [p.TranslatedLine("Yes.")], "English", request, {}), [])

    def test_invented_target_quote_is_not_coverage_evidence(self):
        source = "Keep the red pillow on the bed and the blue bag on the chair before you go outside and close the door behind you very carefully."
        request = Mock(return_value=httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
            "line_0": {"fact_0": {"source_kind": "substantive", "target_evidence": "There is a pillow.",
                                 "reason": "Covered.", "has_material_error": False}}}
        )}}]}))
        with self.assertRaises(ValueError):
            coverage_failures([source], [p.TranslatedLine("Go outside.")], "English", request, {})
