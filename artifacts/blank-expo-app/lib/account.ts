import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { fetchWithRetry as fetch } from './resilientRequest';
import { apiBase, messageFromResponse } from '@/lib/translation';

export type AccountProfile = {
  userId: string;
  email: string;
  name: string;
  status: string;
};

export class AccountRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'AccountRequestError';
  }
}

function accountEndpoint(): string {
  return apiBase().replace(/\/translation\/?$/, '/account');
}

function parseProfile(value: unknown): AccountProfile {
  if (!value || typeof value !== 'object') {
    throw new Error('The account service returned an unreadable profile.');
  }
  const profile = value as Record<string, unknown>;
  if (typeof profile.userId !== 'string' || typeof profile.email !== 'string' ||
      typeof profile.name !== 'string' ||
      typeof profile.status !== 'string') {
    throw new Error('The account service returned an incomplete profile.');
  }
  return {
    userId: profile.userId,
    email: profile.email,
    name: profile.name,
    status: profile.status,
  };
}

async function responseData(response: Response): Promise<unknown> {
  const body = await response.text();
  if (!response.ok) {
    let serverMessage = messageFromResponse(body);
    if (!serverMessage) {
      try {
        const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
        serverMessage = typeof parsed.error === 'string' ? parsed.error :
          typeof parsed.message === 'string' ? parsed.message : null;
      } catch {
        // Use the status-based message below when the server didn't return JSON.
      }
    }
    if (response.status === 401) {
      throw new AccountRequestError('Your session has expired. Sign in again and retry.', response.status);
    }
    if (response.status === 409) {
      throw new AccountRequestError(serverMessage ?? 'Your account cannot be deleted while translations or minute holds are unfinished. Wait for them to finish, then try again.', response.status);
    }
    throw new AccountRequestError(serverMessage ?? 'Please try again in a moment.', response.status);
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new Error('The account service returned an unreadable response.');
  }
}

export async function getAccount(getToken: TokenGetter): Promise<AccountProfile> {
  const headers = await bearerHeaders(getToken);
  return parseProfile(await responseData(await fetch(accountEndpoint(), { headers })));
}

export async function updateAccountName(getToken: TokenGetter, firstName: string, lastName: string): Promise<AccountProfile> {
  const headers = await bearerHeaders(getToken);
  return parseProfile(await responseData(await fetch(accountEndpoint(), {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ firstName, lastName }),
  })));
}

export async function deleteAccount(getToken: TokenGetter): Promise<void> {
  const headers = await bearerHeaders(getToken);
  const result = await responseData(await fetch(accountEndpoint(), {
    method: 'DELETE',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmation: 'DELETE' }),
  }));
  if (!result || typeof result !== 'object' || (result as Record<string, unknown>).deleted !== true) {
    throw new Error('The account service did not confirm deletion.');
  }
}