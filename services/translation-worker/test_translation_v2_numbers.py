import unittest
from translation_v2_numbers import source_digits, numbers_match
from translation_v2 import SourceLine, translate_lines, first_words


class NumericSafetyTests(unittest.TestCase):
    def test_cardinals_and_decimals(self):
        for source, expected in [
            ("twenty four hours", "24 hours"),
            ("Twenty-four hours twice, twenty four.", "24 hours twice, 24."),
            ("one hundred and twenty four", "124"),
            ("two thousand five hundred", "2500"),
            ("twenty four point zero five", "24.05"),
            ("one two three", "1 2 3"),
            ("the one known as Bob", "the one known as Bob"),
            ("The bottom line is, no one's coming.", "The bottom line is, no one's coming."),
            ("No one.", "No one."),
            ("On the one hand, murder, blood,", "On the one hand, murder, blood,"),
            ("They help one another.", "They help one another."),
        ]:
            self.assertEqual(source_digits(source), expected)
        self.assertTrue(numbers_match("The bottom line is, no one's coming.", "सीधी बात यह है कि कोई नहीं आने वाला।"))
        self.assertTrue(numbers_match("On the one hand, murder, blood,", "एक तरफ़ तो हत्या, ख़ून,"))

    def test_exact_quantities_and_duplicates(self):
        self.assertTrue(numbers_match("twenty four and twenty four hours", "24 മണിക്കൂർ, 24"))
        self.assertFalse(numbers_match("twenty four hours", "21 മണിക്കൂർ"))
        self.assertFalse(numbers_match("twenty four hours", "ഇരുപത്തിനാല് മണിക്കൂർ"))
        self.assertFalse(numbers_match("twenty four and twenty four hours", "24"))
        self.assertFalse(numbers_match("24", "42"))
        self.assertFalse(numbers_match("0042", "42"))
        self.assertTrue(numbers_match("1,000 and 24.05", "1000, 24.05"))

    def test_wrong_number_retries_line_without_paid_reviewer(self):
        line = SourceLine("n", 0, 5, "Only twenty four hours.", "0", "male", "deepgram", "")
        calls = []
        def request(model, payload, check):
            calls.append(payload)
            return {"line_id": "n", "source_first_words": first_words(line.text),
                    "translation": "നിങ്ങൾക്ക് 21 മണിക്കൂർ മാത്രമേ ഉള്ളൂ." if len(calls) == 1 else "നിങ്ങൾക്ക് 24 മണിക്കൂർ മാത്രമേ ഉള്ളൂ.",
                    "delivery_note": ""}
        result = translate_lines([line], "Malayalam", "gpt-6.1-terra", request)["n"]
        self.assertEqual(result.status, "translated")
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0]["target_line"]["required_numbers"], ["24"])
        self.assertEqual(result.attempts[0]["reason"], "number_digits_mismatch")
        self.assertIn("24", result.text)

    def test_listen_back_number_words_cannot_fail_the_review(self):
        from comparison_media import alignment_review
        result = alignment_review("twenty four hours", "24 മണിക്കൂർ", "ml",
                                  {"A": "ഇരുപത്തിയാറ് മണിക്കൂർ", "B": "twenty one മണിക്കൂർ"})
        self.assertTrue(all(not row[key] for row in result["reviews"] for key in
                            ("extra_words", "english_words", "repeats", "missing_words")))
        self.assertTrue(numbers_match("twenty four hours", "24 മണിക്കൂർ"))


class TimingSafetyTests(unittest.TestCase):
    def test_both_optional_rejections_keep_complete_speech(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        import numpy as np
        import pipeline as p
        import video_jobs as j
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            job = j.Job("a"*32, path, path/"input.mp4", "ml", "en", None, 1, 1)
            text = "നിങ്ങൾക്ക് 24 മണിക്കൂർ സമയം ഉണ്ട്."
            job.transcript = [{"text": text, "line_id": "n", "steps": {
                "translation": {"version": "v2", "output": text},
                "speech": {"input": text, "length_checks": [{
                    "accepted_path": "original.wav", "attempts": [{"seconds": 6}]}]}}}]
            utterance = p.Utterance(0, 1, "You have twenty four hours.")
            def decode(path, *, tempo=1):
                return np.ones(int(6*j.SR/tempo), dtype=np.float32)*.01
            with (patch.object(j, "_decode", side_effect=decode),
                  patch("translation_v2_voice.shorter_line", side_effect=p.TranslationError("Budget cannot preserve meaning")) as rewrite):
                j._place_line(np.zeros(8*j.SR, dtype=np.float32), utterance, text, 0,
                              [utterance], job, tts_path=path/"original.wav")
            self.assertEqual(rewrite.call_count, 0)
            self.assertEqual(job.transcript[0]["text"], text)
            self.assertEqual(job.transcript[0]["timing"]["shortening_attempts"], 0)
            self.assertLessEqual(job.transcript[0]["timing"]["tempo"], 1.4)
            self.assertGreater(job.dub_cursor_samples/j.SR, job.duration+2)

    def test_parallel_repair_rejection_returns_accepted_voice(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from types import SimpleNamespace
        import pipeline as p
        from translation_v2_timing_waves import repair
        with tempfile.TemporaryDirectory() as directory:
            row = {"text": "24 മണിക്കൂർ", "steps": {
                "translation": {"output": "24 മണിക്കൂർ"},
                "speech": {"length_checks": [{"accepted_path": "good.wav", "attempts": [{"seconds": 6}]}]}}}
            job = SimpleNamespace(dir=Path(directory), transcript=[row], target_lang="ml")
            with patch("translation_v2_voice.shorter_line", side_effect=p.TranslationError("Optional rejection")):
                path, text = repair(job, 0, p.Utterance(0, 1, "twenty four hours"),
                                    row["text"], 1, "", lambda: None)
            self.assertEqual(path.name, "good.wav")
            self.assertEqual(text, "24 മണിക്കൂർ")
            self.assertEqual(row["steps"]["translation"]["timing_retry"]["attempts"], 1)
            self.assertEqual(row["steps"]["speech"]["length_checks"][-1]["accepted_path"], "good.wav")


if __name__ == "__main__":
    unittest.main()
