// Isolated react-native-web fixture: REAL TranslationFailurePanel and REAL useTranslationJob controller, mocked fetch only.
import { createRoot, type Root } from 'react-dom/client';
import { act, useEffect, useState } from 'react';
import { TranslationFailurePanel } from '@/components/TranslationFailurePanel';
import { useTranslationJob } from '@/hooks/useTranslationJob';
import { LibraryQueueCard } from '@/components/library/LibraryQueueCard';
import { chargeLine, failureLabel } from '@/lib/libraryCharge';
import { supportReference } from '@/lib/translationFailure';
import { readyTimeLabel } from '@/lib/library';
import { notifyMinutesChanged, subscribeMinutes, useMinutesResumeRefresh } from '@/lib/credits';
import type { JobStatus, MediaFile } from '@/lib/translation';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
// Load the app's real Anek fonts under the same family names used by constants/translationStyles.
import fReg from '@expo-google-fonts/anek-latin/400Regular/AnekLatin_400Regular.ttf?url';
import fMed from '@expo-google-fonts/anek-latin/500Medium/AnekLatin_500Medium.ttf?url';
import fSemi from '@expo-google-fonts/anek-latin/600SemiBold/AnekLatin_600SemiBold.ttf?url';
import fBold from '@expo-google-fonts/anek-latin/700Bold/AnekLatin_700Bold.ttf?url';
import fDisp from '@/assets/fonts/AnekLatin-SemiExpanded-Bold.ttf?url';
const fontCss = ([['AnekLatin_400Regular', fReg], ['AnekLatin_500Medium', fMed], ['AnekLatin_600SemiBold', fSemi], ['AnekLatin_700Bold', fBold], ['AnekLatin_SemiExpandedBold', fDisp]] as const)
  .map(([n, u]) => `@font-face{font-family:'${n}';src:url('${u}') format('truetype');}`).join('');
document.head.appendChild(Object.assign(document.createElement('style'), { textContent: fontCss }));
const fontsReady = document.fonts.load("16px 'AnekLatin_400Regular'").then(() => Promise.all(['AnekLatin_700Bold', 'AnekLatin_SemiExpandedBold'].map((n) => document.fonts.load(`16px '${n}'`))));

type Req = { method: string; url: string; auth: string | null };
let reqs: Req[] = [];
let handler: (r: Req) => Promise<Response> | Response = () => new Response('{}');
window.fetch = (async (input: RequestInfo, init: RequestInit = {}) => {
  const h = new Headers(init.headers as HeadersInit);
  const r = { method: init.method ?? 'GET', url: String(input), auth: h.get('Authorization') };
  reqs.push(r); return handler(r);
}) as typeof fetch;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 8000) { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error('timeout: ' + what); await sleep(20); } }
const RAW = 'Gemini TTS HTTP 503: {"error":"UNAVAILABLE"} at worker.py:41';
const text = () => document.getElementById('root')!.textContent ?? '';
const press = (label: string) => { const el = [...document.querySelectorAll<HTMLElement>('[role=button]')].find((b) => b.textContent === label); if (!el) throw new Error('no button ' + label); el.click(); return el; };
const buttonEl = (label: string) => [...document.querySelectorAll<HTMLElement>('[role=button]')].find((b) => b.textContent === label);

let root: Root | null = null;
function render(node: React.ReactNode) { if (root) root.unmount(); document.getElementById('root')!.innerHTML = ''; root = createRoot(document.getElementById('root')!); root.render(node); }

// Panel-only host: real panel, local state mirrors the controller's retrying flag.
let panelCalls = { retry: 0, startNew: 0 };
function PanelHost({ status, notice = null, hold = false }: { status: Partial<JobStatus>; notice?: string | null; hold?: boolean }) {
  const [retrying, setRetrying] = useState(false);
  return <TranslationFailurePanel jobId="9f8e7d6c-5b4a" status={status} retrying={retrying} notice={notice}
    onRetry={() => { panelCalls.retry++; if (hold) setRetrying(true); }} onStartNew={() => { panelCalls.startNew++; }} onBack={() => {}} />;
}

