import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { apiBase } from '@/lib/translation';
import { fetchTextWithDeadline } from '@/lib/requestDeadline';
import { transientStatus } from '@/lib/resilientRequest';

export const SERVER_UNREACHABLE = "Can't reach the server. Check your connection and try again.";
export const FILE_EXPIRED = 'This file has expired after 24 hours. Translate it again to download a new copy.';

export function exportHttpError(status: number, body = ''): Error {
  const failure = (message: string) => Object.assign(new Error(message),
    { status, retryable: transientStatus(status) });
  let code: string | undefined;
  let detail: string | undefined;
  try {
    const value = JSON.parse(body);
    code = value?.code ?? value?.detail?.code;
    detail = typeof value?.detail === 'string' ? value.detail : undefined;
  } catch { /* An edge's HTML error cannot establish file expiry. */ }
  if (status === 410 && code === 'translation_expired') return failure(FILE_EXPIRED);
  if (status === 401 || (status === 403 && ['identity_required', 'session_expired'].includes(code ?? '')))
    return failure('Sign in again to download your file.');
  if (status === 404 && code === 'translation_not_found')
    return failure("This file couldn't be found. Refresh your Library and try again.");
  if (status === 404 && (code === 'export_format_unavailable' || detail === 'This subtitle file is not available.'))
    return failure("This download format isn't available for this translation yet.");
  return failure(SERVER_UNREACHABLE);
}

/** Re-resolve the owned job with current authentication on EVERY Download/Share tap.
 * Media endpoints are stable authenticated routes, not cached signed URLs.
 */
export async function freshExportAccess(url: string, getToken: TokenGetter, shouldContinue: () => boolean) {
  const match = url.match(/\/jobs\/([a-f0-9]{32})\/(result|download|subtitles|text)(?:[?#]|$)/i);
  if (!match) throw new Error("This file link isn't valid. Refresh your Library and try again.");
  const check = () => {
    if (!shouldContinue()) throw new Error('Your account changed before the file could be exported.');
  };
  check();
  const headers = await bearerHeaders(getToken);
  check();
  let response;
  try {
    response = await fetchTextWithDeadline(`${apiBase()}/jobs/${match[1]}`, {
      headers: { ...headers, 'Cache-Control': 'no-cache' }, cache: 'no-store',
    }, 30_000, SERVER_UNREACHABLE);
  } catch { check(); throw new Error(SERVER_UNREACHABLE); }
  check();
  if (!response.ok) throw exportHttpError(response.status, response.body);
  let job;
  try { job = JSON.parse(response.body); } catch { throw new Error(SERVER_UNREACHABLE); }
  const serverNow = Date.parse(response.headers.get('date') ?? '') / 1000;
  if (Number.isFinite(serverNow) && typeof job.expires_at === 'number' && job.expires_at <= serverNow)
    throw new Error(FILE_EXPIRED);
  if (job.stage !== 'done') throw new Error('This translation has not finished. Open it in Library and try again.');
  // Do not reuse an old URL origin, query string, token, or previously captured auth header.
  const freshHeaders = await bearerHeaders(getToken);
  check();
  return { url: `${apiBase()}/jobs/${match[1]}/${match[2]}`, headers: freshHeaders, jobId: match[1],
    /** Freshly fetched, owned, unexpired, completed transcript (TXT compatibility fallback). */
    transcript: Array.isArray(job.transcript) ? (job.transcript as unknown[]) : null };
}
