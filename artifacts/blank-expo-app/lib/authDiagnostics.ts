import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { apiBase } from './translation';

export type AuthStep = 'browser_open' | 'return_to_app' | 'session_activation';
type RecordData = {
  reference: string; step: AuthStep; clerkCodes: string[]; oauthStatus: string;
  appVersion: string; buildNumber: string;
};
const KEY = 'avt.native-auth-diagnostics.v1';
let serial: Promise<unknown> = Promise.resolve();
export function authErrorCodes(error: unknown): string[] {
  if (!error || typeof error !== 'object') return ['unknown_error'];
  const d = error as { code?: unknown; errors?: unknown; stepName?: unknown };
  // Method names only, never request arguments or resource identifiers.
  const stepCode = typeof d.stepName === 'string' && /^[a-zA-Z_.]{1,48}$/.test(d.stepName)
    ? `sign_in_step_${d.stepName.replaceAll('.', '_').toLowerCase()}` : null;
  const codes = [d.code, stepCode, ...(Array.isArray(d.errors) ? d.errors.map(e => e && typeof e === 'object' ? (e as { code?: unknown }).code : null) : [])];
  return codes.filter((c): c is string => typeof c === 'string' &&
    /^(?:(?:form|oauth|strategy|session|sign_in|sign_up|external_account|api|network|unknown|redirect|native|verification|access|resource|client|not|too|captcha|rate|browser)_[a-z0-9_]{1,70}|ERR_[A-Z0-9_]{1,70})$/.test(c)).slice(0, 6);
}
export async function readAuthDiagnostics(): Promise<RecordData[]> {
  try {
    const records = JSON.parse(await AsyncStorage.getItem(KEY) ?? '[]');
    return Array.isArray(records) ? records.slice(-20) : [];
  } catch { return []; }
}
export async function flushAuthDiagnostics() {
  const records = await readAuthDiagnostics();
  for (const record of records) {
    try {
      const response = await fetch(`${apiBase().replace(/\/translation\/?$/, '')}/auth-diagnostics`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record), signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) break; // Retain locally if the unpublished API is unavailable.
    } catch { break; }
  }
}
export function newAuthReference() {
  return `AVT-${Crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}
export async function recordAuthFailure(step: AuthStep, oauthStatus: string, error: unknown, reference = newAuthReference()): Promise<string> {
  const codes = authErrorCodes(error);
  const data: RecordData = {
    reference, step, clerkCodes: codes.length ? codes : ['unknown_error'],
    oauthStatus: ['not_started', 'unknown', 'success', 'cancel', 'dismiss', 'error', 'locked', 'opened'].includes(oauthStatus) ? oauthStatus : 'unknown',
    appVersion: Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? '1.0.3',
    buildNumber: Application.nativeBuildVersion ?? String(Constants.expoConfig?.android?.versionCode ?? 10),
  };
  const save = serial.catch(() => {}).then(async () => {
    const records = await readAuthDiagnostics();
    await AsyncStorage.setItem(KEY, JSON.stringify([...records, data].slice(-20)));
  });
  serial = save;
  try { await save; } catch { /* Reference remains visible; safe fields only in runtime log. */ }
  console.warn('Native Google sign-in diagnostic', JSON.stringify(data));
  void flushAuthDiagnostics();
  return reference;
}
