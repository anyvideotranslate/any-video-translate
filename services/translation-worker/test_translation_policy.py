import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from translation_policy import quote, voice_provider, policy
from subtitles import write_captions, ass_stamp, cues


class PolicyTests(unittest.TestCase):
    def test_default_provider_routes(self):
        self.assertEqual(voice_provider("hi"), "gemini")
        self.assertEqual(voice_provider("kn"), "sarvam")
        self.assertEqual(voice_provider("yo"), "spitch")
        self.assertEqual(voice_provider("en"), "gemini")
        self.assertIsNone(voice_provider("so"))

    def test_expressive_preference_for_all_supported_locales(self):
        from google_speech import GEMINI_LOCALES
        from african_languages import AFRICAN_CODES
        config = policy()
        for locale in GEMINI_LOCALES:
            code = locale.split("-")[0]
            if code not in AFRICAN_CODES and code not in config["voice_overrides"]:
                with self.subTest(locale=locale):
                    self.assertEqual(voice_provider(locale), "gemini")

    def test_override_disabled_and_unsupported_fallbacks(self):
        config = policy()
        config["voice_overrides"]["en"] = "google"
        with patch("translation_policy.policy", return_value=config):
            self.assertEqual(voice_provider("en-US"), "google")
        config["disabled_voices"] = ["en"]
        with patch("translation_policy.policy", return_value=config):
            self.assertIsNone(voice_provider("en-US"))
        self.assertEqual(voice_provider("yue-HK"), "google")
        self.assertIsNone(voice_provider("zz"))

    def test_examples_and_single_rounding(self):
        for source, target, subs, expected in [
            ("en", "en", True, 300), ("en", "yo", True, 1020), ("en", "so", True, 120),
            ("yo", "en", False, 480), ("yo", "yo", False, 960), ("en", "en", False, 240)]:
            self.assertEqual(quote(240, source, target, subs)["minutes"], expected)
        self.assertEqual(quote(61, "en", "en", True)["minutes"], 77)
        self.assertEqual(quote(10, "en", "yo", True)["minutes"], 43)
        for duration, expected in [(0.1, 5), (5, 5), (12.3, 13), (108, 108)]:
            self.assertEqual(quote(duration, "en", "en")["minutes"], expected)
        self.assertEqual(quote(0.1, "yo", "so", True)["minutes"], 5)

    def test_only_never_double_charges_and_disabled_voice(self):
        q = quote(240, "yo", "so", True)
        self.assertEqual(q["multiplier"], 0.5)
        self.assertEqual(q["subtitle_minutes"], 0)
        self.assertTrue(q["add_subtitles"])
        config = policy()
        config["disabled_voices"] = ["yo"]
        with patch("translation_policy.policy", return_value=config):
            q = quote(240, "yo", "yo", True)
        self.assertEqual(q["minutes"], 120)
        self.assertTrue(q["subtitles_only"])

    def test_captions_use_placed_voice_and_two_lines(self):
        original = {"start": 1, "end": 3, "text": "word " * 45,
                    "timing": {"start": 4, "end": 8}}
        placed = cues([original])
        self.assertEqual(placed[0]["start"], 4)
        self.assertEqual(placed[-1]["end"], 8)
        self.assertTrue(all(len(c["text"].splitlines()) <= 2 for c in placed))
        self.assertEqual(cues([original], True)[0]["start"], 1)
        self.assertEqual(ass_stamp(0), "0:00:00.00")
        self.assertEqual(ass_stamp(65.12), "0:01:05.12")

    def test_unicode_and_rtl_files(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder)
            text = "العربية தமிழ் Yorùbá 日本語"
            write_captions(p, [{"start": 0, "end": 2, "text": text}], "ar", True)
            self.assertIn("\u200f", (p / "captions.ass").read_text())
            # Layout may add a line/page break; every original Unicode word
            # and diacritic must still be retained in the same order.
            blocks = (p / "subtitles.srt").read_text().strip().split("\n\n")
            content = " ".join(line for block in blocks for line in block.splitlines()[2:])
            self.assertEqual(text, " ".join(content.split()))
            self.assertTrue((p / "captions.vtt").read_text().startswith("WEBVTT"))
