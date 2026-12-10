"""Normal dialogue first; minimal optional filler deletions after global scheduling."""
from copy import deepcopy
import re
import numpy as np


def allowance(duration):
    return max(3.0, duration * .08)


def placed_end(sources, seconds):
    """Replay source anchors and inter-speaker gaps, including recoverable silence."""
    cursor = 0.0
    for source, length in zip(sources, seconds):
        start = max(source.start, cursor + .15 if cursor else source.start)
        cursor = start + length
    return cursor


def filler_count(text):
    # Eligibility, not permission: target-language deletion and grouped semantic
    # review are mandatory. "Really", "very", "not" are NOT filler.
    tokens = re.findall(r"\b[\w']+\b", text.casefold())
    count = sum(word in {"i", "also", "just", "um", "uh"} for word in tokens)
    count += sum(a == b for a, b in zip(tokens, tokens[1:]))
    return count


def plan_shortening(job, sources):
    """Select only overflow-contributing lines, least requested cutting first."""
    lengths = [row["timing"]["end"] - row["timing"]["start"] for row in job.transcript]
    limit = job.duration + allowance(job.duration)
    end = placed_end(sources, lengths)
    if end <= limit:
        return []
    eligible = []
    for i, source in enumerate(sources):
        count = filler_count(source.text)
        normal = job.transcript[i]["steps"]["translation"].get(
            "normal_translation", job.transcript[i]["text"])
        if not count or len(normal.split()) < 2:
            continue
        without = list(lengths)
        without[i] = 0
        if placed_end(sources, without) >= end - 1e-5:
            continue  # A later silence absorbs this line's drift already.
        slot_end = sources[i + 1].start if i + 1 < len(sources) else job.duration
        local_excess = max(.05, lengths[i] - max(.01, slot_end - source.start - .15))
        requested = min(end - limit, local_excess)
        eligible.append((requested, requested / lengths[i], i, count))
    eligible.sort()
    predicted = list(lengths)
    specs = []
    for _, _, i, count in eligible:
        excess = placed_end(sources, predicted) - limit
        if excess <= 1e-5:
            break
        row = job.transcript[i]
        normal = row["steps"]["translation"].get("normal_translation", row["text"])
        # Only budget the small deletion warranted by available filler. Never
        # ask the translator to discard substantive words to force a fit.
        fraction = min(.2, count / max(1, len(sources[i].text.split())))
        saving = min(excess, lengths[i] * fraction)
        predicted[i] -= saving
        natural = row["steps"]["speech"]["length_checks"][-1]["attempts"][-1]["seconds"]
        tempo = row["timing"].get("tempo", 1.0)
        specs.append((i, sources[i], normal, max(.1, natural - saving * tempo),
                      max(1, len(normal.split()) - min(count, len(normal.split()) - 1))))
    return specs


def repair_overflow(job, sources, track, check):
    import video_jobs as j
    from translation_v2_voice import checked_voice
    from translation_v2_shortening import shorter_lines
    from translation_v2_shortening_review import review_shortened
    from translation_v2_fitting import accepted_seconds
    limit = job.duration + allowance(job.duration)
    if (job.partial or job.stop_requested or job.dub_cursor_samples / j.SR <= limit or
            job.dub_stats.get("final_shortening_pass")):
        return
    specifications = plan_shortening(job, sources)
    audit = {"attempted": bool(specifications), "policy": "normal_first_filler_only",
             "before_seconds": job.dub_cursor_samples / j.SR, "limit_seconds": limit,
             "lines": [entry[0] + 1 for entry in specifications], "results": []}
    job.dub_stats["final_shortening_pass"] = audit
    if not specifications:
        audit["reason"] = "No eligible overflow-contributing filler; retain normal."
        return

    def checked():
        check()
        if job.stop_requested:
            raise j.JobStopped()

    try:
        candidates = shorter_lines(job, specifications, checked)
        safe = review_shortened(job, sources, candidates, checked)
        staged = deepcopy(job.transcript)
        measured = [row["timing"]["end"] - row["timing"]["start"] for row in staged]
        paths = {}
        for i, source, normal, _, _ in specifications:
            checked()
            if placed_end(sources, measured) <= limit:
                break  # Do not change extra lines after the allowance is met.
            if i not in safe:
                audit["results"].append({"line": i + 1, "kept": False,
                                         "reason": "No safe filler deletion."})
                continue
            row = staged[i]
            saved = deepcopy(row["steps"]["speech"])
            try:
                path = checked_voice(
                    safe[i], job.target_lang, source.speaker, source.gender,
                    job.dir / f"tts_{i:04d}_safe_filler",
                    check_cancelled=checked, step_details=row,
                    delivery_note=row["steps"]["speech"].get("delivery_note", ""),
                    cache=job.voice_cache.setdefault(i, {}))
                checked()
                seconds = accepted_seconds(row, path)
                old_seconds = saved["length_checks"][-1]["attempts"][-1]["seconds"]
                if seconds >= old_seconds:
                    row["steps"]["speech"] = saved
                    audit["results"].append({"line": i + 1, "kept": False,
                                             "reason": "Candidate voice is not shorter."})
                    continue
                measured[i] *= seconds / old_seconds
                paths[i] = path
                row["text"] = safe[i]
                row["steps"]["translation"].update(
                    output=safe[i], short_version_used=False,
                    timing_retry={**row["steps"]["translation"].get("timing_retry", {}), "kept": True})
                audit["results"].append({"line": i + 1, "kept": True})
            except (j.JobStopped, j.JobCancelled):
                raise
            except Exception as error:
                row["steps"]["speech"] = saved
                audit["results"].append({"line": i + 1, "kept": False,
                                         "reason": type(error).__name__})
        if not paths:
            return
        checked()
        shadow = j.Job(job.id, job.dir, job.input_path, job.target_lang, job.source_lang,
                       None, job.duration, job.minutes, cancelled=job.cancelled, transcript=staged)
        rebuilt = np.zeros(len(track), dtype=np.float32)
        for i, source in enumerate(sources):
            row = shadow.transcript[i]
            row["steps"]["translation"]["independent_fitting_complete"] = True
            path = paths.get(i) or job.dir / row["steps"]["speech"]["length_checks"][-1]["accepted_path"]
            j._place_line(rebuilt, source, row["text"], i, sources, shadow, checked, tts_path=path)
        checked()
        if shadow.dub_cursor_samples >= job.dub_cursor_samples:
            audit["placement_rejected"] = True
            return
        rebuilt = rebuilt[:max(round(job.duration * j.SR), shadow.dub_cursor_samples)]
        with job.segment_lock:
            checked()
            track.resize(len(rebuilt), refcheck=False)
            track[:] = rebuilt
            job.transcript = shadow.transcript
            job.dub_cursor_samples = shadow.dub_cursor_samples
            # Preserve request/review audit, use recomputed final timing counters.
            timing_keys = ("sped_up_lines", "shortened_lines", "shifted_lines", "max_drift_seconds")
            job.dub_stats.update({k: shadow.dub_stats[k] for k in timing_keys})
            audit["after_seconds"] = job.dub_cursor_samples / j.SR
    except j.JobStopped:
        if not job.stop_requested:
            raise
    except j.JobCancelled:
        raise
    except Exception as error:
        checked()
        audit["rebuild_rejection"] = type(error).__name__
