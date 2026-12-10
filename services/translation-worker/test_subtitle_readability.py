import tempfile
import unittest
from pathlib import Path
from subtitles import cues, write_captions
from translated_text import translated_text


class SubtitleReadabilityTests(unittest.TestCase):
    def test_extends_only_into_gap_and_uses_media_boundary(self):
        rows = [
            {"start": 0, "end": .2, "text": "Yes.", "speaker": "a"},
            {"start": 2, "end": 2.2, "text": "No.", "speaker": "b"},
        ]
        placed = cues(rows, True, 4)
        self.assertEqual([(c["start"], c["end"]) for c in placed], [(0, 1), (2, 3)])
        self.assertEqual(cues(rows, True, 2.5)[-1]["end"], 2.5)

    def test_repeated_short_same_speaker_is_one_cue_without_word_loss(self):
        rows = [{"start": i*.3, "end": i*.3+.2, "text": "आम्।", "speaker": "a"} for i in range(3)]
        placed = cues(rows, True, 2)
        self.assertEqual(len(placed), 1)
        self.assertEqual(placed[0]["text"], "आम्। आम्। आम्।")
        self.assertGreaterEqual(placed[0]["end"]-placed[0]["start"], 1)

    def test_different_or_unknown_speakers_never_merge_or_overlap(self):
        for speakers in [("a", "b"), (None, None)]:
            rows = [{"start": i*.4, "end": i*.4+.2, "text": "Yes.", "speaker": s} for i, s in enumerate(speakers)]
            placed = cues(rows, True, 2)
            self.assertEqual(len(placed), 2)
            self.assertLessEqual(placed[0]["end"], placed[1]["start"])

    def test_overlap_input_preserves_all_text_and_never_overlaps(self):
        rows = [{"start": 0, "end": .6, "text": "One.", "speaker": "a"},
                {"start": .3, "end": .8, "text": "Two.", "speaker": "b"}]
        placed = cues(rows, True, 2)
        self.assertLessEqual(placed[0]["end"], placed[1]["start"])
        self.assertEqual([c["text"] for c in placed], ["One.", "Two."])

    def test_final_voice_placement_and_shared_srt_ass_schedule(self):
        rows = [{"start": 0, "end": .2, "timing": {"start": 1, "end": 1.2}, "text": "ஆமாம்.", "speaker": "a"}]
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            write_captions(p, rows, "ta", media_duration=3)
            self.assertIn("00:00:01,000 --> 00:00:02,000", (p/"subtitles.srt").read_text())
            self.assertIn("0:00:01.00,0:00:02.00", (p/"captions.ass").read_text())
            self.assertIn("00:00:01.000 --> 00:00:02.000", (p/"captions.vtt").read_text())

    def test_text_joins_fragments_without_timestamps_and_preserves_scripts(self):
        rows = [{"text": "This is a\nwrapped", "speaker": "a"},
                {"text": "sentence. Another sentence!", "speaker": "a"},
                {"text": "आम्। ஆம்! مرحباً؟", "speaker": "b"}]
        result = translated_text(rows)
        self.assertEqual(result, "This is a wrapped sentence.\nAnother sentence!\nआम्।\nஆம்!\nمرحباً؟\n")
        self.assertEqual(result.encode("utf-8").decode("utf-8"), result)
        self.assertNotIn("-->", result)

    def test_unspaced_scripts_decimals_abbreviations_and_speaker_boundary(self):
        self.assertEqual(translated_text([{"text": "こんにちは。世界！"}]), "こんにちは。\n世界！\n")
        self.assertEqual(translated_text([{"text": "Dr. Smith paid 1.25 dollars. Done."}]),
                         "Dr. Smith paid 1.25 dollars.\nDone.\n")
        self.assertEqual(translated_text([{"text": "Yes", "speaker": "a"}, {"text": "No", "speaker": "b"}]), "Yes\nNo\n")


if __name__ == "__main__":
    unittest.main()
