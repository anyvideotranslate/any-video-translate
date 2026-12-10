"""Final voiced identities, timestamps and review gates survive gender assignment."""
import os
from pathlib import Path
import unittest
from unittest.mock import patch
import numpy as np
import pipeline as p
from translation_v2 import rebuild_lines


class FinalTurnTests(unittest.TestCase):
    def test_long_coarse_sentence_retains_its_review_gate(self):
        utterances = [p.Utterance(0, 23, "Whole coarse sentence.", "speaker", stt_provider="test",
                                 diarization_info={"model": "retained"})]
        with patch.dict(os.environ, {"TRANSLATION_V2_ENABLED":"true"}), \
             patch("voice_gender._session", None), \
             patch("fast_line_gender.decode_once", return_value=(np.ones(16000*24), 16000)), \
             patch.object(p, "_median_pitch", return_value=140):
            p._assign_genders(Path("unused"), utterances)
        lines = rebuild_lines(utterances)
        self.assertEqual(len(lines), 1)
        self.assertEqual(lines[0].timing_issue, "word_timestamps_required_for_long_sentence")
        self.assertEqual(utterances[0].diarization_info, {"model":"retained"})
        self.assertEqual(lines[0].id, utterances[0].source_line_id)

    def test_word_timestamp_gaps_and_final_boundaries_are_reused(self):
        words = [{"word":"Hello.", "start":0., "end":1., "speaker":0},
                 {"word":"Goodbye.", "start":2., "end":3., "speaker":1}]
        utterances = [p.Utterance(0,3,"Hello. Goodbye.","coarse",words=words)]
        with patch.dict(os.environ, {"TRANSLATION_V2_ENABLED":"true"}), \
             patch("voice_gender._session", None), \
             patch("fast_line_gender.decode_once", return_value=(np.ones(64000),16000)), \
             patch.object(p, "_median_pitch", return_value=140):
            p._assign_genders(Path("unused"),utterances)
        lines = rebuild_lines(utterances)
        self.assertEqual([u.source_line_id for u in utterances],[line.id for line in lines])
        self.assertEqual([line.speaker for line in lines],["0","1"])
        self.assertEqual([line.audio_spans for line in lines],[((0.,1.),),((2.,3.),)])

    def test_deadline_exhaustion_continues_with_best_available_gender(self):
        utterances = [p.Utterance(0,2,"Sentence.","speaker")]
        from fast_line_gender import analyze_fast
        with patch("voice_gender._session", None), \
             patch("fast_line_gender.decode_once", return_value=(np.ones(64000),16000)), \
             patch.object(p, "_median_pitch", return_value=140):
            result = analyze_fast(Path("unused"), [{"start":0,"end":2,"original":"Sentence.","speaker":"speaker"}])
        result.update(budget_exhausted=True, fallback="deadline", budget_met=False)
        with patch("fast_line_gender.analyze_fast",return_value=result):
            p._assign_genders(Path("unused"),utterances)
        self.assertTrue(utterances[0].gender_evidence["budget_exhausted"])
        self.assertEqual(utterances[0].gender,"male")

if __name__ == "__main__":
    unittest.main()
