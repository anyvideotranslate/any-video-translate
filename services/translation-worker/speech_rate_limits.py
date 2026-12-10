"""Google speech retry policy. Never expose or log raw provider error content."""
import math
from contextlib import contextmanager
import threading
import time
from email.utils import parsedate_to_datetime
from datetime import timezone
from contextvars import ContextVar

JOB_PRIORITY = ContextVar("speech_job_priority", default="free")


class SpeechServiceError(RuntimeError):
    """Safe explanation that can be shown on a failed translation."""


class SpeechRequestGate:
    """Share pacing and provider cooldown across all dubbing threads."""

    def __init__(self, interval=1.0):
        self.interval = interval
        self.lock = threading.Lock()
        self.next_start = 0.0
        self.cooldown_until = 0.0
        self.waiters = []
        self.turns = []

    def defer(self, seconds):
        with self.lock:
            self.cooldown_until = max(self.cooldown_until, time.monotonic() + seconds)

    def wait(self, sleep, check_cancelled, deadline, priority="free"):
        from provider_admission import JOB_KEY, mark_wait, clear_wait
        key = JOB_KEY.get() or str(threading.get_ident())
        ticket = (priority, object(), key)
        with self.lock:
            self.waiters.append(ticket)
            if key not in self.turns:
                self.turns.append(key)
        mark_wait(ticket[1])
        try:
            while True:
                check_cancelled()
                with self.lock:
                    now = time.monotonic()
                    due = max(self.next_start, self.cooldown_until)
                    candidates = [t for t in self.waiters if t[0] == "paid"] or self.waiters
                    self.turns = [k for k in self.turns if any(t[2] == k for t in self.waiters)]
                    next_key = next(k for k in self.turns if any(t[2] == k for t in candidates))
                    first = next(t for t in candidates if t[2] == next_key)
                    eligible = first == ticket
                    if now >= deadline or due >= deadline:
                        if priority != "paid" and first[0] == "paid":
                            raise SpeechServiceError(
                                "Free speech generation is busy while paid translations have priority. "
                                "Please try again later."
                            )
                        raise SpeechServiceError(
                            "Google speech generation is still rate-limited after waiting and retrying. "
                            "Please try again later; this translation did not complete."
                        )
                    if eligible and now >= due:
                        self.next_start = now + self.interval
                        self.turns.remove(key)
                        self.turns.append(key)
                        return
                    delay = min(0.5, max(0.01, due - now), deadline - now)
                # Never hold the lock while sleeping; cancellation remains responsive.
                sleep(delay)
        finally:
            clear_wait(ticket[1])
            with self.lock:
                self.waiters.remove(ticket)


GOOGLE_SPEECH_GATE = SpeechRequestGate(interval=60/160)
# Gemini Flash TTS in all environments. Shared by all job/voice threads,
# including retries and timing rewrites. Other speech models keep their gate.
# Keep the historical exported names for internal callers and regression fixtures.
DEVELOPMENT_GEMINI_GATE = SpeechRequestGate(interval=60/800)
DEVELOPMENT_GEMINI_SLOTS = threading.BoundedSemaphore(40)


@contextmanager
def development_gemini_slot(check, deadline):
    from provider_admission import mark_wait, clear_wait
    ticket = object()
    mark_wait(ticket)
    try:
        while not DEVELOPMENT_GEMINI_SLOTS.acquire(timeout=.1):
            check()
    finally:
        clear_wait(ticket)
    try:
        check()
        yield
    finally:
        DEVELOPMENT_GEMINI_SLOTS.release()
GOOGLE_SPEECH_RETRY_SECONDS = 300
GOOGLE_SPEECH_ATTEMPTS = 8


def _error_details(response):
    try:
        error = response.json().get("error", {})
        details = error.get("details", [])
        return [d for d in details if isinstance(d, dict)] if isinstance(details, list) else []
    except (ValueError, AttributeError, TypeError):
        return []


def quota_cannot_recover_by_waiting(response):
    """Only explicit daily/zero quotas are permanent; generic quota 429s retry."""
    for detail in _error_details(response):
        metadata = detail.get("metadata")
        if isinstance(metadata, dict):
            value = metadata.get("quota_limit_value")
            if str(value).strip() == "0":
                return True
            limit = str(metadata.get("quota_limit", "")).lower()
            if any(marker in limit for marker in ("perday", "per_day", "daily")):
                return True
        violations = detail.get("violations", [])
        if isinstance(violations, list):
            for violation in violations:
                if isinstance(violation, dict):
                    description = str(violation.get("description", "")).lower()
                    if any(marker in description for marker in ("per day", "perday", "daily quota")):
                        return True
    return False


def retry_delay(response, attempt):
    """Honor Retry-After (seconds/date) and Google's structured RetryInfo."""
    delays = [float(min(60, 15 * 2 ** min(attempt, 2)))]
    header = response.headers.get("Retry-After", "")
    try:
        seconds = float(header)
    except ValueError:
        try:
            date = parsedate_to_datetime(header)
            if date.tzinfo is None:
                date = date.replace(tzinfo=timezone.utc)
            seconds = date.timestamp() - time.time()
        except (ValueError, TypeError, OverflowError):
            seconds = 0
    if math.isfinite(seconds) and seconds >= 0:
        delays.append(seconds)
    for detail in _error_details(response):
        if str(detail.get("@type", "")).endswith("/google.rpc.RetryInfo"):
            try:
                seconds = float(str(detail.get("retryDelay", "")).removesuffix("s"))
                if math.isfinite(seconds) and seconds >= 0:
                    delays.append(seconds)
            except ValueError:
                pass
    return max(delays)
