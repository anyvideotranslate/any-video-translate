import { trialLimitMessageFromBody } from './trialLimit';
import { unavailableError } from './resilientRequest';
/** Only human-readable API fields are shown; never display raw HTML/proxy pages. */
export function messageFromResponse(body: string, status?: number): string | null {
  if (status && status >= 500) return unavailableError({ status }).message;
  const userMessage = (text: string) => {
    if (/\b(?:GET|POST|PUT|PATCH|DELETE|HTTP|Traceback|Exception)\b|\/api\/|status\s*(?:code)?\s*[:=]?\s*[45]\d\d|\([45]\d\d\)/i.test(text))
      return unavailableError({ status }).message;
    const oldShortage = /^This video needs (\d+) credits?\.\s*You have (\d+) available\.?$/.exec(text.trim());
    return oldShortage ? `Not enough minutes: needs ${oldShortage[1]}, you have ${oldShortage[2]}` : text.replace(/\bcredits\b/gi, 'minutes');
  };
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; error?: unknown };
    const trial = trialLimitMessageFromBody(parsed);
    if (trial) return trial;
    if (typeof parsed?.detail === 'string' && parsed.detail.trim()) return userMessage(parsed.detail);
    if (typeof parsed?.error === 'string' && parsed.error.trim()) return userMessage(parsed.error);
  } catch {
    // Access gates and proxies may return HTML instead of the API's JSON.
  }
  if (status === 401) return 'Sign in again or restore your guest trial to continue.';
  if (status === 402) return 'Not enough minutes for this video. Buy minutes or choose a shorter video.';
  if (status === 429) return 'The translation usage limit has been reached. Please try again later.';
  if (status === 503) return 'Translation is temporarily unavailable. Please try again shortly.';
  return null;
}
