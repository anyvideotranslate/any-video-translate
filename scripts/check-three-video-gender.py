"""Three uploaded references: fully local audio checks, no paid providers."""
import argparse
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path
import sys
import time
from unittest.mock import patch
import wave
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"services/translation-worker"))
import pipeline as p
import voice_gender as v
import fast_line_gender as fast
from translation_v2 import rebuild_lines
from gender_reference_tools import write_audio

OUT = ROOT/"generated-artifacts/three-video-gender"
FILES = {
    "interview":"Nora_Fatehi_Charges_CRORES!_#shorts_-_Finance_With_Sharan_(360_1791901599703.mp4",
    "courtroom":"I_prefer_them_#judge_#courtroomdrama_#comedy_-_Nazeem_Hussain__1791901512970.mp4",
    "single":"Mel_Robbins_-_original_1791901512970.mp4"}
TRUTH = {"interview":{"0":"male","1":"female"},
         "courtroom":{"0":"female","1":"male","2":"male"},
          "single":{"0":None}}

def load_utterances(label, fresh=False):
    if fresh and label in ("interview", "courtroom"):
        payload = json.loads((OUT/"paid"/label/"paid-stt.json").read_text())
        return p._merge_short([p.Utterance(u["start"],u["end"],u["transcript"],str(u["speaker"]),
                                         words=u["words"],stt_provider="retained/fresh-deepgram/nova-2")
                               for u in payload["results"]["utterances"]])
    if label == "courtroom":
        payload = json.loads((ROOT/"generated-artifacts/gender-finishing-diagnosis-2026-10-12/paid-stt.json").read_text())
        return p._merge_short([p.Utterance(u["start"],u["end"],u["transcript"],str(u["speaker"]),
                                         words=u["words"],stt_provider="retained/deepgram/nova-2")
                               for u in payload["utterances"]])
    if label == "single":
        payload = json.loads((ROOT/"generated-artifacts/intron-ab/Mel-Robbins/source.json").read_text())
        return [p.Utterance(**u) for u in payload]
    # Word timestamps come from local Whisper, not a new paid STT request.
    # IDs/cuts are independent retained source attribution, not predictions
    # of the gender model under test. Whisper itself does not diarize.
    turns = json.loads((OUT/"interview-retained-turns.json").read_text())
    transcript = json.loads((OUT/"interview-offline-stt.json").read_text())
    utterances = []
    for segment in transcript["segments"]:
        words = []
        for w in segment["words"]:
            middle = (w["start"]+w["end"])/2
            turn = min(turns,key=lambda r:max(r["start"]-middle,middle-r["end"],0))
            words.append({"start":w["start"],"end":w["end"],"word":w["word"],
                          "punctuated_word":w["word"],"speaker":turn["speaker"]})
        utterances.append(p.Utterance(segment["start"],segment["end"],
            " ".join(w["word"] for w in words),"0",words=words,
            stt_provider="local-whisper/retained-independent-speaker-cuts"))
    return utterances

