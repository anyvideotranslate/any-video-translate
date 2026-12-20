"""Bounded language identification with native-script rescue for Indian speech."""
import logging
import os
from pathlib import Path
import subprocess
import threading
import time

import numpy as np
from language_script_evidence import INDIAN_CODES, script_evidence, transcribe_sample

THRESHOLD = 0.85
SAMPLE_SECONDS = (20, 15, 15)
SR = 16000
_model = None
_lock = threading.Lock()
_inference = threading.Lock()
log = logging.getLogger("uvicorn.error.language_detection")


def model():
    global _model
    with _lock:
        if _model is None:
            from faster_whisper import WhisperModel
            from faster_whisper.utils import download_model
            from huggingface_hub.errors import LocalEntryNotFoundError
            cache = os.getenv("LANGUAGE_DETECTOR_CACHE_DIR")
            if not cache:
                here = Path(__file__).resolve()
                base_dir = here.parents[2] if len(here.parents) > 2 else here.parent
                cache = str(base_dir / ".cache/language-detector")
            # Support a flat pre-baked model directory (Docker / GCS models bucket)
            # as well as the standard HuggingFace cache layout.
            if (Path(cache) / "model.bin").is_file():
                model_path = cache
            else:
                # A complete cached model must not depend on the model host being
                # reachable during application startup. Fresh installs still download.
                try:
                    model_path = download_model("base", cache_dir=cache, local_files_only=True)
                except LocalEntryNotFoundError:
                    log.info("Language model is not cached; downloading before readiness.")
                    model_path = download_model("base", cache_dir=cache)
            _model = WhisperModel(model_path, device="cpu", compute_type="int8",
                                  cpu_threads=4, num_workers=1)
    return _model


def warm():
    """Warm outside request latency. Failure remains explicit on detection."""
    model()


def combine(evidence):
    """Speech-duration weighted probabilities, not compounded certainty.

    Conflicting samples lower confidence instead of making independent guesses
    look artificially certain. Whisper probabilities are not calibrated accuracy.
    """
    scores = {}
    total = sum(seconds for seconds, _ in evidence)
    for seconds, probabilities in evidence:
        for code, probability in probabilities:
            scores[code] = scores.get(code, 0.0) + seconds * probability / total
    return max(scores.items(), key=lambda pair: pair[1]) if scores else ("", 0.0)


def ranked(evidence):
    total = sum(seconds for seconds, _ in evidence)
    scores = {}
    for seconds, probabilities in evidence:
        for code, probability in probabilities:
            scores[code] = scores.get(code, 0.0) + seconds * float(probability) / total
    return sorted(scores.items(), key=lambda row: row[1], reverse=True)


def detect(path, duration, directory, check=lambda: None):
    from faster_whisper.vad import VadOptions, get_speech_timestamps
    from processing_deadlines import timeout
    from pipeline import TARGET_NAMES
    started = time.monotonic()
    detector = model()
    cursor = 0.0
    evidence = []
    samples = []
    errors = []
    script_language = None
    script_attempted = False
    language, confidence = "", 0.0
    # Decode small sought windows, never a full-file transcription. A long silent
    # intro necessarily takes more speech-search work; no constant-time promise.
    for index, wanted in enumerate(SAMPLE_SECONDS):
        if index:
            cursor = max(cursor, duration * (0.4 if index == 1 else 0.7))
        pieces, length = [], 0
        while cursor < duration and length < wanted * SR:
            check()
            window = min(30, duration - cursor)
            raw = subprocess.run(
                ["ffmpeg", "-v", "error", "-ss", str(cursor), "-i", str(path),
                 "-t", str(window), "-vn", "-ac", "1", "-ar", str(SR),
                 "-f", "f32le", "-"], capture_output=True, check=True, timeout=timeout(30))
            audio = np.frombuffer(raw.stdout, dtype=np.float32)
            spans = get_speech_timestamps(audio, VadOptions(
                threshold=0.65, min_speech_duration_ms=250,
                min_silence_duration_ms=250, speech_pad_ms=0))
            consumed = window
            for span in spans:
                end = min(span["end"], span["start"] + wanted * SR - length)
                piece = audio[span["start"]:end]
                if piece.size:
                    pieces.append(piece)
                    length += piece.size
                if length >= wanted * SR:
                    consumed = end / SR
                    break
            cursor += max(consumed, 0.01)
        if not length:
            break
        check()
        sample = np.concatenate(pieces)
        with _inference:
            check()
            _, _, probabilities = detector.detect_language(audio=sample, vad_filter=False)
        evidence.append((len(sample) / SR, probabilities))
        language, confidence = combine(evidence)
        row = {"speech_seconds": round(len(sample) / SR, 3),
                        "language": language, "confidence": round(confidence, 6),
                         "sample_candidates": [{"code": c, "probability": round(float(p), 6)}
                                               for c, p in probabilities[:5]],
                         "search_end_seconds": round(cursor, 3)}
        samples.append(row)
        if (not script_attempted and confidence < THRESHOLD and len(sample) >= 3 * SR
                and sum(float(p) for c, p in probabilities if c in INDIAN_CODES) >= .1):
            script_attempted = True
            try:
                transcript = transcribe_sample(sample, check)
                proof = script_evidence(transcript, ranked(evidence))
                row["script_evidence"] = proof
                script_language = proof["language"]
            except Exception as error:
                check()  # Never swallow cancellation/deadline exceptions.
                failure = {"sample": len(samples), "stage": "script_transcription",
                           "type": type(error).__name__}
                errors.append(failure)
        if script_language in TARGET_NAMES:
            break
        # Require enough speech to avoid confidently classifying a cough/music.
        if confidence >= THRESHOLD and sum(x[0] for x in evidence) >= 3 and language in TARGET_NAMES:
            break
    accepted = bool((script_language in TARGET_NAMES or
                     confidence >= THRESHOLD and language in TARGET_NAMES)
                    and sum(x[0] for x in evidence) >= 3)
    candidates = [{"code": c, "probability": round(p, 6)}
                  for c, p in ranked(evidence) if c in TARGET_NAMES][:3]
    result = {"language": (script_language or language) if accepted else None,
              "confidence": round(confidence, 6), "sample_count": len(samples),
              "samples": samples, "threshold": THRESHOLD,
               "source_candidates": candidates, "errors": errors,
               "decision_source": "transcript_script" if script_language else "audio_probability",
              "requires_source_confirmation": not accepted,
              "elapsed_seconds": round(time.monotonic() - started, 4),
              "engine": "faster-whisper-base-int8/silero-vad"}
    # Only private server logs/storage receive scores.
    import json
    log.info("language_detection preparation=%s evidence=%s",
             Path(directory).name, json.dumps(result))
    return result
