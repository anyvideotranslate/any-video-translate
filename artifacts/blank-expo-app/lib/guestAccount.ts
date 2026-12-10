import { apiBase, messageFromResponse } from './translation';
import { bearerHeaders, type TokenGetter } from './auth';
import { existingGuestToken, clearGuestSessionAfterTransfer } from './guestTrial';

export async function transferGuestAccount(getToken: TokenGetter) {
  const guestToken = await existingGuestToken();
  if (!guestToken) return null; // Crucially, never create a gift during sign-in.
  const response = await fetch(`${apiBase().replace(/\/translation\/?$/, '')}/guest/transfer`, {
    method: 'POST', headers: { ...await bearerHeaders(getToken), 'X-Guest-Token': guestToken },
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.text();
  if (!response.ok) {
    if (response.status === 404) throw new Error('Guest transfer is not available on this backend yet. Your guest minutes and videos have not been discarded.');
    throw new Error(messageFromResponse(body) ?? 'Your guest minutes and videos could not be moved. Please retry.');
  }
  const data = JSON.parse(body);
  if (typeof data.transferred !== 'boolean' || !Number.isSafeInteger(data.seconds) || data.seconds < 0 || typeof data.message !== 'string')
    throw new Error('The guest transfer could not be confirmed.');
  await clearGuestSessionAfterTransfer();
  return data as { transferred: boolean; seconds: number; message: string };
}
