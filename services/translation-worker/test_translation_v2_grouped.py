import os
import threading
import time
import unittest
from dataclasses import replace
from unittest.mock import patch

import translation_v2 as v
import translation_v2_client as client
import translation_v2_grouped as grouped
from test_translation_v2 import line


def reply(payload):
    return {"translations": [
        {"line_id": source["id"], "source_first_words": v.first_words(source["text"]),
         "translation": source["text"], "delivery_note": "calm"}
        for source in reversed(payload["target_lines"])]}


class GroupedTests(unittest.TestCase):
    def sources(self, count):
        return [replace(line(f"Complete sentence number {i}.", i*2),
                        speaker=str(i % 2), gender="female" if i % 2 == 0 else "male")
                for i in range(count)]

    def test_default_model_mode_and_size_are_explicit(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(v.configured_model(), "gpt-6.1-terra")
            self.assertEqual(v.configured_mode(), "grouped")
            self.assertEqual(v.configured_group_size(), (3, 4))
            self.assertFalse(v.enabled())

    def test_balanced_ranges_conserve_every_line(self):
        for low, high in [(3, 4), (6, 8)]:
            for n in (0, 1, 2, 5, 9, 67, 69, 207):
                groups = grouped.split_groups(list(range(n)), low, high)
                self.assertEqual([i for group in groups for i in group], list(range(n)))
                self.assertTrue(all(0 < len(group) <= high for group in groups))
                if n in (67, 69, 207):
                    self.assertTrue(all(low <= len(group) for group in groups))

    def test_shuffled_response_joins_by_id_with_per_line_gender(self):
        sources = self.sources(12)
        payloads = []
        def request(model, payload, check):
            payloads.append(payload)
            return reply(payload)
        results = grouped.translate_groups(sources, "English", "gpt-6.1-terra", request)
        self.assertEqual(set(results), {s.id for s in sources})
        for source in sources:
            self.assertEqual(results[source.id].text, source.text)
        by_id = {s["id"]: s for p in payloads for s in p["target_lines"]}
        for source in sources:
            self.assertEqual(by_id[source.id]["detected_gender"], source.gender)
            self.assertEqual(by_id[source.id]["speaker"], source.speaker)
            self.assertEqual(by_id[source.id]["source_first_words"], v.first_words(source.text))

    def test_gender_instruction_shared_by_single_and_grouped(self):
        for system in (client.SYSTEM, client.GROUP_SYSTEM):
            for word in ("first-person", "Hindi", "Marathi", "Gujarati", "Punjabi", "Urdu", "Arabic"):
                self.assertIn(word, system)
            self.assertIn("NOT everyone", system)
            self.assertIn("unknown", system)
        self.assertEqual(v.line_payload(replace(self.sources(1)[0], gender=""))["detected_gender"], "unknown")

    def test_only_bad_line_retried_without_retranslating_accepted_lines(self):
        sources = self.sources(4)
        seen = []
        def request(model, payload, check):
            seen.append([s["id"] for s in payload["target_lines"]])
            response = reply(payload)
            if len(seen) == 1:
                next(r for r in response["translations"] if r["line_id"] == sources[1].id)["source_first_words"] = ["wrong"]
            return response
        results = grouped.translate_groups(sources, "English", "gpt-6.1-terra", request)
        self.assertEqual(seen[1], [sources[1].id])
        self.assertEqual(len(results[sources[1].id].attempts), 2)
        self.assertEqual(len(results[sources[0].id].attempts), 1)

    def test_missing_duplicate_or_unknown_ids_never_leak_target_text(self):
        for defect in ("missing", "duplicate", "unknown", "non_string"):
            with self.subTest(defect=defect):
                def request(model, payload, check):
                    response = reply(payload)
                    if payload.get("_idless_fallback"):
                        return response
                    if defect == "missing":
                        response["translations"].pop()
                    elif defect == "duplicate":
                        if len(response["translations"])>1:
                            response["translations"][0] = response["translations"][1]
                    else:
                        response["translations"][0]["line_id"] = "other" if defect == "unknown" else []
                    return response
                results = grouped.translate_groups(self.sources(4), "English", "gpt-6.1-terra", request)
                self.assertTrue(all(r.status == "translated" and r.text for r in results.values()))
                self.assertTrue(all(len(r.attempts) == 2 for r in results.values()))

    def test_bad_timing_does_not_call_provider(self):
        source = replace(self.sources(1)[0], timing_issue="invalid_timestamp")
        results = grouped.translate_groups([source], "English", "gpt-6.1-terra",
                                             lambda m,p,c: reply(p))
        self.assertEqual(results[source.id].status, "translated")

    def test_invalid_ratio_or_group_configuration_rejected(self):
        for low, high in [(1, 8), (3, 8), (6, 9)]:
            with self.assertRaises(ValueError):
                grouped.split_groups([1], low, high)
        with self.assertRaises(ValueError):
            grouped.translate_groups(self.sources(1), "English", "gpt-6.1-terra", reply,
                                     expected_length_ratio=0)

    def test_cancellation_checked_before_request(self):
        class Cancelled(Exception):
            pass
        def check():
            raise Cancelled()
        with self.assertRaises(Cancelled):
            grouped.translate_groups(self.sources(1), "English", "gpt-6.1-terra",
                                     lambda *args: self.fail("Provider called"), check)

    def test_all_groups_are_submitted_without_five_request_ceiling(self):
        active = maximum = 0
        lock = threading.Lock()
        def request(model, payload, check):
            nonlocal active, maximum
            with lock:
                active += 1
                maximum = max(maximum, active)
            time.sleep(.01)
            with lock:
                active -= 1
            return reply(payload)
        grouped.translate_groups(self.sources(80), "English", "gpt-6.1-terra", request)
        self.assertGreater(maximum, 5)


if __name__ == "__main__":
    unittest.main()
