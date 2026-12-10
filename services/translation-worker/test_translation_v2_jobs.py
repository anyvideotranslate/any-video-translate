import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, AsyncMock

import numpy as np
import pipeline as p
import translation_v2_jobs as bridge
import video_jobs as j


class V2JobTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        path = Path(self.temp.name)
        self.job = j.Job("a"*32, path, path/"input.mp4", "hi", "en", None, 10, 1)
        self.utterances = [p.Utterance(0, 2, "Keep the bag on the pillow.")]
        classifier = patch.object(p, "_assign_genders")
        classifier.start()
        self.addCleanup(classifier.stop)

    def test_v1_route_unchanged_when_switch_is_off(self):
        with (patch.dict(os.environ, {"TRANSLATION_V2_ENABLED": "false"}),
              patch.object(j, "_has_audio", return_value=True), patch.object(j, "_ffmpeg"),
              patch.object(j, "transcribe_utterances", return_value=self.utterances),
              patch.object(j, "translate_texts", side_effect=RuntimeError("v1 selected")) as v1,
              patch.object(bridge, "prepare") as v2):
            with self.assertRaisesRegex(RuntimeError, "v1 selected"):
                j._process_inner(self.job)
        v1.assert_called_once()
        v2.assert_not_called()

    def test_rejected_identity_recovers_before_voice(self):
        actual_prepare = bridge.prepare
        def reject(model, payload, check):
            return {"line_id": payload["target_line"]["id"], "source_first_words": ["wrong"],
                    "translation": "तकिए पर बैग रखें।", "delivery_note": ""}
        with patch.dict(os.environ, {"TRANSLATION_V2_ENABLED":"true","TRANSLATION_V2_MODE":"single"}):
            _,text,_ = actual_prepare(self.job,self.utterances,lambda:None,request=reject)
        self.assertEqual(text,["तकिए पर बैग रखें।"])
        self.assertEqual(self.job.transcript[0]["steps"]["translation"]["status"],"translated")
        self.assertEqual(self.job.transcript[0]["steps"]["translation"]["reason"],"idless_fallback")

    def test_v2_speedup_respects_1_4_cap_and_never_overlaps(self):
        self.job.transcript = [
            {"text": u.text, "steps": {"translation": {"version": "v2"}, "speech": {}}}
            for u in self.utterances * 2]
        utts = [p.Utterance(0, 1, "First complete sentence."),
                p.Utterance(2, 3, "Second complete sentence.")]
        track = np.zeros(j.SR*10, dtype=np.float32)
        tempos = []
        def decode(path, tempo=1.0):
            tempos.append(tempo)
            return np.zeros(int(j.SR*4/tempo), dtype=np.float32)
        with (patch.dict(os.environ, {"TRANSLATION_V2_MAX_TEMPO": "1.4"}),
              patch.object(j, "_decode", side_effect=decode), patch.object(j, "translate_texts") as shorten):
            for i, u in enumerate(utts):
                j._place_line(track, u, u.text, i, utts, self.job, tts_path=Path("fixture.wav"))
        shorten.assert_not_called()
        self.assertLessEqual(max(tempos), 1.4)
        timings = [l["timing"] for l in self.job.transcript]
        self.assertGreaterEqual(timings[1]["start"], timings[0]["end"])
        self.assertTrue(all(t["shortening_attempts"] == 0 for t in timings))

    def test_word_metadata_survives_legacy_merge_without_mutating_inputs(self):
        first = p.Utterance(0, 1, "Keep the", words=[
            {"start": 0, "end": .4, "word": "Keep"}, {"start": .5, "end": 1, "word": "the"}])
        second = p.Utterance(1.1, 2, "bag.", words=[{"start": 1.1, "end": 2, "word": "bag."}])
        merged = p._merge_short([first, second])
        self.assertEqual(len(merged), 1)
        self.assertEqual(len(merged[0].words), 3)
        self.assertEqual(len(first.words), 2)

    def test_sarvam_coarse_paragraph_is_not_mislabeled_as_word_timing(self):
        result = p._sarvam_utterances(
            {"timestamps": {"words": ["A whole paragraph."], "start_time_seconds": [0],
                            "end_time_seconds": [25]}}, 25)
        self.assertEqual(result[0].words, [])
        def request(model,payload,check):
            return {"translations":[{"line_id":source["id"],"source_first_words":source["source_first_words"],
                "translation":"पूरा अनुच्छेद।","delivery_note":""} for source in payload["target_lines"]]}
        rebuilt,text,_ = bridge.prepare(self.job,result,lambda:None,request=request)
        self.assertEqual(len(rebuilt),1)
        self.assertTrue(text[0])
        self.assertEqual(self.job.transcript[0]["steps"]["transcription"]["output"],"A whole paragraph.")

    def test_merge_cannot_leave_partial_word_metadata(self):
        first = p.Utterance(0, 1, "Keep", words=[{"start": 0, "end": 1, "word": "Keep"}])
        second = p.Utterance(1.1, 2, "the bag.")
        merged = p._merge_short([first, second])
        self.assertEqual(merged[0].words, [])
        self.assertEqual(merged[0].text, "Keep the bag.")


if __name__ == "__main__":
    unittest.main()
