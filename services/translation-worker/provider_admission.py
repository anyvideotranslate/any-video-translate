"""Worker-shared admission: burst translations inside a rolling 80% budget."""
from collections import deque
from contextvars import ContextVar
import threading
import time

JOB_KEY = ContextVar("provider_job_key", default="")
WAITING = {}
_WAIT_LOCK = threading.Lock()


def mark_wait(ticket):
    with _WAIT_LOCK:
        WAITING[ticket] = (JOB_KEY.get(), time.monotonic())


def clear_wait(ticket):
    with _WAIT_LOCK:
        WAITING.pop(ticket, None)


def waiting_seconds(job_id):
    with _WAIT_LOCK:
        starts = [start for key, start in WAITING.values() if key == job_id]
    return max(0., time.monotonic()-min(starts)) if starts else 0.


class OpenAIBudget:
    def __init__(self, tpm=360_000, rpm=4_000, clock=time.monotonic, sleep=time.sleep):
        self.tpm, self.rpm, self.clock, self.sleep = tpm, rpm, clock, sleep
        self.lock = threading.Lock()
        self.events = deque()
        self.waiters = []
        self.turns = deque()

    def admit(self, tokens, check):
        if tokens > self.tpm:
            raise ValueError("One translation request exceeds the shared token budget.")
        ticket = object()
        key = JOB_KEY.get() or str(threading.get_ident())
        with self.lock:
            self.waiters.append((ticket, key))
            if key not in self.turns:
                self.turns.append(key)
        mark_wait(ticket)
        try:
            while True:
                check()
                with self.lock:
                    now = self.clock()
                    while self.events and self.events[0][0] <= now-60:
                        self.events.popleft()
                    self.turns = deque(k for k in self.turns if any(j == k for _, j in self.waiters))
                    first = next(t for t, j in self.waiters if j == self.turns[0])
                    if (first is ticket and len(self.events) < self.rpm
                            and sum(e[1] for e in self.events)+tokens <= self.tpm):
                        event = [now, tokens]
                        self.events.append(event)
                        self.turns.rotate(-1)
                        return event
                self.sleep(.05)
        finally:
            clear_wait(ticket)
            with self.lock:
                self.waiters.remove((ticket, key))

    def reconcile(self, event, tokens):
        # Reconcile only a successful provider usage record. Failed/retried
        # attempts retain their conservative reservation for the full window.
        with self.lock:
            event[1] = max(0, min(event[1], int(tokens)))


OPENAI_BUDGET = OpenAIBudget()
