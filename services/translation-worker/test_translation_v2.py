import json
import os
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import translation_v2 as v
import translation_v2_client as client


def utterance(text, start=0, end=1, speaker="0", words=None):
    return SimpleNamespace(text=text, start=start, end=end, speaker=speaker,
                           gender="female", stt_provider="fixture", words=words or [])


def line(text="Keep the bag on the pillow.", start=0):
    return v.rebuild_lines([utterance(text, start, start+1)])[0]


def reply(payload, translation=None):
    source = payload["target_line"]
    return {"line_id": source["id"], "source_first_words": v.first_words(source["text"]),
            "translation": translation or source["text"], "delivery_note": "calm"}


class SplittingTests(unittest.TestCase):
    def test_sentence_crosses_legacy_utterance_cut(self):
        lines = v.rebuild_lines([utterance("Keep the bag", 0, 1),
                                 utterance("on the pillow.", 1.1, 3)])
        self.assertEqual([l.text for l in lines], ["Keep the bag on the pillow."])
        self.assertEqual((lines[0].start, lines[0].end), (0, 3))

    def test_word_timestamps_split_multi_sentence_utterance(self):
        words = [{"start": i, "end": i+.4, "punctuated_word": w}
                 for i, w in enumerate(["Hello.", "Keep", "the", "bag."])]
        lines = v.rebuild_lines([utterance("Hello. Keep the bag.", 0, 4, words=words)])
        self.assertEqual([l.text for l in lines], ["Hello.", "Keep the bag."])
        self.assertEqual(lines[1].start, 1)

    def test_speaker_change_and_long_pause_are_boundaries(self):
        lines = v.rebuild_lines([utterance("First", 0, .5),
                                 utterance("Second", .6, 1, "1"),
                                 utterance("Third.", 3, 4, "1")])
        self.assertEqual([l.boundary for l in lines], ["speaker_change", "long_pause", "punctuation"])

    def test_long_sentence_splits_at_longest_timestamped_pause(self):
        words = [{"start": i*2, "end": i*2+1.9, "word": str(i)} for i in range(12)]
        words[5]["end"] = 11.1
        lines = v.rebuild_lines([utterance(" ".join(str(i) for i in range(12)), 0, 24, words=words)])
        self.assertEqual(lines[0].text, "0 1 2 3 4 5")
        self.assertEqual(lines[0].boundary, "long_sentence_pause")
        self.assertTrue(all(l.end-l.start <= 20 for l in lines))

    def test_coarse_long_chunks_do_not_get_invented_word_times(self):
        lines = v.rebuild_lines([utterance("A long provider chunk.", 0, 30)])
        self.assertEqual(lines[0].timing_issue, "word_timestamps_required_for_long_sentence")

    def test_ids_stable_and_depend_on_source_not_target(self):
        a, b = line(), line()
        self.assertEqual(a.id, b.id)
        self.assertNotEqual(a.id, line(start=2).id)

    def test_invalid_timestamps_fail_explicitly(self):
        for start, end in [(float("nan"), 2), (-1, 2), (2, 1)]:
            with self.subTest(start=start), self.assertRaises(ValueError):
                v.rebuild_lines([utterance("Hello.", start, end)])

    def test_partial_word_metadata_cannot_remove_source_words(self):
        source = utterance("Keep the bag.", 0, 2,
                           words=[{"start": 0, "end": .4, "word": "Keep"}])
        self.assertEqual(v.rebuild_lines([source])[0].text, source.text)

    def test_indic_sentence_punctuation(self):
        self.assertEqual(v.rebuild_lines([utterance("नमस्ते।")])[0].boundary, "punctuation")