// Controller host: real hook, resumes a job that the mocked API reports as failed.
const media: MediaFile = { uri: 'file:///clip.mp4', name: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 1000 };
let ctl: ReturnType<typeof useTranslationJob> | null = null;
function ControllerHost() {
  const job = useTranslationJob('fr', 'mute', true, 'old11111');
  ctl = job;
  useEffect(() => { void job.resumeTranslation(media, 'old11111'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const s = job.screen;
  return <div data-step={s.step} data-job={'jobId' in s ? s.jobId : ''}>{s.step === 'failed'
    ? <TranslationFailurePanel jobId={s.jobId} status={s.status} retrying={job.retrying} notice={job.retryNotice} onRetry={() => { void job.retryFailedJob(); }} onStartNew={() => {}} />
    : <span>{s.step}</span>}</div>;
}
const step = () => document.querySelector('[data-step]')?.getAttribute('data-step');
const failedStatus = (id: string, extra: object = {}) => ({ job_id: id, stage: 'failed', progress: 0.3, transcript: [], error: RAW, ...extra });

const results: Record<string, string> = {};
const ok = (c: unknown, m: string) => { if (!c) throw new Error(m); };
async function scenario(name: string, fn: () => Promise<void>) { try { await fn(); results[name] = 'ok'; } catch (e) { results[name] = String((e as Error).message); } }

const SCREENS = {
  released: async () => { render(<PanelHost status={{ billing_released: true, support_reference: 'AVT-7Q2K9M' }} />); await until(() => /charged/.test(text()), 'panel'); },
  checking: async () => { render(<PanelHost status={{}} />); await until(() => /balance/.test(text()), 'panel'); },
  retryError: async () => { render(<PanelHost status={{ billing_released: true }} notice="We couldn’t confirm whether the retry started. Check your library before trying again." />); await until(() => /confirm whether/.test(text()), 'panel'); },
};
const NOWMS = Date.now();
const noop = () => {};
function cardProps(o: Partial<React.ComponentProps<typeof LibraryQueueCard>>): React.ComponentProps<typeof LibraryQueueCard> {
  return { id: 'x', fileName: 'clip.mp4', languageName: 'French', kind: 'video', statusLabel: '', isResult: false, isFailed: false, isStaged: false, isStopping: false, canRetry: false, onWatch: noop, onRetry: noop, onCancel: noop, onDownload: noop, onShare: noop, ...o } as never;
}
const failedCard = (id: string, name: string, st: object) => cardProps({ id, fileName: name, languageName: 'Yorùbá', chargeText: chargeLine({ minutes: 24, stage: 'failed', ...(st as object) }, 'Yorùbá'), isFailed: true, canRetry: (st as any).media_available !== false, statusLabel: 'x', failureText: failureLabel(st as never), supportRef: supportReference({ job_id: id, ...(st as object) }) });
const CARDS = [
  cardProps({ id: 'yor00001', fileName: 'grandma-story.mp4', languageName: 'Yorùbá', isResult: true, chargeText: chargeLine({ minutes: 24, confirmed_multiplier: 4 }, 'Yorùbá'), readyBadgeText: readyTimeLabel(NOWMS / 1000 + 23.4 * 3600, NOWMS) }),
  cardProps({ id: 'fre00002', fileName: 'lecture-week3.mp4', isResult: true, chargeText: chargeLine({ minutes: 95, confirmed_multiplier: 1 }, 'French'), readyBadgeText: readyTimeLabel(NOWMS / 1000 + 42 * 60, NOWMS) }),
  cardProps({ id: 'prt00007', fileName: 'stopped-early.mp4', languageName: 'Yorùbá', isResult: true, chargeText: chargeLine({ minutes: 24, consumed_minutes: 12, partial: true, confirmed_multiplier: 4 }, 'Yorùbá'), readyBadgeText: readyTimeLabel(NOWMS / 1000 + 20 * 3600, NOWMS) }),
  failedCard('f41ed003', 'wedding-toast.mov', { billing_released: true, confirmed_multiplier: 4 }),
  failedCard('ref00004', 'voice-note.m4a', { billing_refunded: true, consumed_minutes: 0 }),
  failedCard('par00005', 'interview-long.mp4', { billing_refunded: true, consumed_minutes: 40 }),
  failedCard('old00006', 'old-clip.mp4', { billing_checked: false, media_available: false }),
];
Object.assign(SCREENS, {
  library: async () => { render(<div style={{ background: '#FAF6F0', paddingTop: 20 }}>{CARDS.map((c) => <LibraryQueueCard key={String(c.id)} {...c} />)}</div>); await until(() => /grandma/.test(text()), 'cards'); },
  mediaGone: async () => { render(<PanelHost status={{ media_available: false, billing_refunded: true, consumed_minutes: 40 }} />); await until(() => /can’t be tried again/.test(text()), 'gone'); },
});
let resumes = 0;
function ResumeHost() { useMinutesResumeRefresh(); useEffect(() => subscribeMinutes(() => { resumes++; }), []); return null; }
(window as any).__review = SCREENS;

(async () => {
  void act;
  await fontsReady;
  await scenario('panel: exact no-charge copy only when released, reference shown', async () => {
    await SCREENS.released();
    ok(text().includes("We couldn't finish this translation") && text().includes("We couldn't finish this translation. You weren't charged.") && text().includes('AVT-7Q2K9M'), 'copy+ref');
    await SCREENS.checking();
    ok(!/weren[’']t charged/.test(text()) && text().includes('AVT-9F8E7D6C'), 'no promise + fallback ref');
  });
  await scenario('panel: try again disables, double tap fires once; start new fires', async () => {
    panelCalls = { retry: 0, startNew: 0 };
    render(<PanelHost status={{ billing_released: true }} hold />); await until(() => !!buttonEl('Try again'), 'btn');
    press('Try again'); await sleep(50);
    const busy = buttonEl('Starting again…');
    ok(busy && busy.getAttribute('aria-disabled') === 'true', 'disabled while busy');
    busy!.click(); busy!.click(); await sleep(50);
    ok(panelCalls.retry === 1, 'one retry call, got ' + panelCalls.retry);
    render(<PanelHost status={{}} />); await until(() => !!buttonEl('Start a new one'), 'btn');
    press('Start a new one'); await sleep(30);
    ok(panelCalls.startNew === 1, 'start new');
  });
  await scenario('controller: failed status -> panel, raw error hidden, retry POSTs once and polls new job', async () => {
    let release: () => void = () => {};
    handler = (r) => {
      if (r.method === 'POST') return new Promise<Response>((res) => { release = () => res(json({ job_id: 'new22222', stage: 'queued', progress: 0, transcript: [] })); });
      if (r.url.endsWith('/jobs/new22222')) return json({ job_id: 'new22222', stage: 'translating', progress: 0.2, transcript: [] });
      return json(failedStatus('old11111', { billing_released: true }));
    };
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'failed', 'failed step');
    ok(!/Gemini|503|worker\.py/.test(text()) && /weren[’']t charged/.test(text()), 'friendly');
    press('Try again'); await sleep(30);
    void ctl!.retryFailedJob(); void ctl!.retryFailedJob();
    buttonEl('Starting again…')?.click();
    await sleep(80);
    const posts = reqs.filter((r) => r.method === 'POST');
    ok(posts.length === 1 && posts[0].url === '/api/translation/jobs/old11111/retry' && posts[0].auth === 'Bearer fixture-token', 'single authed POST: ' + JSON.stringify(posts));
    release();
    await until(() => reqs.some((r) => r.method === 'GET' && r.url.endsWith('/jobs/new22222')), 'polls new job');
    ok(step() === 'progress' && document.querySelector('[data-step]')?.getAttribute('data-job') === 'new22222', 'progress on new job');
    ok(!reqs.some((r) => /upload|previews/.test(r.url)), 'no reupload');
  });
  await scenario('controller: ambiguous network failure is friendly and never auto-repeats', async () => {
    handler = (r) => r.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : json(failedStatus('old11111'));
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'failed', 'failed step');
    ok(/checking your balance/.test(text()), 'no promise without release');
    press('Try again');
    await until(() => /confirm whether the retry started/.test(text()), 'uncertain note');
    await sleep(4500);
    ok(reqs.filter((r) => r.method === 'POST').length === 1, 'no repeat POST');
    ok(!/Failed to fetch/.test(text()) && step() === 'failed' && buttonEl('Try again')?.getAttribute('aria-disabled') !== 'true', 're-enabled, user-triggered only');
  });
  await scenario('controller: 4xx with technical body stays friendly', async () => {
    handler = (r) => r.method === 'POST' ? json({ error: 'Sarvam quota exceeded (HTTP 401)' }, 400) : json(failedStatus('old11111'));
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'failed', 'failed step');
    press('Try again');
    await until(() => /restart this translation/.test(text()), 'friendly');
    ok(!/Sarvam|quota/.test(text()), 'no raw');
  });
  await scenario('controller: billing race failed/checked=false -> checked/released flips panel, no restart', async () => {
    let n = 0;
    handler = (r) => { if (r.method !== 'GET') return json({}, 500); n++; return json(failedStatus('old11111', n < 2 ? { billing_checked: false } : { billing_checked: true, billing_released: true })); };
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'failed', 'failed step');
    ok(/checking your balance/.test(text()) && !/weren[’']t charged/.test(text()), 'pending copy first');
    await until(() => /You weren[’']t charged/.test(text()), 'flips', 9000);
    const gets = reqs.length; await sleep(4500);
    ok(reqs.length === gets, 'stops polling once checked');
    ok(reqs.every((r) => r.method === 'GET' && r.url === '/api/translation/jobs/old11111'), 'status reads only, no DELETE/retry/upload');
    ok(step() === 'failed', 'still failed panel');
  });
  await scenario('controller: legacy failed without billing_checked stops polling', async () => {
    handler = () => json(failedStatus('old11111'));
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'failed', 'failed step');
    const gets = reqs.length; await sleep(4500);
    ok(reqs.length === gets, 'no extra polling');
  });
  await scenario('library cards: 0:24 · Yorùbá 4×, 1x hides rate, authoritative labels, references, retention', async () => {
    await (SCREENS as any).library();
    const t = text();
    const charges = [...document.querySelectorAll('[data-testid^=charge-]')].map((e) => e.textContent);
    ok(JSON.stringify(charges) === JSON.stringify(['0:24 · Yorùbá 4×', '1:35', '0:12 · Yorùbá 4×', '0:00 · Yorùbá 4×', '0:00', '0:40']), 'charges ' + JSON.stringify(charges));
    for (const l of ['Didn’t finish · not charged', 'Didn’t finish · refunded', 'Didn’t finish · partly refunded', 'Didn’t finish · checking balance']) ok(t.includes(l), l);
    ok(t.includes('Ready · Deleted in 23 h') && t.includes('Ready · Deleted in 42 min'), 'retention');
    ok(t.includes('AVT-F41ED003') && t.includes('AVT-OLD00006') && !/Removed|Expired/.test(t), 'refs; never Removed');
  });
  await scenario('media gone: Try again disabled and inert, Start new works, partly refunded copy', async () => {
    panelCalls = { retry: 0, startNew: 0 };
    await (SCREENS as any).mediaGone();
    const tryBtn = buttonEl('Try again')!;
    ok(tryBtn.getAttribute('aria-disabled') === 'true', 'disabled');
    tryBtn.click(); tryBtn.click(); press('Start a new one'); await sleep(40);
    ok(panelCalls.retry === 0 && panelCalls.startNew === 1, 'calls ' + JSON.stringify(panelCalls));
    ok(text().includes("We couldn't finish this translation. Unused minutes in this translation refunded.") && !/weren[’']t charged/.test(text()), 'copy');
  });
  await scenario('controller: failed job with media_available=false never POSTs retry', async () => {
    handler = () => json(failedStatus('old11111', { media_available: false, billing_checked: true, billing_released: true }));
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'failed', 'failed');
    await ctl!.retryFailedJob(); buttonEl('Try again')!.click(); await sleep(60);
    ok(!reqs.some((r) => r.method === 'POST'), 'no POST');
  });
  await scenario('balance: app resume (AppState active) and terminal events notify every display', async () => {
    resumes = 0; render(<ResumeHost />); await sleep(30);
    let vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
    vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); await sleep(20);
    vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); await sleep(20);
    // RN-web's AppState shim and the browser visibility listener both observe
    // this event. Safe balance reads may be coalesced or independently notified.
    ok(resumes >= 1, 'resume refresh received, got ' + resumes);
    const beforeEvent = resumes;
    notifyMinutesChanged(); ok(resumes === beforeEvent + 1, 'explicit event notifies once');
  });
  await scenario('controller: terminal server charge fields reach the result screen (ledger over quote)', async () => {
    handler = () => json({ job_id: 'old11111', stage: 'done', progress: 1, transcript: [], expires_at: Date.now() / 1000 + 86000, consumed_minutes: 12, partial: true, confirmed_multiplier: 4 });
    reqs = []; render(<ControllerHost />);
    await until(() => step() === 'result', 'result');
    const sc = ctl!.screen as { step: string; status?: JobStatus | null };
    ok(sc.status?.consumed_minutes === 12 && sc.status?.confirmed_multiplier === 4, 'merged ' + JSON.stringify(sc.status));
    ok(chargeLine({ ...sc.status!, minutes: 24, stage: 'done' }, 'Yorùbá') === '0:12 · Yorùbá 4×', 'line from server');
  });
  (root as Root | null)?.unmount();
  document.getElementById('out')!.textContent = 'RESULTS ' + JSON.stringify(results);
})();