def pool_frames(features, factor):
    if factor == 1:
        return features
    starts = np.arange(0,features.shape[-1],factor)
    counts = np.minimum(factor,features.shape[-1]-starts)
    # Every log-mel frame contributes; no zero padding or deleted audio.
    return (np.add.reduceat(features,starts,axis=2)/counts).astype(np.float32)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--frame-pool",type=int,default=1)
    parser.add_argument("--refine-quantum",type=float,default=0.)
    parser.add_argument("--fresh", action="store_true")
    args = parser.parse_args()
    assert args.frame_pool in (1,2,3)
    OUT.mkdir(exist_ok=True)
    v.initialize()
    original_features, original_predict, original_analyze = v.features,v.predict_batch,fast.analyze_fast
    reports = []
    for label,filename in FILES.items():
        source = ROOT/"attached_assets"/filename
        wav = OUT/f"{label}-source.wav"
        if not wav.exists():
            p._ffmpeg("-i",source,"-vn","-ac",1,"-ar",16000,"-c:a","pcm_s16le",wav)
        utterances = load_utterances(label, args.fresh)
        final_before = [(s.start,s.end,s.text) for s in rebuild_lines(utterances)]
        captured, samples = {}, []
        variant = f"pool-{args.frame_pool}" + (f"-q{args.refine_quantum}" if args.refine_quantum else "")
        if args.fresh:
            variant = "fresh-fixed"
        directory = OUT/variant/label
        directory.mkdir(parents=True,exist_ok=True)
        def record(samples_array,sr,requests,deadline):
            if samples and args.refine_quantum:
                requests = [(i,spans,(math.floor(limit/args.refine_quantum)*args.refine_quantum
                              if limit>=args.refine_quantum else limit)) for i,spans,limit in requests]
            call_records = []
            for identifier,spans,limit in requests:
                x,duration,selected = v.sample_spans(samples_array,sr,spans,limit)
                file = f"sample-{len(samples)+1:03d}-line-{identifier}.wav"
                write_audio(directory/file,x,sr)
                item = {"line_index":identifier,"selected_spans":selected,
                        "sample_seconds":len(x)/sr,"audio":file}
                samples.append(item);call_records.append(item)
            predictions,batches = original_predict(samples_array,sr,requests,deadline)
            for item in call_records:
                item["prediction"] = predictions.get(item["line_index"])
            return predictions,batches
        def analyze(path,rows):
            result = original_analyze(path,rows);captured.update(result)
            return result
        started = time.monotonic()
        error = None
        with patch.dict("os.environ",{"TRANSLATION_V2_ENABLED":"true"}), \
             patch.object(p.HTTP,"request",side_effect=AssertionError("Paid calls forbidden")), \
             patch.object(v,"features",side_effect=lambda x:pool_frames(original_features(x),args.frame_pool)), \
             patch.object(v,"predict_batch",side_effect=record), \
             patch.object(fast,"analyze_fast",side_effect=analyze):
            try:p._assign_genders(wav,utterances)
            except p.SpeechServiceError as exc:error=str(exc)
        seconds = time.monotonic()-started
        final_after = [(s.start,s.end,s.text) for s in rebuild_lines(utterances)]
        groups = {}
        for identifier,expected in TRUTH[label].items():
            rows = [u for u in utterances if str(u.gender_evidence.get("source_speaker",u.speaker))==identifier]
            denominator = sum(max(0,u.end-u.start) for u in rows)
            numerator = sum(max(0,u.end-u.start) for u in rows if u.gender==expected)
            groups[identifier] = {
                "expected":expected,"assigned":sorted({u.gender for u in rows}) if not error else None,
                "speaking_seconds":denominator,
                 "right_gender_share":numerator/denominator if expected and denominator and not error else None,
                 "one_voice_consistency":1. if not error and len({u.speaker for u in rows})==1 else None,
                "voices":sorted({u.speaker for u in rows}) if not error else [],
                "evidence":captured.get("groups",{}).get(identifier)}
        result = {"clip":label,"source_sha256":hashlib.sha256(source.read_bytes()).hexdigest(),
            "frame_pool":args.frame_pool,"seconds":seconds,"error":error,"groups":groups,
            "content_preserved":final_before==final_after,"paid_calls":0,
            "analysis":captured,"samples":samples,"utterances":[asdict(u) for u in utterances],
            "truth_scope":"Interview/courtroom: user-supplied majority ID truth, not per-word person annotation. Single: supplied one-voice invariant, not a supplied gender label."}
        (directory/"result.json").write_text(json.dumps(result,ensure_ascii=False,indent=2))
        reports.append({k:value for k,value in result.items() if k not in ("analysis","samples","utterances")})
        print(json.dumps(reports[-1],ensure_ascii=False),flush=True)
    (OUT/variant/"summary.json").write_text(json.dumps(reports,ensure_ascii=False,indent=2))

if __name__=="__main__":
    main()
