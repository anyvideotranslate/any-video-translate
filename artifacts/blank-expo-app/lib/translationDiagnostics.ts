import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'avt.translation-diagnostics.v1';
type Event = {
  requestId: string; startedAt: string; host: string; path: string; method: string;
  durationMs?: number; status?: number; result?: string; contentType?: string;
  phase?: string; errorCode?: string;
  serverInstanceId?: string; serverStartedAt?: string; workerInstanceId?: string; workerStartedAt?: string;
};
type HeaderSource = { get(name: string): string | null } | Record<string, string> | undefined;
let pending = Promise.resolve();
let cached: Event[] | null = null;
function mutate(update: (events: Event[]) => Event[]) {
  pending = pending.then(async () => {
    if (!cached) {
      try {
        const saved = JSON.parse(await AsyncStorage.getItem(KEY) ?? '[]');
        cached = Array.isArray(saved) ? saved.slice(-100) : [];
      } catch { cached = []; }
    }
    cached = update(cached).slice(-100);
    await AsyncStorage.setItem(KEY, JSON.stringify(cached));
  }).catch(() => { /* Diagnostics must never interrupt translation or billing. */ });
}
function header(headers: HeaderSource, name: string) {
  const value = headers && typeof headers.get === 'function'
    ? headers.get(name) : Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
  return typeof value === 'string' && /^[A-Za-z0-9: .+/_;=-]{1,120}$/.test(value) ? value : undefined;
}
export function beginTranslationRequest(url: string, method = 'GET'): Event | null {
  let parsed: URL;
  try { parsed = new URL(url, 'https://relative-origin.invalid'); } catch { return null; }
  if (!/^\/api(?:\/|$)/.test(parsed.pathname)) return null;
  const event: Event = {
    requestId: Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''),
    startedAt: new Date().toISOString(), host: parsed.host, path: parsed.pathname,
    method: method.toUpperCase(), result: 'waiting',
  };
  mutate(events => [...events, event]);
  return event;
}
export function finishTranslationRequest(event: Event | null, status: number, headers: HeaderSource, body = '') {
  if (!event) return;
  let result = 'non_json_response';
  try { JSON.parse(body); result = 'json_response'; } catch { if (!body) result = 'empty_response'; }
  const completed: Event = {
    ...event, durationMs: Date.now() - Date.parse(event.startedAt), status, result,
    contentType: header(headers, 'content-type'),
    serverInstanceId: header(headers, 'x-avt-server-instance-id'),
    serverStartedAt: header(headers, 'x-avt-server-started-at'),
    workerInstanceId: header(headers, 'x-avt-worker-instance-id'),
    workerStartedAt: header(headers, 'x-avt-worker-started-at'),
  };
  mutate(events => events.map(item => item.requestId === event.requestId ? completed : item));
}
export function failTranslationRequest(event: Event | null, error: unknown, phase?: 'native_download' | 'device_write') {
  if (!event) return;
  // Never store raw error messages: they may contain provider URLs or identity data.
  const name = error instanceof Error && ['AbortError', 'RequestTimeoutError'].includes(error.name) ? error.name : 'network_error';
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  mutate(events => events.map(item => item.requestId === event.requestId
    ? { ...item, result: phase ? (phase === 'device_write' ? 'device_error' : 'download_error') : name,
      phase, errorCode: /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined,
      durationMs: Date.now() - Date.parse(event.startedAt) } : item));
}
export async function translationDiagnosticReport() {
  await pending;
  if (!cached) {
    try { cached = JSON.parse(await AsyncStorage.getItem(KEY) ?? '[]') as Event[]; } catch { cached = []; }
  }
  return JSON.stringify({ build: 18, environment: 'unpublished-test', generatedAt: new Date().toISOString(), requests: cached }, null, 2);
}
