import { beginTranslationRequest, finishTranslationRequest, failTranslationRequest } from '@/lib/translationDiagnostics';
import { retryRequest } from './resilientRequest';

/** Bound both transport and response-body waits. Timing out never replays a request. */
export function withDeadline<T>(work: Promise<T>, milliseconds: number, message: string, cancel?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(message), { name: 'RequestTimeoutError' }));
      try { cancel?.(); } catch { /* Timeout must still settle if native cancellation fails. */ }
    }, milliseconds);
    work.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

async function fetchTextOnce(
  url: string, init: RequestInit = {}, milliseconds = 30_000,
  message = 'The server took too long to reply. Check your connection and try again.',
) {
  const controller = new AbortController();
  const diagnostic = beginTranslationRequest(url, init.method);
  const headers = new Headers(init.headers);
  if (diagnostic) headers.set('X-AVT-Client-Request-ID', diagnostic.requestId);
  const abort = () => controller.abort();
  if (init.signal?.aborted) abort();
  else init.signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = await withDeadline((async () => {
      const response = await fetch(url, { ...init, headers, signal: controller.signal });
      const body = await response.text();
      return {
        status: response.status, ok: response.ok, body, headers: response.headers, url: response.url,
        text: async () => body, json: async () => JSON.parse(body) as unknown,
      };
    })(), milliseconds, message, abort);
    finishTranslationRequest(diagnostic, result.status, result.headers, result.body);
    return result;
  } catch (error) {
    failTranslationRequest(diagnostic, error);
    throw error;
  } finally {
    init.signal?.removeEventListener('abort', abort);
  }
}

export async function fetchTextWithDeadline(
  url: string, init: RequestInit = {}, milliseconds = 30_000,
  message = 'Please try again in a moment.', retrySafe = false,
) {
  return retryRequest(() => fetchTextOnce(url, init, milliseconds, message), {
    safe: retrySafe || ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase()),
    retryNotFound: ['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase()),
    signal: init.signal,
  });
}
