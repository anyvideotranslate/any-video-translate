import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { Link } from "wouter";
import "./home-v2.css";

const DELAYS = ["0s", "-12s", "-9s", "-6s", "-3s"];
const d = (i: number): CSSProperties => ({ animationDelay: DELAYS[i] });
const first = (i: number) => (i === 0 ? "hv2-first" : undefined);

function Speaker({ stroke = "currentColor" }: { stroke?: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 10v4h3.5l4.5 4V6L7.5 10z" /><path d="M16 9.5a3.5 3.5 0 0 1 0 5" /><path d="M18.5 7a7 7 0 0 1 0 10" />
    </svg>
  );
}
function Arrow({ w = 2 }: { w?: number }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14" /><path d="M13 6l6 6-6 6" />
    </svg>
  );
}

const GOOD = ["No subscription", "No ads", "Multi-speaker voices", "Gender detection*"];

function HomeBenefits({ mobile = false }: { mobile?: boolean }) {
  return (
    <ul aria-label="Good to know" className={`hv2-good ${mobile ? "hv2-good-mobile" : "hv2-good-desktop"}`}>
      {GOOD.map((g) => (
        <li key={g}>
          <span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#2E7D5B" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span>
          {g}
        </li>
      ))}
    </ul>
  );
}

export function HomeHero() {
  return (
    <section className="hv2-hero">
      <div className="hv2-wrap hv2-hero-grid">
        <div className="hv2-copy">
          <span className="hv2-badge"><Speaker />Understands 100+ languages</span>
          <h1 className="hv2-h1">Any video. <mark>Your language.</mark> A real voice.</h1>
          <p className="hv2-lead">Upload or share any video and hear it in your language, <b>spoken like a native.</b></p>
          <div className="hv2-ctas">
            <Link href="/translate" className="hv2-primary"><Arrow />Translate a video free</Link>
            <div className="hv2-play" data-testid="homepage-play-soon">
              <img src={`${import.meta.env.BASE_URL}images/google-play-badge-en.png`} alt="Google Play" width={145} height={56} loading="lazy" decoding="async" />
              <span>Coming soon to Google Play</span>
            </div>
          </div>
          <HomeBenefits />
        </div>
        <HomeDemo />
        <HomeBenefits mobile />
      </div>
    </section>
  );
}

const LANGS: { code: string; label: string; tag: string; text: string; lang: string; rtl?: boolean }[] = [
  { code: "en", label: "English", tag: "Original · English", text: "It doesn’t matter how slow you go as long as you don’t stop.", lang: "en" },
  { code: "hi", label: "हिन्दी", tag: "Dubbed · Hindi", text: "इससे फर्क नहीं पड़ता कि आप कितनी धीमी गति से चलते हैं, जब तक आप रुकते नहीं।", lang: "hi" },
  { code: "id", label: "Indonesia", tag: "Dubbed · Indonesian", text: "Tidak masalah seberapa lambat kamu berjalan, selama kamu tidak berhenti.", lang: "id" },
  { code: "yo", label: "Yorùbá", tag: "Dubbed · Yorùbá", text: "Kò ṣe pàtàkì bí ó ṣe ń lọ lọ́ra, pàtàkì ni pé kí ó má dá dúró.", lang: "yo" },
  { code: "ar", label: "العربية", tag: "Dubbed · Arabic", text: "لا يهم مدى بطئك، طالما أنك لا تتوقف.", lang: "ar", rtl: true },
];
const BASE: string | undefined = import.meta.env.BASE_URL;
const clipUrl = (code: string) => (BASE ? `${BASE.replace(/\/?$/, "/")}audio/home-demo/${code}.m4a` : null);
type Status = "idle" | "loading" | "playing" | "error";

