import unittest

from translation_v2 import SourceLine, first_words, response_reason, translate_lines
from translation_v2_grouped import translate_groups
from translation_retry_policy import usable_candidate
from translation_length_policy import check_source_length, expected_ratio


def line(text):
    return SourceLine("fixture", 0, 1, text, "0", "unknown", "fixture", "punctuation")


def response(source, text):
    return {"line_id": source.id, "source_first_words": first_words(source.text),
            "translation": text, "delivery_note": ""}


class LengthPolicyTests(unittest.TestCase):
    def test_sanskrit_valid_reply_accepted_on_first_attempt(self):
        source = line("Definitely not.")
        calls = []
        def request(*args):
            calls.append(args)
            return response(source, "नूनं न।")
        result = translate_lines([source], "Sanskrit", "gpt-6.1-terra", request)[source.id]
        self.assertEqual(result.text, "नूनं न।")
        self.assertEqual(len(calls), 1)
        self.assertTrue(usable_candidate(result.text))

    def test_short_replies_do_not_use_character_length(self):
        for source in ("Yes.", "OK.", "No way!", "Definitely not.", "Please leave that bag here."):
            for target, text in (("Chinese", "是"), ("Japanese", "はい"), ("Sanskrit", "न।")):
                with self.subTest(source=source, target=target):
                    self.assertEqual(response_reason(line(source), response(line(source), text), 1, target), "")

    def test_six_words_still_reject_extreme_truncation(self):
        source = line("Please leave the heavy bag over there.")
        self.assertEqual(response_reason(source, response(source, "是"), 1, "Chinese"),
                         "translation_under_half_expected_length")

    def test_compact_language_ratio_is_applied(self):
        source = line("Please put the bag on the table.")
        text = "请把包放在桌子上。"
        self.assertEqual(response_reason(source, response(source, text), 1, "Chinese"), "")
        self.assertEqual(response_reason(source, response(source, text), 1, "English"),
                         "translation_under_half_expected_length")
        self.assertEqual(expected_ratio("sa-IN"), expected_ratio("Sanskrit"))

    def test_short_lines_keep_identity_number_and_script_checks(self):
        source = line("Only 42.")
        self.assertEqual(response_reason(source, response(source, "न।")), "number_digits_mismatch")
        self.assertEqual(response_reason(source, {**response(source, "42"), "line_id": "other"}),
                         "line_id_mismatch")
        with self.assertRaises(ValueError):
            translate_lines([source], "Sanskrit", "gpt-6.1-terra",
                            lambda *args: response(source, ""))

    def test_fallback_accepts_valid_indic_and_single_character_words(self):
        for text in ("नूनं न।", "न।", "是", "a", "No.", "OK.", "哈哈"):
            self.assertTrue(usable_candidate(text), text)
        for text in ("", "!!!", "null", "error", "aaaaaaa", "aaa"):
            self.assertFalse(usable_candidate(text), text)

    def test_grouped_sanskrit_reply_accepted_without_retry(self):
        source = line("Definitely not.")
        calls = []
        def request(*args):
            calls.append(args)
            return {"translations": [response(source, "नूनं न।")]}
        result = translate_groups([source], "Sanskrit", "gpt-6.1-terra", request)[source.id]
        self.assertEqual(result.text, "नूनं न।")
        self.assertEqual(len(calls), 1)

    def test_long_unsegmented_script_is_not_treated_as_one_word(self):
        self.assertTrue(check_source_length("这是一个没有空格的很长的句子而不是只有一个词的简单回答。"))
        self.assertFalse(check_source_length("是。"))


if __name__ == "__main__":
    unittest.main()
