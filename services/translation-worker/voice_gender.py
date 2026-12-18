"""Bounded, local ECAPA-TDNN vocal-gender inference (MIT pretrained model).

This predicts vocal presentation for dubbing, not a person's gender identity.
Weights live in App Storage; no remote inference or first-job downloads.
"""
import hashlib
import logging
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

log = logging.getLogger("uvicorn.error.voice_gender")
MODEL_KEY = "avt-models/voice-gender/ecapa-voxceleb2-db122215/logmel.onnx"
MODEL_PATH = Path(os.getenv("VOICE_GENDER_MODEL_PATH", "/tmp/avt-models/ecapa-gender.onnx"))
# Filled by the reproducible, locally validated export, never downloaded code.
MODEL_SHA256 = "30b9aecb66d814298a54ef0d51a58da71d6c152d099bd779c424d4883928eee0"
_session = None
_lock = threading.Lock()
BUDGET_SECONDS = 2.85
TARGET_SECONDS = 5.
HARD_CEILING_SECONDS = 10.
MAX_SAMPLE_SECONDS = 60.0


def initialize():
    """Load and prime once during worker startup, before accepting jobs."""
    global _session
    import onnxruntime as ort
    with _lock:
        if _session is not None:
            return
        model_path = Path(os.getenv("VOICE_GENDER_MODEL_PATH", str(MODEL_PATH)))
        model_path.parent.mkdir(parents=True, exist_ok=True)
        if not model_path.exists():
            models_bucket = os.getenv("GCS_MODELS_BUCKET", "").strip()
            if models_bucket:
                from gcs_storage import GcsObjectClient
                GcsObjectClient(models_bucket).download_to_filename(MODEL_KEY, str(model_path))
            else:
                from replit.object_storage import Client
                Client(bucket_id=os.getenv("TRANSLATION_STORAGE_BUCKET") or None).download_to_filename(MODEL_KEY, str(model_path))
        if hashlib.sha256(model_path.read_bytes()).hexdigest() != MODEL_SHA256:
            model_path.unlink(missing_ok=True)
            raise RuntimeError("The voice classifier model failed its integrity check.")
        options = ort.SessionOptions()
        options.intra_op_num_threads = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else (os.cpu_count() or 1)
        options.inter_op_num_threads = 1
        session = ort.InferenceSession(str(model_path), options, providers=["CPUExecutionProvider"])
        session.run(None, {"features": np.zeros((1, 80, 201), np.float32)})
        _session = session
        log.info("Voice classifier loaded and warmed once startup_step=gender_model_loaded startup_instance_id=%s timestamp=%s cpu_threads=%d model_bytes=%d",
                 os.getenv("STARTUP_INSTANCE_ID", "standalone"), datetime.now(timezone.utc).isoformat(),
                 options.intra_op_num_threads, model_path.stat().st_size)


def is_initialized():
    return _session is not None


def predict_batch(samples, sr, requests, deadline):
    """Exact unpadded length buckets; one shared warm session, all CPU threads."""
    import onnxruntime as ort
    if _session is None or sr != 16000:
        raise RuntimeError("The voice classifier is unavailable or audio is not 16kHz.")
    buckets, results = {}, {}
    batches = 0
    def timeout():
        error = TimeoutError("Gender analysis reached its safety ceiling.")
        error.predictions, error.batches = results, batches
        return error
    for identifier, spans, limit in requests:
        x, duration, selected = sample_spans(samples, sr, spans, limit)
        info = {"speaking_seconds": duration, "sample_seconds": len(x)/sr,
                "sample_spans": selected}
        if len(x) < 1600 or float(np.sqrt(np.mean(x*x))) < .002:
            results[identifier] = {**info, "gender": "unknown", "confidence": 0.,
                                   "reason": "insufficient_voiced_audio"}
            continue
        if time.monotonic() >= deadline:
            raise timeout()
        feature = features(x)
        buckets.setdefault(feature.shape[-1], []).append((identifier, feature, info))
    for entries in buckets.values():
        for offset in range(0, len(entries), 16):
            block = entries[offset:offset+16]
            remaining = deadline-time.monotonic()
            if remaining <= 0:
                raise timeout()
            run = ort.RunOptions()
            timer = threading.Timer(remaining, lambda run=run: setattr(run, "terminate", True))
            timer.daemon = True
            timer.start()
            try:
                logits = _session.run(None, {"features": np.concatenate([e[1] for e in block])}, run)[0]
            except Exception as error:
                if time.monotonic() >= deadline or "terminate flag" in str(error):
                    raise timeout() from error
                raise
            finally:
                timer.cancel()
            scores = np.exp(logits-logits.max(axis=1, keepdims=True))
            scores /= scores.sum(axis=1, keepdims=True)
            for (identifier, _, info), probabilities in zip(block, scores):
                winner = int(np.argmax(probabilities))
                results[identifier] = {**info, "gender": ("male", "female")[winner],
                                       "confidence": float(probabilities[winner]),
                                       "male_score": float(probabilities[0]),
                                       "female_score": float(probabilities[1])}
            batches += 1
    return results, batches


