"""Local CPU transcription only; no ASR, LLM or speech API requests."""
import json
from pathlib import Path
import sys
import time
from faster_whisper import WhisperModel

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/"generated-artifacts/three-video-gender"
OUT.mkdir(exist_ok=True)
model = WhisperModel("tiny.en", device="cpu", compute_type="int8", cpu_threads=4,
                     download_root=str(OUT/"offline-models"))
for label, file in [
    ("interview", "Nora_Fatehi_Charges_CRORES!_#shorts_-_Finance_With_Sharan_(360_1791901599703.mp4"),
    ("single", "Mel_Robbins_-_original_1791901512970.mp4"),
]:
    started = time.monotonic()
    segments, info = model.transcribe(str(ROOT/"attached_assets"/file),
                                     word_timestamps=True, language="en", beam_size=5)
    records = [{"start":s.start,"end":s.end,"text":s.text,
                "words":[{"start":w.start,"end":w.end,"word":w.word.strip(),
                          "probability":w.probability} for w in s.words or []]}
               for s in segments]
    (OUT/f"{label}-offline-stt.json").write_text(json.dumps({
        "method":"local faster-whisper tiny.en int8; no diarization",
        "paid_calls":0,"seconds":time.monotonic()-started,"segments":records},
        ensure_ascii=False,indent=2))
    print(label, "segments",len(records),"seconds",round(time.monotonic()-started,2),flush=True)
