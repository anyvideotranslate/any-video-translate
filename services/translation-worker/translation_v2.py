"""Sentence-based, ID-joined translation. No semantic reviewers or shortening."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextvars import copy_context
from dataclasses import dataclass
import hashlib
import json
import math
import os
import re
import threading
import unicodedata
import logging
import time
from translation_v2_numbers import source_digits, digit_values, numbers_match
from translation_length_policy import check_source_length, expected_ratio

MODELS = ("gpt-6.1-terra", "gpt-6-luna", "gemini-3.8-flash", "gemini-2.5-flash")
_END = re.compile(r'[.!?।॥]["\'”’)\]]*$')


@dataclass(frozen=True)
class SourceLine:
    id: str
    start: float
    end: float
    text: str
    speaker: str
    gender: str
    stt_provider: str
    boundary: str
    timing_issue: str = ""
    audio_spans: tuple = ()


@dataclass(frozen=True)
class Result:
    line_id: str
    text: str
    delivery_note: str
    status: str
    reason: str
    attempts: tuple
    short_text: str = ""
    short_reason: str = ""


def short_variant(line, response, expected_length_ratio=1.0, target_language=""):
    """A rejected optional backup must never invalidate accepted normal text."""
    text = response.get("short_translation", "")
    if not isinstance(text, str) or not text.strip():
        return "", "short_version_not_available"
    from translation_retry_policy import usable_candidate
    if not usable_candidate(text):
        return "", "empty_or_garbage_translation"
    candidate = {**response, "translation": text}
    reason = response_reason(line, candidate, expected_length_ratio, target_language)
    if not reason:
        reason = target_script_reason(text, target_language)
    if reason:
        return "", reason
    if text.strip() == response.get("translation", "").strip():
        return "", "short_version_same_as_normal"
    return text.strip(), ""


def enabled():
    return os.getenv("TRANSLATION_V2_ENABLED", "false").lower() in ("true", "1", "yes")


def configured_model():
    model = os.getenv("TRANSLATION_V2_MODEL", "gpt-6.1-terra")
    if model not in MODELS:
        raise ValueError("Unsupported TRANSLATION_V2_MODEL")
    return model


def configured_mode():
    mode = os.getenv("TRANSLATION_V2_MODE", "grouped")
    if mode not in ("grouped", "single"):
        raise ValueError("Unsupported TRANSLATION_V2_MODE")
    return mode


def configured_group_size():
    value = os.getenv("TRANSLATION_V2_GROUP_SIZE", "3-4")
    if value not in ("3-4", "6-8"):
        raise ValueError("Unsupported TRANSLATION_V2_GROUP_SIZE")
    return tuple(map(int, value.split("-")))


def line_payload(line):
    return {"id": line.id, "text": source_digits(line.text), "required_numbers": digit_values(source_digits(line.text)), "speaker": line.speaker,
            "detected_gender": line.gender if line.gender in ("male", "female") else "unknown",
            "source_first_words": first_words(line.text)}


def response_reason(line, response, expected_length_ratio=1.0, target_language=""):
    if not isinstance(response, dict):
        return "invalid_response_object"
    if response.get("_error"):
        return response["_error"]
    if response.get("line_id") != line.id:
        return "line_id_mismatch"
    prefix = response.get("source_first_words")
    if (not isinstance(prefix, list) or not all(isinstance(w, str) for w in prefix)
            or _normalized(prefix) != _normalized(first_words(line.text))):
        return "source_prefix_mismatch"
    text = response.get("translation")
    if not isinstance(text, str) or not text.strip():
        return "empty_translation"
    if not numbers_match(line.text, text):
        return "number_digits_mismatch"
    if (check_source_length(line.text)
            and _length(text) < 0.5 * expected_length_ratio * expected_ratio(target_language)
            * _length(source_digits(line.text))):
        return "translation_under_half_expected_length"
    if not isinstance(response.get("delivery_note", ""), str):
        return "invalid_delivery_note"
    return ""


def _tokens(utterances):
    tokens = []
    speaker_genders = {}
    for u in utterances:
        if u.gender in ("male", "female"):
            speaker_genders.setdefault(str(u.speaker), u.gender)
    for u in utterances:
        words = getattr(u, "words", None) or []
        def content(text):
            return "".join(c for c in unicodedata.normalize("NFKC", text).casefold()
                           if c.isalnum() or unicodedata.category(c).startswith("M"))
        timed_text = " ".join(str(w.get("punctuated_word") or w.get("word") or w.get("text") or "")
                              for w in words)
        if words and content(timed_text) != content(u.text):
            # Incomplete word metadata cannot delete the rest of the source.
            words = []
        # Coarse provider chunks stay whole. Never invent per-word timestamps.
        items = words or [{"start": u.start, "end": u.end, "text": u.text}]
        for item in items:
            text = str(item.get("punctuated_word") or item.get("word") or item.get("text") or "").strip()
            start, end = float(item["start"]), float(item["end"])
            if not text or not all(math.isfinite(t) for t in (start, end)) or start < 0 or end < start:
                raise ValueError("Invalid provider timestamp data")
            speaker = str(item["speaker"]) if words and item.get("speaker") is not None else str(u.speaker)
            tokens.append({"start": start, "end": end, "text": text,
                           "speaker": speaker,
                           "gender": speaker_genders.get(speaker, "unknown"), "provider": u.stt_provider,
                           "word_timed": bool(words) and len(text.split()) == 1})
    return sorted(tokens, key=lambda t: (t["start"], t["end"]))


def _source_line(tokens, boundary, issue=""):
    text = " ".join(t["text"] for t in tokens)
    identity = json.dumps([(t["start"], t["end"], t["text"], t["speaker"]) for t in tokens],
                          ensure_ascii=False, separators=(",", ":"))
    return SourceLine("line_" + hashlib.sha256(identity.encode()).hexdigest()[:20],
                      tokens[0]["start"], max(t["end"] for t in tokens), text,
                      tokens[0]["speaker"], tokens[0]["gender"], tokens[0]["provider"],
                       boundary, issue, tuple((t["start"], t["end"]) for t in tokens))


def _split_long(tokens, boundary):
    if max(t["end"] for t in tokens) - tokens[0]["start"] <= 20:
        return [_source_line(tokens, boundary)]
    if len(tokens) < 2 or not all(t["word_timed"] for t in tokens):
        return [_source_line(tokens, boundary, "word_timestamps_required_for_long_sentence")]
    gaps = [b["start"] - a["end"] for a, b in zip(tokens, tokens[1:])]
    split = max(range(len(gaps)), key=lambda i: gaps[i]) + 1
    if gaps[split - 1] <= 0:
        return [_source_line(tokens, boundary, "no_timestamped_pause_in_long_sentence")]
    return _split_long(tokens[:split], "long_sentence_pause") + _split_long(tokens[split:], boundary)


def rebuild_lines(utterances, long_pause=1.2):
    """Ignore old utterance cuts; punctuation, speaker changes and pauses bound lines."""
    if utterances and all(getattr(u, "source_line_id", "") for u in utterances):
        # Gender already saw these exact voiced turns. Never reconstruct them
        # a second time from coarser timestamps or corrected voice IDs.
        return [SourceLine(u.source_line_id, u.start, u.end, u.text, u.speaker,
                            u.gender, u.stt_provider, u.source_boundary,
                            getattr(u, "source_timing_issue", ""),
                           audio_spans=tuple(map(tuple, u.audio_spans))) for u in utterances]
    tokens = _tokens(utterances)
    groups, current = [], []
    for index, token in enumerate(tokens):
        current.append(token)
        following = tokens[index + 1] if index + 1 < len(tokens) else None
        boundary = ""
        if _END.search(token["text"]):
            boundary = "punctuation"
        elif following and following["speaker"] != token["speaker"]:
            boundary = "speaker_change"
        elif following and following["start"] - token["end"] >= long_pause:
            boundary = "long_pause"
        elif following is None:
            boundary = "recording_end"
        if boundary:
            groups.extend(_split_long(current, boundary))
            current = []
    if len({line.id for line in groups}) != len(groups):
        raise ValueError("Duplicate stable source-line IDs")
    return groups


def first_words(text):
    return re.findall(r"\S+", text)[:4]


def _normalized(words):
    return [unicodedata.normalize("NFKC", word).casefold() for word in words]


def _length(text):
    return len(re.sub(r"\s+", "", text))

def target_script_reason(text, target_language):
    from pipeline import TARGET_NAMES, _validate_translation_text
    code = next((code for code,name in TARGET_NAMES.items()
                 if name.casefold()==target_language.casefold()),target_language)
    try:
        _validate_translation_text(text,code)
    except ValueError:
        return "target_script_mismatch"
    return ""

def translate_one(lines, index, target_language, model, request, check,
                  expected_length_ratio=1., timing_budgets=None, previous_attempts=(), previous_candidate=None):
    from translation_v2_protocol import reject
    line = lines[index]
    if line.timing_issue:
        logging.getLogger("uvicorn.error.translation").warning(
            "Source timing warning line=%s reason=%s; translating complete line",
            line.id,line.timing_issue)
    payload = {"target_language":target_language,
               "target_line":{**line_payload(line),**(timing_budgets or {}).get(line.id,{})},
               "context_before":[{"text":l.text,"speaker":l.speaker,"detected_gender":l.gender}
                                 for l in lines[max(0,index-3):index]],
               "context_after":[{"text":l.text,"speaker":l.speaker,"detected_gender":l.gender}
                                for l in lines[index+1:index+3]]}
    attempts = list(previous_attempts)
    from translation_retry_policy import MAX_LINE_ATTEMPTS, usable_candidate
    candidates = []
    if previous_candidate and usable_candidate(previous_candidate.get("translation")):
        candidates.append(previous_candidate)
    while len(attempts) < MAX_LINE_ATTEMPTS:
        check()
        idless = bool(attempts)
        sent = dict(payload)
        if any(a.get("reason") == "target_script_mismatch" for a in attempts):
            sent["script_repair"] = "Rewrite the complete line in the requested target script, preserving meaning."
        if idless:
            sent["_idless_fallback"] = True
        response = request(model,sent,check)
        check()
        if idless:
            text = response.get("translation") if isinstance(response,dict) else None
            reason = response.get("_error", "") if isinstance(response,dict) else "invalid_response_object"
            if not reason and not usable_candidate(text):
                reason = "empty_or_garbage_translation"
            if not reason and not numbers_match(line.text,text):
                reason = "number_digits_mismatch"
        else:
            reason = response_reason(line,response,expected_length_ratio,target_language)
        if not reason:
            reason = target_script_reason(response["translation"],target_language)
        attempts.append({"attempt":len(attempts)+1,"phase":"idless_fallback" if idless else "single","model":model,"sent_lines":1,
                         "returned_lines":int(isinstance(response,dict) and
                                              isinstance(response.get("translation"),str)),
                         "accepted":not bool(reason),"reason":reason})
        if not reason:
            short,short_reason = short_variant(line,response,expected_length_ratio,target_language)
            return Result(line.id,response["translation"].strip(),response.get("delivery_note","")[:160],
                           "translated","idless_fallback" if idless else ("single_fallback" if previous_attempts else ""),
                          tuple(attempts),short,short_reason)
        reject(response,reason,sent)
        text = response.get("translation") if isinstance(response,dict) else None
        if usable_candidate(text):
            candidates.append(response)
    if candidates:
        # Prefer correct numbers, then a non-truncated candidate. Evidence has
        # already been retained privately; do not send source text to app logs.
        from target_scripts import score
        best = min(candidates, key=lambda r: (
            -score(r["translation"], target_language),
            not numbers_match(line.text,r["translation"]),
            bool(response_reason(line,{**r,"line_id":line.id,
                                       "source_first_words":first_words(line.text)},expected_length_ratio,target_language)),
            -len(r["translation"])))
        # Script-only failures must not consume the systemic semantic-review
        # budget and abort a complete video. Keep best available, flag privately.
        script_issue = bool(target_script_reason(best["translation"], target_language))
        reason = ("script_review_required:" if script_issue else "validation_review_required:") + attempts[-1]["reason"]
        logging.getLogger("uvicorn.error.translation").warning(
            "Translation review required line=%s attempts=%d reason=%s", line.id,len(attempts),reason)
        return Result(line.id,best["translation"].strip(),str(best.get("delivery_note",""))[:160],
                      "translated",reason,tuple(attempts))
    raise ValueError("Translation returned empty or unusable dialogue. Please try again.")


def translate_lines(lines, target_language, model, request_line, check_cancelled=None,
                    expected_length_ratio=1.0, timing_budgets=None):
    """At most two fresh attempts per line; join by ID, never completion order."""
    if model not in MODELS or not math.isfinite(expected_length_ratio) or expected_length_ratio <= 0:
        raise ValueError("Invalid translation_v2 configuration")
    if len({line.id for line in lines}) != len(lines):
        raise ValueError("Duplicate input line IDs")
    check = check_cancelled or (lambda: None)

    def translate(index):
        return translate_one(lines,index,target_language,model,request_line,check,
                             expected_length_ratio,timing_budgets)

    results = {}
    from translation_retry_policy import ReviewBudget
    review = ReviewBudget(len(lines))
    with ThreadPoolExecutor(max_workers=max(1, len(lines))) as pool:
        futures = [pool.submit(copy_context().run, translate, i) for i in range(len(lines))]
        try:
            for future in as_completed(futures):
                check()
                result = future.result()
                review.accept(result)
                if result.line_id not in {line.id for line in lines} or result.line_id in results:
                    raise ValueError("Invalid result line ID")
                results[result.line_id] = result
        except BaseException:
            for future in futures:
                future.cancel()
            raise
    return results
