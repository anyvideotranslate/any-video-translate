import unittest
from language_script_evidence import script_evidence


class ScriptTests(unittest.TestCase):
    def test_distinct_indian_scripts(self):
        for text, code in [
            ("ನಾನು ನನ್ನ ಜೀವನದಲ್ಲಿ", "kn"), ("నేను నా జీవితంలో", "te"),
            ("என்னுடைய வாழ்க்கையில்", "ta"), ("എന്റെ ജീവിതത്തിൽ", "ml"),
            ("મારા જીવનમાં બોલું છું", "gu"), ("ਮੈਂ ਆਪਣੀ ਜ਼ਿੰਦਗੀ ਵਿੱਚ", "pa"),
            ("ମୋ ଜୀବନରେ ମୁଁ କହୁଛି", "or"),
        ]:
            with self.subTest(code=code):
                self.assertEqual(script_evidence(text, [(code, .1)])["language"], code)

    def test_shared_devanagari_uses_probability_not_default_hindi(self):
        text = "माझ्या आयुष्यात मी बोलतो"
        self.assertIsNone(script_evidence(text, [("hi", .4), ("mr", .4)])["language"])
        self.assertEqual(script_evidence(text, [("hi", .02), ("mr", .48)])["language"], "mr")

    def test_bengali_assamese_shared_script(self):
        self.assertIsNone(script_evidence("আমার জীবনে আমি বলি", [("bn", .4), ("as", .4)])["language"])
        self.assertEqual(script_evidence("আমার জীবনে আমি বলি", [("bn", .6), ("as", .02)])["language"], "bn")

    def test_english_and_stray_glyph_do_not_select_indian_language(self):
        for text in ["This is English speech.", "English with ಕ name", "ಕ"]:
            self.assertIsNone(script_evidence(text, [("kn", .3)])["language"])
