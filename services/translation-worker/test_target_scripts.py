import unittest
from unittest.mock import patch
from pathlib import Path

import pipeline
from target_scripts import SCRIPTS, score, validate
from translation_v2 import SourceLine, first_words, translate_lines, short_variant
from translation_v2_grouped import translate_groups


def source(i=0):
    return SourceLine(str(i), i, i+1, "Come here.", "0", "unknown", "fixture", "punctuation")


class TargetScriptTests(unittest.TestCase):
    def test_every_target_has_explicit_orthography(self):
        self.assertEqual(set(pipeline.TARGET_NAMES) - set(SCRIPTS), set())

    def test_orthographies_and_neutral_characters(self):
        for target, text in [
            ("ks", "تُہِی چھِوا؟"), ("sd", "توهان ڪيئن آهيو؟"), ("hi", "यहाँ आओ।"),
            ("as", "ইয়ালৈ আহা।"), ("bn", "এখানে আসো।"), ("ta", "இங்கே வா."),
            ("te", "ఇక్కడికి రా."), ("kn", "ಇಲ್ಲಿಗೆ ಬಾ."), ("ml", "ഇവിടെ വരൂ."),
            ("mni", "ꯃꯅꯤꯄꯨꯔꯤ"), ("sat", "ᱥᱟᱱᱛᱟᱲᱤ"), ("ja", "ここに来てー"),
            ("ko", "여기로 와"), ("zh", "来这里"), ("en", "Come here."),
            ("haw", "Hawaiʻi"), ("yo", "Wá síbí."), ("ru", "Иди сюда.")]:
            with self.subTest(target=target):
                validate(text + " 123 — !", target)
        validate("123 — !", "ks")
        self.assertEqual(score("یہاں aao", "ks"), 4 / 7)

    def test_mixed_or_romanized_line_rejected_even_with_correct_first_word(self):
        for target, text in [("ks", "تُہِی yahan aao"), ("ks", "yahan aao"),
                             ("hi", "यहाँ aao"), ("ta", "வா here"),
                             ("as", "ইয়ালৈ come"), ("en", "Come यहाँ")]:
            with self.subTest(target=target), self.assertRaises(ValueError):
                validate(text, target)

    def test_one_script_repair_only_then_correct_candidate(self):
        calls = []
        def request(model, payload, check):
            calls.append(payload)
            return {"line_id": "0", "source_first_words": first_words(source().text),
                    "translation": "yahan aao" if len(calls) == 1 else "تُہِی چھِوا؟",
                    "delivery_note": ""}
        result = translate_lines([source()], "Kashmiri", "gpt-6.1-terra", request)["0"]
        self.assertEqual(len(calls), 2)
        self.assertIn("script_repair", calls[1])
        self.assertEqual(result.text, "تُہِی چھِوا؟")
        self.assertEqual(result.attempts[0]["reason"], "target_script_mismatch")

    def test_group_repairs_each_wrong_line_once_and_retains_best_without_aborting(self):
        calls = []
        def request(model, payload, check):
            calls.append(payload)
            if payload.get("_idless_fallback"):
                return {"translation": "تُہِی aao", "delivery_note": ""}
            return {"translations": [
                {"line_id": line["id"], "source_first_words": first_words(line["text"]),
                 "translation": "yahan aao", "delivery_note": ""} for line in payload["target_lines"]]}
        results = translate_groups([source(i) for i in range(4)], "Kashmiri", "gpt-6.1-terra", request)
        self.assertEqual(len(calls), 5)
        self.assertEqual(len(results), 4)
        for result in results.values():
            self.assertEqual(len(result.attempts), 2)
            self.assertEqual(result.text, "تُہِی aao")
            self.assertTrue(result.reason.startswith("script_review_required:"))

    def test_wrong_script_backup_cannot_replace_normal_translation(self):
        line = source()
        response = {"line_id": line.id, "source_first_words": first_words(line.text),
                    "translation": "تُہِی چھِوا؟", "short_translation": "aao", "delivery_note": ""}
        self.assertEqual(short_variant(line, response, 1, "Kashmiri"), ("", "target_script_mismatch"))

    def test_fourteen_line_kashmiri_script_switch_repairs_only_last_nine(self):
        def request(model, payload, check):
            if payload.get("_idless_fallback"):
                return {"translation": "تُہِی چھِوا؟", "delivery_note": ""}
            return {"translations": [
                {"line_id": row["id"], "source_first_words": first_words(row["text"]),
                 "translation": "تُہِی چھِوا؟" if int(row["id"]) < 5 else "yahan aao",
                 "delivery_note": ""} for row in payload["target_lines"]]}
        results = translate_groups([source(i) for i in range(14)], "Kashmiri", "gpt-6.1-terra", request)
        self.assertEqual(len(results), 14)
        self.assertEqual(sum(len(r.attempts) == 2 for r in results.values()), 9)
        self.assertTrue(all(score(r.text, "ks") == 1 for r in results.values()))

    def test_only_explicitly_retained_review_candidate_may_reach_voice(self):
        steps = {"steps": {"translation": {"version": "v2", "status": "translated",
                 "reason": "script_review_required:target_script_mismatch", "output": "வா here"}}}
        with patch.object(pipeline, "voice_provider", return_value="sarvam"), \
             patch.object(pipeline, "_bulbul_speech", return_value=Path("/fixture.wav")):
            self.assertEqual(pipeline.synthesize_speech("வா here", "ta-IN", "0", "unknown",
                             Path("/fixture"), step_details=steps), Path("/fixture.wav"))
            with self.assertRaises(pipeline.TranslationError):
                pipeline.synthesize_speech("வா here", "ta-IN", "0", "unknown", Path("/fixture"))
            with self.assertRaises(pipeline.TranslationError):
                pipeline.synthesize_speech("other dialogue", "ta-IN", "0", "unknown",
                                           Path("/fixture"), step_details=steps)


if __name__ == "__main__":
    unittest.main()
