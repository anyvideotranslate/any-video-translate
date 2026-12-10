"""Replay the historical sampler; preserve its actual audio and raw scores."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time
import types
from unittest.mock import patch
import wave
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"services/translation-worker"))
import pipeline as p
import voice_gender as v

OUT = ROOT/"generated-artifacts/three-video-gender"
SOURCE = ROOT/"attached_assets/Nora_Fatehi_Charges_CRORES!_#shorts_-_Finance_With_Sharan_(360_1791901599703.mp4"

def write_audio(path, samples, sr):
    with wave.open(str(path),"wb") as output:
        output.setnchannels(1);output.setsampwidth(2);output.setframerate(sr)
        output.writeframes(np.clip(np.rint(samples*32768),-32768,32767).astype("<i2").tobytes())

def main():
    OUT.mkdir(exist_ok=True)
    wav = OUT/"interview-source.wav"
    p._ffmpeg("-i",SOURCE,"-vn","-ac",1,"-ar",16000,"-c:a","pcm_s16le",wav)
    source = subprocess.check_output(["git","show",
        "ab88df6:services/translation-worker/fast_line_gender.py"],cwd=ROOT,text=True)
    baseline = types.ModuleType("historical_gender_sampler")
    exec(compile(source,"historical_gender_sampler","exec"),baseline.__dict__)
    # The diagnosis preserved two coarse durations, the first start and the
    # last endpoint. These are reconstructed replay inputs, NOT a recovered
    # historical STT payload. Exact agreement must be checked, not asserted.
    rows = [{"start":.08,"end":9.70,"speaker":"0","original":"coarse input 0"},
            {"start":10.,"end":48.0244,"speaker":"1","original":"coarse input 1"}]
    v.initialize()
    traces = []
    original = v.predict_batch
    def recorded(samples,sr,requests,deadline):
        predictions, batches = original(samples,sr,requests,deadline)
        for identifier, spans, limit in requests:
            x, speaking, selected = v.sample_spans(samples,sr,spans,limit)
            name = f"baseline-ID{rows[identifier]['speaker']}-{len(traces)+1}.wav"
            write_audio(OUT/name,x,sr)
            traces.append({"id":rows[identifier]["speaker"],"audio":name,
                           "input_spans":spans,"selected_spans":selected,
                           "sample_seconds":len(x)/sr,"raw_prediction":predictions[identifier]})
        return predictions,batches
    started = time.monotonic()
    with patch.object(v,"predict_batch",side_effect=recorded), \
         patch.object(p.HTTP,"request",side_effect=AssertionError("Paid calls forbidden")):
        result = baseline.analyze_fast(wav,rows)
    payload = {"source_sha256":hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
        "historical_sampler_sha256":hashlib.sha256(source.encode()).hexdigest(),
        "provenance":"Historical sampler with reconstructed coarse bounds; original STT payload is unavailable.",
        "historical_reported_scores":{"0":.902287,"1":.977824},
        "paid_calls":0,"elapsed_seconds":time.monotonic()-started,
        "input_rows":rows,"samples":traces,"result":result}
    (OUT/"interview-baseline.json").write_text(json.dumps(payload,ensure_ascii=False,indent=2))
    print(json.dumps({"seconds":payload["elapsed_seconds"],"samples":traces,
                      "groups":result["groups"],"fallback":result["fallback"]},indent=2))

if __name__=="__main__":
    main()
