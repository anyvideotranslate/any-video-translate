import * as Application from 'expo-application';
import { fetchWithRetry as fetch } from './resilientRequest';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { useEffect } from 'react';
import { apiBase, messageFromResponse } from '@/lib/translation';
import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { fetchTextWithDeadline } from '@/lib/requestDeadline';

export type CreditsBalance = {
  balance: number;
  reserved: number;
  available: number;
  unlimited: boolean;
  paidBalance: number | null;
  bonusMinutes: number;
  bonusGrants: BonusGrant[];
  financialReady: boolean;
};

export type BonusGrant = { minutes: number; remainingMinutes: number; expiresAt: string | null; message: string };

export async function getWelcomeMinutes(): Promise<number> {
  const response = await fetch(`${creditsEndpoint()}/settings`, {headers:{'X-Billing-Unit-Version':'2'}});
  const body = await response.text();
  if (!response.ok) throw new Error(messageFromResponse(body, response.status) ?? 'Please try again in a moment.');
  let data: { welcomeMinutes?: unknown };
  try { data = JSON.parse(body); } catch { throw new Error('The welcome offer was unreadable.'); }
  const m = data.welcomeMinutes;
  if (typeof m !== 'number' || !Number.isSafeInteger(m) || m < 0) throw new Error('The welcome offer was unavailable.');
  return m;
}

function creditsEndpoint(): string {
  return `${apiBase().replace(/\/translation\/?$/, '')}/credits`;
}

export async function confirmPurchasedMinutes(getToken: TokenGetter): Promise<void> {
  const response=await fetch(`${creditsEndpoint()}/purchase-confirmed`, {
    method:'POST',headers:await bearerHeaders(getToken),
  });
  if (!response.ok) throw new Error('Your purchase completed, but its eligibility check is pending. Refresh Minutes before translating.');
}

async function readResponse(response: Pick<Response, 'ok' | 'status' | 'text'>): Promise<CreditsBalance> {
  const body = await response.text();
  if (!response.ok) {
    throw new Error(messageFromResponse(body, response.status) ?? 'Please try again in a moment.');
  }
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new Error('The minutes service returned an unreadable response.');
  }
  const balance = data.balance;
  if (typeof balance !== 'number' || !Number.isFinite(balance) || balance < 0) {
    throw new Error('The minutes service did not return a valid balance.');
  }
  const reserved = data.reserved;
  const available = data.available;
  if (typeof reserved !== 'number' || !Number.isSafeInteger(reserved) || reserved < 0 ||
      typeof available !== 'number' || !Number.isSafeInteger(available) || available < 0) {
    throw new Error('The minutes service did not return valid reservation details.');
  }
  const paid = data.paidBalance;
  const bonus = data.bonusMinutes;
  if (data.bonusGrants !== undefined && !Array.isArray(data.bonusGrants)) throw new Error('The bonus details were unreadable.');
  const grants: BonusGrant[] = ((data.bonusGrants ?? []) as Record<string, unknown>[]).map(g => {
    if (!g || typeof g.minutes !== 'number' || !Number.isSafeInteger(g.minutes) || g.minutes < 1 ||
        typeof g.remainingMinutes !== 'number' || !Number.isSafeInteger(g.remainingMinutes) ||
        g.remainingMinutes < 0 || g.remainingMinutes > g.minutes ||
        (g.expiresAt !== null && (typeof g.expiresAt !== 'string' || !Number.isFinite(Date.parse(g.expiresAt)))) ||
        typeof g.message !== 'string') {
      throw new Error('The bonus details were unreadable. Try refreshing your minutes.');
    }
    return { minutes: g.minutes, remainingMinutes: g.remainingMinutes, expiresAt: g.expiresAt, message: g.message };
  });
  if ((paid !== undefined && (typeof paid !== 'number' || !Number.isFinite(paid) || paid < 0)) ||
      (bonus !== undefined && (typeof bonus !== 'number' || !Number.isSafeInteger(bonus) || bonus < 0))) {
    throw new Error('The minutes service returned invalid bonus balances.');
  }
  return {
    balance, reserved, available, unlimited: data.unlimited === true, financialReady: data.financialReady === true,
    paidBalance: typeof paid === 'number' && Number.isFinite(paid) ? paid : null,
    bonusMinutes: typeof bonus === 'number' && Number.isFinite(bonus) ? bonus : 0,
    bonusGrants: grants,
  };
}

export async function getCredits(getToken: TokenGetter): Promise<CreditsBalance> {
  const headers = await bearerHeaders(getToken);
  const endpoint = headers['X-Guest-Token']
    ? creditsEndpoint().replace(/\/credits$/, '/guest/credits')
    : creditsEndpoint();
  return readResponse(await fetchTextWithDeadline(endpoint, { headers }));
}