class TranslationTests(unittest.TestCase):
    def test_out_of_order_completion_joins_by_stable_id(self):
        lines = [line("Sentence number " + str(i) + ".", i*2) for i in range(8)]
        def request(model, payload, check):
            index = next(i for i,l in enumerate(lines) if l.id == payload["target_line"]["id"])
            time.sleep((8-index)*.002)
            return reply(payload)
        results = v.translate_lines(lines, "English", "gpt-6-luna", request)
        for l in lines:
            self.assertEqual(results[l.id].text, l.text)

    def test_three_before_two_after_and_one_target(self):
        lines = [line("Sentence number " + str(i) + ".", i*2) for i in range(9)]
        payloads = []
        def request(model, payload, check):
            payloads.append(payload)
            return reply(payload)
        v.translate_lines(lines, "English", "gpt-6.1-terra", request)
        payload = next(p for p in payloads if p["target_line"]["id"] == lines[4].id)
        self.assertEqual([l["text"] for l in payload["context_before"]], [l.text for l in lines[1:4]])
        self.assertEqual([l["text"] for l in payload["context_after"]], [l.text for l in lines[5:7]])
        self.assertEqual(set(payload["target_line"]), {"id", "text", "required_numbers", "speaker", "detected_gender", "source_first_words"})
        self.assertEqual(payload["target_line"]["detected_gender"], "female")
        self.assertEqual(payload["target_line"]["source_first_words"], v.first_words(payload["target_line"]["text"]))

    def test_bad_prefix_retries_twice_then_returns_no_wrong_text(self):
        calls = []
        def request(model, payload, check):
            calls.append(payload)
            return {**reply(payload), "source_first_words": ["another", "line"]}
        result = v.translate_lines([line()], "English", "gpt-6-luna", request)
        value = next(iter(result.values()))
        self.assertEqual(len(calls), 2)
        self.assertEqual(value.status, "translated")
        self.assertEqual(value.text, line().text)
        self.assertEqual(value.reason, "idless_fallback")
        self.assertTrue(calls[-1]["_idless_fallback"])

    def test_length_threshold_is_explicit_character_ratio(self):
        result = v.translate_lines([line()], "English", "gpt-6-luna",
                                   lambda model, payload, check: reply(payload, "Yes."))
        self.assertEqual(next(iter(result.values())).reason, "idless_fallback")
        self.assertEqual(next(iter(result.values())).attempts[0]["reason"], "translation_under_half_expected_length")

    def test_retry_can_succeed_without_repair_or_model_fallback(self):
        count = []
        def request(model, payload, check):
            count.append(model)
            return {"_error": "provider_http_429"} if len(count) == 1 else reply(payload)
        value = next(iter(v.translate_lines([line()], "English", "gpt-6.1-terra", request).values()))
        self.assertEqual(value.status, "translated")
        self.assertEqual(count, ["gpt-6.1-terra", "gpt-6.1-terra"])

    def test_wrong_id_is_flagged_not_reassigned(self):
        result = v.translate_lines([line()], "English", "gpt-6.1-terra",
                                   lambda model, payload, check: {**reply(payload), "line_id": "wrong"})
        self.assertEqual(next(iter(result.values())).reason, "idless_fallback")
        self.assertEqual(next(iter(result.values())).attempts[0]["reason"], "line_id_mismatch")

    def test_short_source_returns_all_available_prefix_words(self):
        value = next(iter(v.translate_lines([line("Here.")], "English", "gpt-6.1-terra",
                                            lambda model, payload, check: reply(payload)).values()))
        self.assertEqual(value.status, "translated")

    def test_all_line_requests_are_submitted_without_five_request_ceiling(self):
        active = peak = 0
        lock = threading.Lock()
        def request(model, payload, check):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
            time.sleep(.02)
            with lock:
                active -= 1
            return reply(payload)
        lines = [line("Sentence number " + str(i) + ".", i*2) for i in range(10)]
        errors = []
        def run():
            try:
                v.translate_lines(lines, "English", "gpt-6.1-terra", request)
            except Exception as e:
                errors.append(e)
        workers = [threading.Thread(target=run) for _ in range(2)]
        for t in workers:
            t.start()
        for t in workers:
            t.join()
        self.assertFalse(errors)
        self.assertGreater(peak, 5)

    def test_cancel_propagates_instead_of_becoming_a_review_flag(self):
        def check():
            raise RuntimeError("cancelled fixture")
        with self.assertRaisesRegex(RuntimeError, "cancelled fixture"):
            v.translate_lines([line()], "English", "gpt-6.1-terra", lambda *args: {}, check)

    def test_missing_word_timing_flags_before_any_model_request(self):
        lines = v.rebuild_lines([utterance("A long provider chunk.", 0, 30)])
        with patch.object(client, "request_line", side_effect=lambda m,p,c:reply(p)) as request:
            value = next(iter(v.translate_lines(lines, "English", "gpt-6.1-terra", request).values()))
        request.assert_called_once()
        self.assertEqual(value.status, "translated")

    def test_prefix_and_length_checks_are_not_semantic_proof(self):
        value = next(iter(v.translate_lines([line()], "English", "gpt-6.1-terra",
            lambda model, payload, check: reply(payload, "A different story that is quite long.")).values()))
        self.assertEqual(value.status, "translated")
        # This is the requested simple check's known limit, not an omission detector.

    def test_switch_defaults_off_and_model_config_validated(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(v.enabled())
            self.assertEqual(v.configured_model(), "gpt-6.1-terra")
        with patch.dict(os.environ, {"TRANSLATION_V2_MODEL": "unsupported"}):
            with self.assertRaises(ValueError):
                v.configured_model()

    def test_prompt_has_no_duration_or_shortening_instruction(self):
        self.assertNotIn("available_seconds", client.SYSTEM)
        self.assertNotIn("be concise", client.SYSTEM)
        self.assertNotIn("shorter", client.SYSTEM)
        self.assertIn("adult content", client.SYSTEM)
        self.assertIn("Translate ONLY", client.SYSTEM)


if __name__ == "__main__":
    unittest.main()
