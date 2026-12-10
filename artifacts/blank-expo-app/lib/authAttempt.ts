export const AUTH_STEP_TIMEOUT_MS = 20_000;
export const AUTH_TIMEOUT_MESSAGE = "Sign-in didn't finish. Please try again.";

export class AuthInterrupted extends Error {
  constructor(public readonly step: string, public readonly timedOut = false) {
    super(timedOut ? AUTH_TIMEOUT_MESSAGE : 'Sign-in attempt closed.');
  }
}

/** Bound every awaited boundary, and reject results belonging to a closed form. */
export class AuthAttempt {
  private controller = new AbortController();
  constructor(private readonly current: () => boolean = () => true, private readonly timeout = AUTH_STEP_TIMEOUT_MS) {}
  cancel() { this.controller.abort(); }
  async step<T>(name: string, work: () => T | PromiseLike<T>): Promise<T> {
    const signal = this.controller.signal;
    if (signal.aborted || !this.current()) throw new AuthInterrupted(name);
    const deadline = Date.now() + this.timeout;
    const check = () => {
      if (signal.aborted || !this.current()) throw new AuthInterrupted(name);
      // Native timers may pause while Google's browser backgrounds the app.
      if (Date.now() >= deadline) throw new AuthInterrupted(name, true);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => {
          check();
          return work();
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new AuthInterrupted(name, true));
            this.cancel();
          }, this.timeout);
          abort = () => reject(new AuthInterrupted(name));
          signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
      check();
      return result;
    } catch (failure) {
      if (!signal.aborted && this.current() && Date.now() >= deadline) {
        this.cancel();
        throw new AuthInterrupted(name, true);
      }
      if (failure instanceof AuthInterrupted && failure.timedOut) this.cancel();
      throw failure;
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    }
  }
}

/** Only method namespaces are proxied; arrays/status/verification data stay intact. */
export function boundedAuthResource<T extends object>(resource: T, current: () => AuthAttempt | null, label: string): T {
  return new Proxy(resource, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value === 'function') return (...args: unknown[]) => {
        const attempt = current();
        if (!attempt) return Promise.reject(new AuthInterrupted(`${label}.${String(key)}`));
        return attempt.step(`${label}.${String(key)}`, () => value.apply(target, args));
      };
      if (value && typeof value === 'object' && ['mfa', 'verifications', 'resetPasswordEmailCode'].includes(String(key))) {
        return boundedAuthResource(value, current, `${label}.${String(key)}`);
      }
      return value;
    },
  });
}
