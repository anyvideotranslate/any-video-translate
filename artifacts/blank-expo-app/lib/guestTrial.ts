import * as Application from 'expo-application';
import { fetchWithRetry as fetch } from './resilientRequest';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { apiBase, messageFromResponse } from './translation';
import { useStableTokenGetter, type TokenGetter } from './auth';
import { useAuth } from '@clerk/expo';

type Session = { token: string; expires: number; giftGranted?: boolean; trialTransferred?: boolean };
let preparing: { base: string; promise: Promise<string> } | null = null;
let cached: { base: string; session: Session } | null = null;
const sessionKey = (base: string) => `avt.guest.session.${base.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
const pendingGiftKey = (base: string) => `${sessionKey(base)}.gift`;
export async function existingGuestToken(): Promise<string | null> {
  const base = apiBase().replace(/\/translation\/?$/, '');
  const raw = Platform.OS === 'web' ? await AsyncStorage.getItem(sessionKey(base)) : await SecureStore.getItemAsync(sessionKey(base));
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as Session;
    return !session.trialTransferred && session.expires > Date.now() && session.token.startsWith('avtguest.') ? session.token : null;
  } catch { return null; }
}
export async function consumeGuestGiftNotice(): Promise<boolean> {
  const key = pendingGiftKey(apiBase().replace(/\/translation\/?$/, ''));
  const pending = await AsyncStorage.getItem(key);
  if (pending !== '1') return false;
  await AsyncStorage.removeItem(key);
  return true;
}

export async function clearGuestSessionAfterTransfer(): Promise<void> {
  const base = apiBase().replace(/\/translation\/?$/, '');
  cached = null;
  if (Platform.OS === 'web') await AsyncStorage.removeItem(sessionKey(base));
  else await SecureStore.deleteItemAsync(sessionKey(base));
  await AsyncStorage.removeItem(pendingGiftKey(base));
}

async function deviceId(): Promise<string> {
  if (Platform.OS === 'android') {
    const id = Application.getAndroidId();
    if (!id) throw new Error('This device could not be verified for the free trial.');
    return id;
  }
  // Web preview / other platforms use an installation ID, not an account or
  // fingerprint. Browser storage clearing can reset this; server caps remain.
  const key = 'avt.guest.installation.v1';
  let id = Platform.OS === 'web' ? await AsyncStorage.getItem(key) : await SecureStore.getItemAsync(key);
  if (!id) {
    id = `install:${Crypto.randomUUID()}`;
    if (Platform.OS === 'web') await AsyncStorage.setItem(key, id);
    else await SecureStore.setItemAsync(key, id);
  }
  return id;
}

export async function getGuestToken(refresh = false): Promise<string> {
  const base = apiBase().replace(/\/translation\/?$/, '');
  if (!refresh && cached?.base === base && cached.session.expires > Date.now()) return cached.session.token;
  if (preparing?.base === base) return preparing.promise;
  const promise = (async () => {
    const key = sessionKey(base);
    const raw = Platform.OS === 'web' ? await AsyncStorage.getItem(key) : await SecureStore.getItemAsync(key);
    if (raw && !refresh) {
      try {
        const session = JSON.parse(raw) as Session;
        if (typeof session.token === 'string' && session.token.startsWith('avtguest.') && session.expires > Date.now()) {
          cached = { base, session };
          return session.token;
        }
      } catch { /* Reissue against the same device; this never resets its balance. */ }
    }
    const response = await fetch(`${base}/guest/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: await deviceId(), allowTransferred: true }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(messageFromResponse(body) ?? 'The free trial could not be prepared. Please retry.');
    const data = JSON.parse(body);
    if (typeof data.token !== 'string' || !data.token.startsWith('avtguest.')) {
      throw new Error('The free trial service returned an invalid session.');
    }
    const session: Session = { token: data.token, expires: Date.now() + 29 * 86400000,
      giftGranted: data.giftGranted === true && data.trialTransferred !== true,
      trialTransferred: data.trialTransferred === true };
    if (Platform.OS === 'web') await AsyncStorage.setItem(key, JSON.stringify(session));
    else await SecureStore.setItemAsync(key, JSON.stringify(session));
    if (session.giftGranted) await AsyncStorage.setItem(pendingGiftKey(base), '1');
    if (session.trialTransferred) await AsyncStorage.removeItem(pendingGiftKey(base));
    cached = { base, session };
    return session.token;
  })();
  preparing = { base, promise };
  try { return await promise; }
  finally { if (preparing?.promise === promise) preparing = null; }
}

/** Refresh even a restored token: its trial may have moved since it was saved. */
export async function prepareGuestEntry(): Promise<{ trialTransferred: boolean; gift: boolean }> {
  let token = await getGuestToken();
  const base = apiBase().replace(/\/translation\/?$/, '');
  const response = await fetch(`${base}/guest/credits`, {
    headers: { 'X-Guest-Token': token }, signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('Your minutes could not be checked. Please try again.');
  const data = await response.json();
  if (data.unit_version !== 2 || !Number.isSafeInteger(data.available) || data.available < 0)
    throw new Error('Your minutes could not be checked. Please try again.');
  const trialTransferred = data.trialTransferred === true;
  if (trialTransferred) {
    if (!cached?.session.trialTransferred) token = await getGuestToken(true);
    const session: Session = { token, expires: cached?.session.expires ?? Date.now() + 86400000,
      giftGranted: false, trialTransferred: true };
    if (Platform.OS === 'web') await AsyncStorage.setItem(sessionKey(base), JSON.stringify(session));
    else await SecureStore.setItemAsync(sessionKey(base), JSON.stringify(session));
    cached = { base, session };
    await AsyncStorage.removeItem(pendingGiftKey(base));
  }
  return { trialTransferred, gift: trialTransferred ? false : await consumeGuestGiftNotice() };
}

/** Account-only API calls must retain their original Clerk token getter. */
export function useTranslationTokenGetter(clerkToken: TokenGetter, userId: string | null | undefined): TokenGetter {
  const { isLoaded } = useAuth();
  return useStableTokenGetter(async () => {
    if (!isLoaded) throw new Error('Loading your account. Please wait a moment.');
    return userId ? clerkToken() : getGuestToken();
  });
}
