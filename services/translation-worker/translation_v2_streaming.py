"""Overlap accepted grouped translations and bounded voices in every environment."""
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
import os
import threading


def enabled(job):
    from translation_v2 import configured_mode
    return (os.getenv("TRANSLATION_V2_STREAMING", "true").lower() == "true"
            and configured_mode() == "grouped" and not job.subtitles_only)


def progress(job):
    total = len(job.transcript)
    translated = sum(r.get("steps", {}).get("translation", {}).get("status") == "translated"
                     for r in job.transcript)
    job.progress = .08 + .37 * translated / max(1, total) + .40 * job.completed_lines / max(1, total)


def prepare_and_dub(job, utterances, track, check_cancelled):
    import video_jobs as j
    from pipeline import TranslationError
    from translation_v2_jobs import prepare
    condition = threading.Condition()
    abort = threading.Event()
    state = {"utterances": None, "error": None, "finished": False, "subscriber": None}
    ready_ids = set()
    lines, notes, indices = [], [], {}
    job._streaming_translation = True

    def check():
        check_cancelled()
        if job.stop_requested or abort.is_set():
            raise j.JobStopped()
        if state["error"]:
            raise state["error"]

    def initialized(rebuilt):
        with condition:
            state["utterances"] = rebuilt
            lines.extend([""] * len(rebuilt))
            notes.extend([""] * len(rebuilt))
            indices.update({row["line_id"]: i for i, row in enumerate(job.transcript)})
            progress(job)
            condition.notify_all()

    def received(results):
        with condition:
            if any(result.status != "translated" for result in results.values()):
                state["error"] = TranslationError(
                    "A translation line needs review. No translated video was generated.")
            else:
                for identifier, result in results.items():
                    index = indices[identifier]
                    lines[index], notes[index] = result.text, result.delivery_note
                    ready_ids.add(index)
                    if state["subscriber"]:
                        state["subscriber"](index)
                progress(job)
            condition.notify_all()
        check()

    def translate():
        try:
            return prepare(job, utterances, check, on_initialized=initialized, on_ready=received)
        except BaseException as error:
            with condition:
                state["error"] = error
                condition.notify_all()
            raise
        finally:
            with condition:
                state["finished"] = True
                condition.notify_all()

    def wait_for_line(index):
        with condition:
            while index not in ready_ids:
                check()
                if state["finished"]:
                    raise TranslationError("Translation ended without an accepted dialogue chunk.")
                condition.wait(.1)
            check()

    def subscribe(callback):
        with condition:
            state["subscriber"] = callback
            if callback:
                for index in sorted(ready_ids):
                    callback(index)

    wait_for_line.subscribe = subscribe
    wait_for_line.abort = abort.set

    # Executor exit joins all in-flight calls before settlement/cleanup. No
    # translation or voice thread may outlive this job's pipeline scope.
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="v2-translate") as pool:
        future = pool.submit(copy_context().run, translate)
        try:
            with condition:
                while state["utterances"] is None:
                    check()
                    condition.wait(.1)
            rebuilt = state["utterances"]
            j._check_cancelled(job)
            j._dub_lines(track, rebuilt, lines, notes, job, check, wait_for_line=wait_for_line)
            future.result()
            return rebuilt
        except j.JobStopped:
            if not job.stop_requested:
                raise
            return state["utterances"] or utterances
        finally:
            abort.set()
            with condition:
                condition.notify_all()


def dub_ready_lines(track, utterances, lines, notes, job, check, wait_for_line):
    import video_jobs as j
    from translation_v2_voice import checked_voice
    from translation_policy import voice_provider
    from translation_v2_fitting import fit_line, fit_group
    from translation_v2_shortening import BATCH_SIZE
    gemini = voice_provider(job.target_lang) == "gemini"
    workers = 10 if gemini else 3

    def voice_check():
        check()
        if job.stop_requested:
            raise j.JobStopped()

    j.prepare_speech_voices(str(job.dir), job.target_lang, utterances, voice_check)

    def generate(index):
        voice_check()
        u = utterances[index]
        path = checked_voice(
            lines[index], job.target_lang, u.speaker, u.gender, job.dir / f"tts_{index:04d}",
            check_cancelled=voice_check, delivery_note=notes[index],
            step_details=job.transcript[index], cache=job.voice_cache.setdefault(index, {}))
        # Generate only normal voices here. Their local windows are audited,
        # never shortened, until full placement has used silence and allowance.
        return fit_line(job, index, u, utterances, lines[index], path, notes[index], voice_check,
                        allow_rewrites=False)

    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="dub-fit") as pool:
        futures = {}
        scheduled = threading.Condition()

        def submit(index):
            with scheduled:
                if index not in futures and not job.stop_requested:
                    futures[index] = pool.submit(copy_context().run, generate, index)
                scheduled.notify_all()

        wait_for_line.subscribe(submit)
        fitted = {}
        try:
            for index, u in enumerate(utterances):
                j._check_cancelled(job)
                if job.stop_requested:
                    wait_for_line.abort()
                    return
                try:
                    if index == 0:
                        job.set("dubbing", job.progress)
                    with scheduled:
                        while index not in futures:
                            voice_check()
                            scheduled.wait(.1)
                        future = futures[index]
                    path, text = fitted.get(index) or future.result()
                    if not job.transcript[index]["steps"]["translation"].get("independent_fitting_complete"):
                        chunk = {}
                        for i in range(index, min(index + BATCH_SIZE, len(utterances))):
                            with scheduled:
                                while i not in futures:
                                    voice_check()
                                    scheduled.wait(.1)
                                prepared = futures[i]
                            voice_check()
                            chunk[i] = prepared.result()
                        fitted.update(fit_group(job, utterances, chunk, notes, voice_check, pool))
                        path, text = fitted[index]
                    lines[index] = text
                    voice_check()
                    j._place_line(track, u, lines[index], index, utterances, job,
                                  voice_check, tts_path=path, delivery_note=notes[index])
                except Exception:
                    wait_for_line.abort()
                    if not job.stop_requested or job.cancelled.is_set() or not job.completed_lines:
                        raise
                    return
                with job.segment_lock:
                    if job.stop_requested:
                        return
                    j._mark_completed_line(job, index, utterances)
                j._schedule_history(job)
        finally:
            wait_for_line.subscribe(None)
            if job.stop_requested:
                wait_for_line.abort()
            for future in futures.values():
                future.cancel()
