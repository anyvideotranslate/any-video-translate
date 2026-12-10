"""Job-scoped useful-progress deadlines and bounded external operations."""
from contextvars import ContextVar
import logging
import math
import re
import subprocess
import threading
import time
import uuid

CURRENT = ContextVar("processing_deadline", default=None)
log = logging.getLogger("uvicorn.error.translation")


class ProcessingTimeout(TimeoutError):
    pass


class ProcessingBudget:
    def __init__(self, duration, clock=time.monotonic):
        self.duration = max(0., float(duration))
        self.clock = clock
        self.started = self.last_progress = self.step_started = clock()
        self.step = "extracting"
        self.recovery_used = self.recovering = False
        self.seen = {}
        self.lock = threading.RLock()
        self.closed = threading.Event()
        self.failure = None

    def start(self):
        def watch():
            while not self.closed.wait(.5):
                try:
                    self.check()
                except ProcessingTimeout:
                    return
        threading.Thread(target=watch, name="translation-deadline", daemon=True).start()

    def advance(self, key, value):
        with self.lock:
            self.check()
            if value > self.seen.get(key, 0):
                self.seen[key] = value
                self.last_progress = self.clock()
                self.recovering = False

    def stage(self, name):
        with self.lock:
            self.check()
            if self.step != name:
                self.step, self.step_started = name, self.clock()
                self.last_progress = self.clock()
                self.recovering = False

    def step_limit(self):
        if self.step == "subtitle_render":
            # Two duration-scaled encoder attempts, including muxing; ordinary
            # mixing's short limit must not override this export deadline.
            return max(600, self.duration * 12 + 270)
        factor, floor, ceiling = {
            "extracting": (2, 45, 900), "transcribing": (4, 120, 1800),
            "translating": (8, 180, 3600), "dubbing": (8, 180, 3600),
            "mixing": (2, 60, 900), "muxing": (2, 60, 900),
        }.get(self.step, (4, 180, 1800))
        return min(ceiling, max(floor, self.duration * factor + 30))

    def check(self):
        with self.lock:
            now = self.clock()
            idle = now - self.last_progress
            if self.failure:
                raise ProcessingTimeout(self.failure)
            if now - self.started >= min(7200, max(300, self.duration * 16 + 180)):
                self.failure = "Translation exceeded its processing time limit."
            elif now - self.step_started >= self.step_limit():
                self.failure = "Translation step exceeded its processing time limit."
            elif idle >= 120:
                if not self.recovery_used:
                    self.recovery_used = self.recovering = True
                    log.warning("Translation inactive for 120 seconds; one recovery window, maximum 60 seconds")
                if idle >= 180 or not self.recovering:
                    self.failure = "Translation stopped after its bounded inactivity recovery."
            if self.failure:
                raise ProcessingTimeout(self.failure)

    def remaining(self, ceiling):
        self.check()
        with self.lock:
            idle_limit = 180 if not self.recovery_used or self.recovering else 120
            return max(.1, min(float(ceiling),
                self.last_progress + idle_limit - self.clock(),
                self.step_started + self.step_limit() - self.clock(),
                self.started + min(7200, max(300, self.duration * 16 + 180)) - self.clock()))


def timeout(ceiling=30):
    current = CURRENT.get()
    return current.remaining(ceiling) if current else float(ceiling)


def http_timeout(value):
    """Preserve provider-specific shorter limits; never make a call unbounded."""
    import httpx
    current = CURRENT.get()
    ceiling = min(180, max(60, current.duration * .25 + 30)) if current else 60
    limit = timeout(ceiling)
    original = httpx.Timeout(value) if value is not None else httpx.Timeout(limit)
    return httpx.Timeout(**{key: min(limit, val) if val is not None else limit
                           for key, val in original.as_dict().items()})


def ffmpeg(args, check=None):
    """Read actual encoded-media progress, not a timer/heartbeat, while bounding."""
    budget = CURRENT.get()
    key = "media:" + uuid.uuid4().hex
    started = time.monotonic()
    cap = min(1800, max(60, (budget.duration * 3 + 30) if budget else 180))
    with subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-progress", "pipe:1", *map(str, args)],
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            while True:
                if check:
                    check()
                if budget:
                    budget.check()
                if time.monotonic() - started >= cap:
                    raise ProcessingTimeout("Media processing exceeded its time limit.")
                try:
                    output, errors = process.communicate(timeout=.5)
                    break
                except subprocess.TimeoutExpired as pending:
                    if budget and pending.output:
                        values = re.findall(rb"out_time_us=(\d+)", pending.output)
                        if values:
                            budget.advance(key, max(map(int, values)))
            if process.returncode:
                raise RuntimeError(errors.decode(errors="replace")[-2000:])
            if check:
                check()
        except BaseException:
            process.terminate()
            try:
                process.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate(timeout=3)
            raise
