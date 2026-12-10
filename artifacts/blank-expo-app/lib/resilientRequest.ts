/** Retry reads and explicitly idempotent price checks only, never job submissions. */
export const RETRY_MESSAGE = "Can't reach the server right now. Trying again…";
export const UNAVAILABLE_MESSAGE = 'Please try again in a moment.';
const listeners = new Set<() => void>();
let retrying = 0;
export const subscribeNetwork = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const networkMessage = () => retrying > 0 ? RETRY_MESSAGE : null;
const changed = () => listeners.forEach(listener => listener());
export const transientStatus = (status: number) => [408, 425, 429, 500, 502, 503, 504].includes(status);

export function unavailableError(details: { status?: number; endpoint?: string; cause?: unknown } = {}) {
  const reference = `AVT-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
  // Do not log response bodies, headers or tokens.
  console.warn('Server request unavailable', { reference, status: details.status, endpoint: details.endpoint });
  return Object.assign(new Error(`${UNAVAILABLE_MESSAGE} Reference: ${reference}`),
    { reference, status: details.status });
}

export async function retryRequest<T extends { status: number }>(
  operation: () => Promise<T>,
  { safe = true, retryNotFound = false, quiet = false, signal, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) }:
  { safe?: boolean; retryNotFound?: boolean; quiet?: boolean; signal?: AbortSignal | null; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  let announced = false;
  const count = safe ? 3 : 1;
  try {
    for (let attempt = 0; attempt < count; attempt++) {
      if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { name: 'AbortError' });
      try {
        const result = await operation();
        if (!safe || !(transientStatus(result.status) || (retryNotFound && result.status === 404)) || attempt === count - 1) return result;
        // Free a failed streaming response before retrying.
        const body = (result as { body?: unknown }).body;
        if (body && typeof body === 'object' && 'cancel' in body && typeof body.cancel === 'function')
          void body.cancel().catch(() => {});
      } catch (error) {
        if (error && typeof error === 'object' && 'retryable' in error && error.retryable === false) throw error;
        if (signal?.aborted || (error as Error)?.name === 'AbortError') throw error;
        if (!safe || attempt === count - 1) {
          if (error && typeof error === 'object' && 'retryable' in error) throw error;
          throw unavailableError({ cause: error });
        }
      }
      if (!quiet && !announced) { announced = true; retrying++; changed(); }
      await sleep(600 * (attempt + 1));
    }
    throw unavailableError();
  } finally {
    if (announced) { retrying--; changed(); }
  }
}

/** Drop-in fetch; mutating requests are single-attempt unless explicitly opted in. */
export async function fetchWithRetry(url: string, init: RequestInit & { quiet?: boolean } = {}) {
  const { quiet, ...requestInit } = init;
  const safe = ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase());
  return retryRequest(async () => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (init.signal?.aborted) abort();
    else init.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 20_000);
    try { return await globalThis.fetch(url, { ...requestInit, signal: controller.signal }); }
    catch (error) {
      if (controller.signal.aborted && !init.signal?.aborted)
        throw Object.assign(new Error('Timed out.'), { name: 'RequestTimeoutError' });
      throw error;
    } finally { clearTimeout(timer); init.signal?.removeEventListener('abort', abort); }
  }, { safe, retryNotFound: safe, quiet, signal: init.signal });
}