def features(x):
    """Exact NumPy equivalent of upstream HTK log-mel frontend, 16kHz."""
    x = np.asarray(x, np.float32)
    previous = np.pad(x, (1, 0), mode="reflect")
    x = previous[1:] - .97 * previous[:-1]
    x = np.pad(x, (256, 256), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(x, 512)[::160]
    window = np.pad(.54 - .46*np.cos(2*np.pi*np.arange(400)/400), (56, 56))
    spectrum = np.abs(np.fft.rfft(frames * window, axis=1))**2
    mels = np.linspace(2595*np.log10(1+20/700), 2595*np.log10(1+7600/700), 82)
    frequencies = 700*(10**(mels/2595)-1)
    bins = np.linspace(0, 8000, 257)[:, None]
    lower = (bins-frequencies[:-2])/(frequencies[1:-1]-frequencies[:-2])
    upper = (frequencies[2:]-bins)/(frequencies[2:]-frequencies[1:-1])
    bank = np.maximum(0, np.minimum(lower, upper))
    mel = np.log(spectrum @ bank + 1e-6).T
    return (mel-mel.mean(axis=1, keepdims=True))[None].astype(np.float32)


def sample_spans(samples, sr, spans, sample_seconds=3.0):
    """Equal speaking-time strata across the whole video, not first-N seconds.

    Three distributed one-second windows give a constant inference workload.
    The maximum allowed evidence pool is 60 seconds; currently <=3s is needed.
    No silence or another speaker is pulled into a window crossing a turn.
    """
    intervals = sorted((max(0, int(s*sr)), min(len(samples), int(e*sr)))
                       for s, e in spans if e > s)
    merged = []
    for start, end in intervals:
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    total = sum(e-s for s, e in merged)
    if not total:
        return np.empty(0, np.float32), 0.0, []
    width = min(int(sr*min(MAX_SAMPLE_SECONDS, sample_seconds)/3), total//3)
    parts, selected = [], []
    for k in range(3):
        lo = max(0, int(total*(k+.5)/3)-width//2)
        hi = min(total, lo+width)
        offset = 0
        for s, e in merged:
            a, b = max(lo-offset, 0), min(hi-offset, e-s)
            if b > a:
                parts.append(samples[s+a:s+b])
                selected.append([round((s+a)/sr, 4), round((s+b)/sr, 4)])
            offset += e-s
            if offset >= hi:
                break
    return np.concatenate(parts) if parts else np.empty(0, np.float32), total/sr, selected


def predict(samples, sr, spans, deadline, sample_seconds=3.0):
    if sr != 16000:
        raise RuntimeError("The voice classifier requires 16kHz source audio.")
    if _session is None:
        raise RuntimeError("The voice classifier is not initialized.")
    x, speech_seconds, selected = sample_spans(samples, sr, spans, sample_seconds)
    if len(x) < 1600 or float(np.sqrt(np.mean(x*x))) < .002:
        return {"gender": "unknown", "confidence": 0.0, "reason": "insufficient_voiced_audio",
                "speaking_seconds": speech_seconds, "sample_seconds": len(x)/sr}
    import onnxruntime as ort
    run = ort.RunOptions()
    remaining = deadline-time.monotonic()
    if remaining <= 0:
        raise RuntimeError("Voice analysis exceeded its three-second budget.")
    timer = threading.Timer(remaining, lambda: setattr(run, "terminate", True))
    timer.daemon = True
    timer.start()
    try:
        logits = _session.run(None, {"features": features(x)}, run)[0][0]
    finally:
        timer.cancel()
    probabilities = np.exp(logits-logits.max())
    probabilities /= probabilities.sum()
    winner = int(np.argmax(probabilities))
    return {"gender": ("male", "female")[winner], "confidence": float(probabilities[winner]),
            "male_score": float(probabilities[0]), "female_score": float(probabilities[1]),
            "confidence_kind": "uncalibrated_model_posterior", "method": "ecapa_tdnn",
            "model_revision": "db1222153bd60337e900be22add7af180452adc0",
            "speaking_seconds": round(speech_seconds, 4), "sample_seconds": round(len(x)/sr, 4),
            "sample_spans": selected, "sampling": "equal_speaking_time_strata_across_full_video"}


def context_evidence(utterances):
    """Only anchored self descriptions and direct-address cues, not mentions."""
    import re
    evidence = {}
    history = []
    for u in sorted(utterances, key=lambda item: item.start):
        text = u.text.lower()
        own = re.search(r"\bi(?:'m| am) (?:a |the )?(woman|man|mother|father)\b", text)
        if own:
            gender = "female" if own[1] in {"woman", "mother"} else "male"
            evidence.setdefault(u.speaker, []).append({"gender": gender, "kind": "explicit_self_description"})
        address = re.search(r"(?:^|[,.!?])\s*(?:just )?(?:relax|listen|look|please|thank you)[ ,]+(lady|ma'am|madam|sir)\b", text)
        previous = next((item for item in reversed(history) if item.speaker != u.speaker), None)
        if address and previous and u.start-previous.end <= 7:
            gender = "male" if address[1] == "sir" else "female"
            evidence.setdefault(previous.speaker, []).append({"gender": gender, "kind": "anchored_direct_address"})
        history.append(u)
    return evidence