function HomeDemo() {
  const [idx, setIdx] = useState(0);
  const [status, setStatus] = useState<Status>("idle");
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const tokenRef = useRef(0);
  const statusRef = useRef<Status>("idle");
  statusRef.current = status;
  const tabsRef = useRef<(HTMLButtonElement | null)[]>([]);
  // Silent visual cycling. Playback pauses it; deliberate choices only
  // postpone it, never leave a persistent stop flag or focus/hover latch.
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const [resumeAt, setResumeAt] = useState(0);
  const resumeAfterPlayback = useCallback(() => {
    setResumeAt(Date.now() + 1500);
    setStatus("idle");
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  const stop = useCallback(() => {
    tokenRef.current++;
    const a = audioRef.current;
    if (a) { a.onplaying = a.onended = a.onerror = a.onwaiting = null; a.pause(); a.removeAttribute("src"); a.load(); }
    audioRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  const play = useCallback((i: number) => {
    stop();
    const code = LANGS[i].code;
    const url = clipUrl(code);
    if (!url) { setStatus("idle"); return; }
    const token = tokenRef.current;
    const a = new Audio();
    a.preload = "auto";
    audioRef.current = a;
    const live = () => token === tokenRef.current;
    a.onplaying = () => { if (live()) setStatus("playing"); };
    a.onwaiting = () => { if (live()) setStatus("loading"); };
    a.onended = () => { if (live()) { audioRef.current = null; resumeAfterPlayback(); } };
    a.onerror = () => {
      if (!live()) return;
      setMissing((m) => ({ ...m, [code]: true }));
      stop();
      resumeAfterPlayback();
    };
    setStatus("loading");
    a.src = url;
    a.play().catch((err: unknown) => {
      if (!live()) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (a.error) return; // handled by onerror
      stop();
      setResumeAt(Date.now() + 1500);
      setStatus("error");
    });
  }, [stop, resumeAfterPlayback]);

  const select = (i: number) => {
    setResumeAt(Date.now() + 5000);
    if (i === idx) return;
    const wasPlaying = statusRef.current === "playing" || statusRef.current === "loading";
    stop();
    setIdx(i);
    setStatus("idle");
    if (wasPlaying && clipUrl(LANGS[i].code) && !missing[LANGS[i].code]) play(i);
  };

  const onKey = (e: KeyboardEvent, i: number) => {
    let n = -1;
    if (e.key === "ArrowRight") n = (i + 1) % LANGS.length;
    else if (e.key === "ArrowLeft") n = (i - 1 + LANGS.length) % LANGS.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = LANGS.length - 1;
    if (n < 0) return;
    e.preventDefault();
    tabsRef.current[n]?.focus();
    select(n);
  };

  const autoOn = !reduced && status !== "playing" && status !== "loading";
  useEffect(() => {
    if (!autoOn) return;
    const delay = resumeAt > Date.now() ? resumeAt - Date.now() : 1800;
    const t = window.setTimeout(() => {
      setResumeAt(0);
      setIdx((n) => (n + 1) % LANGS.length);
    }, delay);
    return () => window.clearTimeout(t);
  }, [autoOn, resumeAt, idx]);

  // Crossfade: keep the outgoing sample in an aria-hidden layer briefly.
  const [prev, setPrev] = useState<number | null>(null);
  const lastIdxRef = useRef(idx);
  useEffect(() => {
    const last = lastIdxRef.current;
    lastIdxRef.current = idx;
    if (last === idx || reduced) { setPrev(null); return; }
    setPrev(last);
    const t = window.setTimeout(() => setPrev(null), 280);
    return () => window.clearTimeout(t);
  }, [idx, reduced]);
  const old = prev !== null && prev !== idx ? LANGS[prev] : null;

  const cur = LANGS[idx];
  const canPlay = !!clipUrl(cur.code) && !missing[cur.code];
  const busy = status === "playing" || status === "loading";
  const btnLabel = status === "loading" ? "Loading…" : status === "playing" ? "Pause" : status === "error" ? "Couldn’t play. Try again" : "Tap to hear it";

  return (
    <div className="hv2-demo" data-auto={autoOn ? "on" : "off"}>
      <div role="tablist" aria-label="Choose a language to hear" className="hv2-chips">
        {LANGS.map((c, i) => (
          <button
            type="button" role="tab" key={c.code} id={`hv2-tab-${c.code}`}
            ref={(el) => { tabsRef.current[i] = el; }}
            data-testid="homepage-language-chip"
            aria-selected={i === idx} aria-controls="hv2-panel" tabIndex={i === idx ? 0 : -1}
            className={i === idx ? "on" : undefined}
            onClick={() => select(i)} onKeyDown={(e) => onKey(e, i)}
          >
            <i /><span lang={c.lang}>{c.label}</span>
          </button>
        ))}
      </div>
      <div data-testid="homepage-demo-card" id="hv2-panel" role="tabpanel" aria-labelledby={`hv2-tab-${cur.code}`} className={"hv2-frame" + (status === "playing" ? " is-playing" : "")}>
        <div className="hv2-screen">
          <svg className="hv2-rings" viewBox="0 0 400 400" aria-hidden="true">
            {[90, 140, 188].map((r, i) => (
              <circle key={r} cx="200" cy="200" r={r} fill="none" stroke="#F4A62A" strokeWidth="2" style={{ animationDelay: `${i * 0.8}s` }} />
            ))}
          </svg>
          <svg className="hv2-person" viewBox="0 0 200 240" aria-hidden="true">
            <path d="M18 240c4-52 40-80 82-80s78 28 82 80z" fill="#3D2763" />
            <rect x="84" y="128" width="32" height="38" rx="12" fill="#C98A5E" />
            <ellipse cx="100" cy="88" rx="46" ry="54" fill="#D9A070" />
            <path d="M54 80c0-34 22-56 48-56s46 20 46 52c-8-14-22-22-40-24-18-2-38 8-54 28z" fill="#24173A" />
            <circle cx="82" cy="90" r="4" fill="#24173A" /><circle cx="118" cy="90" r="4" fill="#24173A" />
            <ellipse className="hv2-mouth" cx="100" cy="116" rx="10" ry="6" fill="#7A3A30" />
          </svg>
          <div className="hv2-top">
            {canPlay && (
              <button type="button" className={"hv2-listen" + (status === "error" ? " err" : "")} data-testid="homepage-demo-play"
                aria-pressed={busy} aria-busy={status === "loading"}
                aria-label={status === "playing" ? `Pause ${cur.tag}` : status === "loading" ? "Loading audio" : `Play ${cur.tag}`}
                onClick={() => { if (busy) { stop(); resumeAfterPlayback(); } else play(idx); }}>
                {status === "playing" ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                ) : status === "loading" ? <span className="hv2-spin" aria-hidden="true" /> : <Speaker />}
                <span>{btnLabel}</span>
              </button>
            )}
          </div>
          <div className="hv2-shade" />
          <div className="hv2-subs">
            {old && (
              <div aria-hidden="true" key={`out-${old.code}`} className={"hv2-sub hv2-sub-out" + (old.code === "en" ? " orig" : "")} dir={old.rtl ? "rtl" : "ltr"}>
                <small dir="ltr">{old.tag}</small>
                <p lang={old.lang}>{old.text}</p>
              </div>
            )}
            <div data-testid="homepage-subtitle" key={cur.code} className={"hv2-sub" + (idx === 0 ? " orig" : "")} dir={cur.rtl ? "rtl" : "ltr"}>
              <small dir="ltr">{cur.tag}</small>
              <p lang={cur.lang}>{cur.text}</p>
            </div>
          </div>
          <span className="hv2-sr" aria-live="polite">{status === "error" ? "Audio could not play." : ""}</span>
        </div>
      </div>
    </div>
  );
}

const VOICES = [
  ["Voices that sound like a native.", "Not a flat, robotic read-out."],
  ["Keeps the emotion.", "Laughter, warmth and excitement come through."],
  ["One voice per person.", "Each speaker keeps their own voice, start to finish."],
  ["Natural rhythm.", "Pauses and emphasis in the right places."],
  ["The original sound stays.", "Music and background play softly underneath."],
];

export function HomeVoices() {
  return (
    <section id="voices" className="hv2-voices">
      <div className="hv2-wrap">
        <h2 className="hv2-eyebrow">WHY IT SOUNDS DIFFERENT</h2>
        <div className="hv2-rot" aria-live="off">
          {VOICES.map(([t, s], i) => (
            <div data-testid="homepage-statement" key={t} className={first(i)} style={d(i)}><strong>{t}</strong><span>{s}</span></div>
          ))}
        </div>
        <div className="hv2-dots" aria-hidden="true">
          {VOICES.map(([t], i) => <i key={t} className={first(i)} style={d(i)} />)}
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  ["Choose a video", "From your phone, files or WhatsApp"],
  ["Pick your language", "Understands 100+ languages"],
  ["Listen", "Watch their faces, not subtitles"],
];

export function HomeSteps() {
  return (
    <section className="hv2-steps">
      <div className="hv2-wrap">
        <div className="hv2-steps-head">
          <h2>Three taps. Then just listen.</h2>
          <Link href="/how-it-works" className="hv2-more">See how it works<Arrow w={1.8} /></Link>
        </div>
        <ol>
          {STEPS.map(([t, s], i) => (
            <li key={t}><span className="hv2-num">{i + 1}</span><span><b>{t}</b><em>{s}</em></span></li>
          ))}
        </ol>
      </div>
    </section>
  );
}
