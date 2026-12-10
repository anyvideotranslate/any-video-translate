"""Content-free, thread-safe phase measurements shared by copied job contexts."""
from contextlib import contextmanager
from contextvars import ContextVar
import threading
import time

CURRENT = ContextVar("translation_metrics", default=None)


class Metrics:
    def __init__(self):
        self.started = time.monotonic()
        self.lock = threading.Lock()
        self.spans = {}
        self.counts = {}

    def observe(self, name, start, end, counter=None):
        with self.lock:
            span = self.spans.setdefault(name, {"first": start, "last": end, "busy": 0, "calls": 0})
            span["first"] = min(span["first"], start)
            span["last"] = max(span["last"], end)
            span["busy"] += max(0, end-start)
            span["calls"] += 1
            if counter:
                self.counts[counter] = self.counts.get(counter, 0)+1

    def snapshot(self):
        with self.lock:
            return {
                "phases": {name: {
                    "elapsed_seconds": round(span["last"]-span["first"], 4),
                    "busy_seconds": round(span["busy"], 4),
                    "calls": span["calls"],
                    "started_seconds": round(span["first"]-self.started, 4),
                    "finished_seconds": round(span["last"]-self.started, 4),
                } for name, span in self.spans.items()},
                "counts": dict(self.counts),
                "note": "Parallel phase windows overlap; busy seconds must not be summed as wall time.",
            }


@contextmanager
def measure(name, counter=None):
    metrics = CURRENT.get()
    started = time.monotonic()
    try:
        yield
    finally:
        if metrics is not None:
            metrics.observe(name, started, time.monotonic(), counter)
