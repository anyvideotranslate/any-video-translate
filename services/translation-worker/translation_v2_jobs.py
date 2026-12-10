"""Small v2 bridge into existing jobs; billing, storage and voices stay outside."""
import os
import math
import re

from translation_v2 import configured_model, configured_mode, configured_group_size, rebuild_lines, translate_lines
from translation_v2_client import request_line, request_group
from translation_v2_grouped import translate_groups


def uses_v2(job):
    return bool(job.transcript and
                job.transcript[0].get("steps", {}).get("translation", {}).get("version") == "v2")


def prepare(job, utterances, check, request=None, *, on_initialized=None, on_ready=None):
    from pipeline import TARGET_NAMES, TranslationError, Utterance, voice_provider
    sources = rebuild_lines(utterances)
    gender_evidence = {u.source_line_id or u.speaker: u.gender_evidence for u in utterances}
    if not sources:
        raise TranslationError("No timestamped source dialogue was available for translation.")
    model = configured_model()
    ratio = float(os.getenv("TRANSLATION_V2_EXPECTED_LENGTH_RATIO", "1.0"))
    mode = configured_mode()
    group_size = configured_group_size()
    target = TARGET_NAMES.get(job.target_lang.split("-")[0], job.target_lang)
    budgets = {}
    if not job.subtitles_only:
        from translation_v2_duration import budget, window
        from translation_v2_voice import max_tempo
        for i, source in enumerate(sources):
            budgets[source.id] = budget(source, window(sources, i, job.duration),
                                        job.target_lang, max_tempo(), ratio)
    rebuilt = [Utterance(s.start, s.end, s.text, s.speaker, s.gender, True, s.stt_provider)
               for s in sources]
    indices = {s.id: i for i, s in enumerate(sources)}

    def row(source, result=None):
        text = result.text if result else ""
        note = result.delivery_note if result else ""
        return {
            "line_id": source.id, "start": source.start, "end": source.end, "original": source.text,
            "text": text, "speaker": source.speaker, "gender": source.gender,
            "steps": {
                "gender_analysis": gender_evidence.get(source.id, gender_evidence.get(source.speaker, {})),
                "transcription": {"provider": source.stt_provider, "output": source.text,
                                  "boundary": source.boundary},
                "translation": {"version": "v2", "mode": mode,
                                "group_size": list(group_size) if mode == "grouped" else [1, 1],
                                "provider": f"{'google' if model.startswith('gemini') else 'openai'}/{model}",
                                "line_id": source.id, "input": source.text, "output": text,
                                "delivery_note": note,
                                "status": result.status if result else "pending",
                                "reason": result.reason if result else "",
                                "review_required": bool(result and result.reason.startswith(("validation_review_required:", "script_review_required:"))),
                                "attempts": list(result.attempts) if result else [],
                                "normal_translation": text,
                                "short_translation": result.short_text if result else "",
                                "short_validation_reason": result.short_reason if result else "",
                                "short_version_used": False},
                "speech": {"provider": voice_provider(job.target_lang), "input": text,
                           "delivery_note": note, "text_only": True}}}

    # Publish stable slots once. Never replace a ready row again: speech may
    # already have added its audit/timing metadata while later groups translate.
    job.transcript = [row(s) for s in sources]
    for source, entry in zip(sources, job.transcript):
        entry["steps"]["translation"]["first_request_timing_budget"] = budgets.get(source.id)
    if on_initialized:
        on_initialized(rebuilt)

    def ready(results):
        for identifier, result in results.items():
            index = indices[identifier]
            job.transcript[index] = row(sources[index], result)
            job.transcript[index]["steps"]["translation"]["first_request_timing_budget"] = budgets.get(identifier)
        if getattr(job, "_processing_budget", None):
            job._processing_budget.advance("translations", sum(
                r["steps"]["translation"]["status"] == "translated" for r in job.transcript))
        if on_ready:
            on_ready(results)

    if mode == "grouped":
        results = translate_groups(sources, target, model, request or request_group, check,
                                   expected_length_ratio=ratio,
                                    minimum=group_size[0], maximum=group_size[1], on_group=ready,
                                    timing_budgets=budgets)
    else:
        results = translate_lines(sources, target, model, request or request_line, check,
                                  expected_length_ratio=ratio, timing_budgets=budgets)
        ready(results)
    flagged = sum(result.status == "needs_review" for result in results.values())
    if flagged:
        # Persist the flagged source/empty target via the ordinary failed-job path;
        # no questionable speech, partial success or custom billing behavior.
        raise TranslationError(
            f"{flagged} translation line(s) need review. No translated video was generated.")
    return rebuilt, [results[s.id].text for s in sources], [results[s.id].delivery_note for s in sources]