export async function claimStarterCredits(getToken: TokenGetter, deviceId: string): Promise<void> {
  const headers = await bearerHeaders(getToken);
  const response = await fetch(`${creditsEndpoint()}/starter`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId }),
  });
  if (!response.ok && response.status !== 409) {
    const body = await response.text();
    throw new Error(messageFromResponse(body, response.status) ?? 'Please try again in a moment.');
  }
}
/**
 * One starter claim per signed-in account per app session, shared by the header chip,
 * the Translate flow, the cost sheet and the Minutes tab. The server is idempotent; this
 * only avoids parallel requests. Failures are not cached, so every caller can retry, and
 * a failure is always surfaced (never treated as a granted balance).
 */
const starterClaims = new Map<string, Promise<void>>();
export function ensureStarterMinutes(ownerId: string, getToken: TokenGetter): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  const existing = starterClaims.get(ownerId);
  if (existing) return existing;
  const claim = (async () => {
    const deviceId = Application.getAndroidId();
    if (!deviceId) throw new Error('This Android device did not provide an Android ID, so welcome minutes could not be checked.');
    await claimStarterCredits(getToken, deviceId);
  })();
  starterClaims.set(ownerId, claim);
  claim.catch(() => { if (starterClaims.get(ownerId) === claim) starterClaims.delete(ownerId); });
  return claim;
}

export type HistoryStatus = 'Completed' | 'Failed' | 'Cancelled' | 'Refunded';
export type HistoryItem = { date: string; description: string; minutes: number; status: HistoryStatus; reference: string };
export type CreditHistory = { items: HistoryItem[]; purchaseHistoryAvailable: boolean };
const HISTORY_STATUSES: HistoryStatus[] = ['Completed', 'Failed', 'Cancelled', 'Refunded'];

export function parseCreditHistory(data: unknown): CreditHistory {
  const o = data as { items?: unknown; purchaseHistoryAvailable?: unknown } | null;
  if (!o || !Array.isArray(o.items) || typeof o.purchaseHistoryAvailable !== 'boolean') {
    throw new Error('Your minutes history was unreadable.');
  }
  const bad = (o.items as Record<string, unknown>[]).some((i) => !(!!i &&
    typeof i.date === 'string' && typeof i.description === 'string' && typeof i.minutes === 'number' &&
    Number.isFinite(i.minutes) && HISTORY_STATUSES.includes(i.status as HistoryStatus) && typeof i.reference === 'string'));
  if (bad) throw new Error('Your minutes history contained an unreadable record.');
  return { items: o.items as HistoryItem[], purchaseHistoryAvailable: o.purchaseHistoryAvailable };
}

export async function getCreditHistory(getToken: TokenGetter): Promise<CreditHistory> {
  const headers = await bearerHeaders(getToken);
  const response = await fetch(`${creditsEndpoint()}/history`, { headers });
  const body = await response.text();
  if (!response.ok) throw new Error(messageFromResponse(body, response.status) ?? 'Please try again in a moment.');
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw new Error('Your minutes history was unreadable.'); }
  return parseCreditHistory(data);
}

/** Lightweight cross-component signal so every balance display refreshes after a purchase or translation. */
let minutesVersion = 0;
const minutesListeners = new Set<() => void>();
export function notifyMinutesChanged(): void {
  minutesVersion += 1;
  minutesListeners.forEach((l) => l());
}
export function subscribeMinutes(listener: () => void): () => void {
  minutesListeners.add(listener);
  return () => { minutesListeners.delete(listener); };
}
export function getMinutesVersion(): number { return minutesVersion; }

/** Re-read balances when the app returns to the foreground. Reads only; owner-scoped displays ignore other accounts. */
export function useMinutesResumeRefresh(): void {
  useEffect(() => {
    let last: AppStateStatus = AppState.currentState;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && last !== 'active') notifyMinutesChanged();
      last = next;
    });
    const visible = () => {if(document.visibilityState==='visible')notifyMinutesChanged();};
    if (Platform.OS==='web' && typeof window!=='undefined') {
      window.addEventListener('pageshow',notifyMinutesChanged);
      window.addEventListener('popstate',notifyMinutesChanged);
      window.addEventListener('focus',notifyMinutesChanged);
      document.addEventListener('visibilitychange',visible);
    }
    return () => {
      sub.remove();
      if (Platform.OS==='web' && typeof window!=='undefined') {
        window.removeEventListener('pageshow',notifyMinutesChanged);
        window.removeEventListener('popstate',notifyMinutesChanged);
        window.removeEventListener('focus',notifyMinutesChanged);
        document.removeEventListener('visibilitychange',visible);
      }
    };
  }, []);
}
