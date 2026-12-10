"""Audit normal voices; individual windows never authorize shortening."""
import math
from translation_v2_duration import window
from translation_v2_voice import max_tempo


def accepted_seconds(row, path):
    audits = row["steps"]["speech"].get("length_checks", [])
    if not audits or audits[-1]["accepted_path"] != path.name:
        raise RuntimeError("Independent fitting requires the accepted voice duration audit.")
    seconds = audits[-1]["attempts"][-1]["seconds"]
    if not math.isfinite(seconds) or seconds <= 0:
        raise RuntimeError("Independent fitting requires a positive voice duration.")
    return seconds


def fit_line(job, index, source, sources, text, path, note, check, *,
             allow_rewrites=True, resume=False, candidate_provider=None, single_attempt=False):
    # Compatibility arguments are intentionally ignored. All v2 callers must
    # use normal-first scheduling and the global, reviewed shortening pass.
    check()
    row = job.transcript[index]
    seconds = accepted_seconds(row, path)
    available = window(sources, index, job.duration)
    natural_budget = available * max_tempo()
    row["steps"]["translation"]["independent_fitting"] = {
        "available_seconds": available, "natural_budget_seconds": natural_budget,
        "normal_seconds": seconds, "accepted_seconds": seconds,
        "candidate_attempts": 0, "short_version_generated": False,
        "fits_fixed_window": seconds <= natural_budget + 1 / 24000,
        "scheduling": "normal_first_global_allowance"}
    row["steps"]["translation"]["independent_fitting_complete"] = True
    return path, text


def fit_group(job, sources, choices, notes, check, pool):
    """Retained compatibility entry; no pre-placement group may shorten text."""
    check()
    return choices
