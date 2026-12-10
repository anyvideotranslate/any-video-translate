import { useLeaveWarning } from "@/lib/use-leave-warning";
import SubtitleSample from "./SubtitleSample";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Link } from "wouter";
import { useAuth } from "@clerk/react";
import { useApi, readError } from "@/lib/api";
import { friendlyText } from "@/lib/translation-failure";
import { isTrialLimitMessage } from "@/lib/trial-limit";
import { mp4Duration } from "@/lib/mp4-duration";
import { groupLanguages, sourceLanguages, sourceLanguageName } from "@workspace/api-client-react/language-groups";
import { probeTracks, blobReader, mergeTracks, type Tracks } from "@/lib/media-tracks";
import TargetPicker from "./TargetPicker";
import PendingPreparations from "./PendingPreparations";
import TranslateOptions, { type OutputKind } from "./TranslateOptions";
import SubtitleStyleDialog, { loadSubtitleStyle, saveSubtitleStyle, subtitleStyleLabel } from "./SubtitleStyle";
import { languageOptionLabel, englishDisplayName } from "@/lib/language-label";
import { fmtClock, MAX_BYTES, MAX_SEC, type Lang } from "@/lib/jobs";
import { formatSeconds, costSentence, ratePrefix } from "@/lib/billing-format";
import { clientTiming, needsSourceChoice, topSourceCandidates, uploadStageLabel, TranslateFlow, type ExactQuote, type FlowDeps, type FlowSettings, type StagedFile } from "@/lib/translate-flow";

type Opts = FlowSettings & { subtitles_only?: boolean; original_audio_percent?: number };
const ACCEPT = ".mp4,.mov,.mp3,.m4a,.opus,.ogg,.oga,.aac,.wav,.flac,.amr,.aiff,video/mp4,video/quicktime,audio/*";
const OK_EXT = /\.(mp4|mov|mp3|m4a|opus|ogg|oga|aac|wav|mpeg|mpga)$/i;
const TARGET_KEY = "avt.target-lang";

const EXT = (n: string) => (n.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
function unreadable(file: File): string {
  const e = EXT(file.name);
  if (e === "mov") return "Your browser could not open this MOV file. Some iPhone recordings use a format only Safari reads. Export it as MP4 and choose it again.";
  if (e === "opus" || e === "ogg" || e === "oga") return "Your browser could not read this OPUS/OGG voice note. Try another browser such as Chrome or Firefox, or convert it to M4A or MP3.";
  if (e === "mp3" || e === "m4a" || e === "aac" || e === "wav") return "We could not read the length of this audio file. It may be damaged. Try saving it again as MP3 or M4A.";
  return "We could not read this file. It may be damaged or in a format your browser cannot open. MP4 works best.";
}
function readDuration(file: File): Promise<number> {
  if (/\.(mp4|mov|m4a)$/i.test(file.name)) {
    return mp4Duration(file).catch(() => mediaDuration(file));
  }
  return mediaDuration(file);
}
/** Bounded local probe of the picked video's display size (no upload, no server call). */
function readDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (!(file.type.startsWith("video/") || /\.(mp4|mov|webm|mkv)$/i.test(file.name))) return Promise.resolve(null);
  return new Promise((resolve) => {
    const el = document.createElement("video");
    const url = URL.createObjectURL(file);
    let done = false;
    const finish = (v: { width: number; height: number } | null) => { if (done) return; done = true; clearTimeout(t); URL.revokeObjectURL(url); el.removeAttribute("src"); el.load(); resolve(v); };
    const t = setTimeout(() => finish(null), 8000);
    el.preload = "metadata"; el.muted = true;
    el.onloadedmetadata = () => finish(el.videoWidth > 0 && el.videoHeight > 0 ? { width: el.videoWidth, height: el.videoHeight } : null);
    el.onerror = () => finish(null);
    el.src = url;
  });
}
function mediaDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const isVideo = file.type.startsWith("video/") || /\.(mp4|mov)$/i.test(file.name);
    const el = document.createElement(isVideo ? "video" : "audio");
    const url = URL.createObjectURL(file);
    let settled = false;
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); URL.revokeObjectURL(url); el.removeAttribute("src"); el.load(); fn(); };
    const timer = setTimeout(() => finish(() => reject(new Error("timeout"))), 15000);
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      if (el.duration === Infinity) {
        el.ondurationchange = () => { if (Number.isFinite(el.duration)) { const d = el.duration; finish(() => resolve(d)); } };
        el.currentTime = 1e101;
        return;
      }
      const d = el.duration;
      Number.isFinite(d) && d > 0 ? finish(() => resolve(d)) : finish(() => reject(new Error("no duration")));
    };
    el.onerror = () => finish(() => reject(new Error("unreadable")));
    el.src = url;
  });
}

export default function UploadForm({ langs, file, setFile, onStarted, onUploading, credits }: {
  credits?: { available: number; unlimited?: boolean } | null; langs: Lang[]; file: File | null; setFile: (f: File | null) => void;
  onStarted: (jobId: string) => void; onUploading: (b: boolean) => void;
}) {
  const { api, token } = useApi();
  const { userId } = useAuth();
  const [subtitleStyle, setSubtitleStyle] = useState(() => loadSubtitleStyle(userId));
  const [styleOpen, setStyleOpen] = useState(false);
  const [videoGeo, setVideoGeo] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    setVideoGeo(null);
    if (!file) return;
    let live = true;
    void readDimensions(file).then((g) => { if (live) setVideoGeo(g); });
    return () => { live = false; };
  }, [file]);
  useEffect(() => { setSubtitleStyle(loadSubtitleStyle(userId)); setStyleOpen(false); }, [userId]);
  const targets = langs;
  const [target, setTarget] = useState(() => { try { return localStorage.getItem(TARGET_KEY) ?? ""; } catch { return ""; } });
  const modeKey = `avt.audio-mode.${userId ?? "anon"}`;
  const [mode, setModeRaw] = useState<"mute" | "overlay">(() => { try { return localStorage.getItem(modeKey) === "overlay" ? "overlay" : "mute"; } catch { return "mute"; } });
  const setMode = (m: "mute" | "overlay") => { setModeRaw(m); try { localStorage.setItem(modeKey, m); } catch { /* ignore */ } };
  const [subs, setSubs] = useState(false);
  const [kind, setKind] = useState<OutputKind>("dub");
  const [pct, setPct] = useState(0);
  const [source, setSource] = useState("auto");
  const lastDetected = useRef<string | null>(null);
  const [over, setOver] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [multiNote, setMultiNote] = useState(false);
  // Track info is keyed by the File it describes, so a previous file's result can never apply to a new one.
  const [localTracksFor, setLocalTracksFor] = useState<{ f: File; t: Tracks | null } | null>(null);
  const [serverTracksFor, setServerTracksFor] = useState<{ f: File; t: { has_video: boolean; has_audio: boolean } } | null>(null);
  const localTracks = localTracksFor && localTracksFor.f === file ? localTracksFor.t : null;
  const serverTracks = serverTracksFor && serverTracksFor.f === file ? serverTracksFor.t : null;
  const setServerTracks = (t: { has_video: boolean; has_audio: boolean }, f: File | null = fileRef.current) => { if (f) setServerTracksFor({ f, t }); };
  const inputRef = useRef<HTMLInputElement>(null);
  const marks = useRef<Partial<Record<"picked" | "metadata" | "quote" | "uploadStart" | "uploadEnd" | "prepared" | "confirmed", number>>>({});

  const effTarget = targets.some((t) => t.code === target) ? target : targets[0]?.code ?? "";
  const tLang = targets.find((t) => t.code === effTarget);
  const voiceAvailable = !tLang || !!tLang.voiceAvailable;
  // Server flags (staged upload, then exact quote) override the local content probe.
  const tracks = mergeTracks(localTracks, serverTracks);
  const audioOnly = !!tracks && !tracks.hasVideo && tracks.hasAudio;
  const noSpeech = !!tracks && !tracks.hasAudio;
  const audioOnlyRef = useRef(audioOnly); audioOnlyRef.current = audioOnly;
  const subsOnly = !audioOnly && !!tLang && (!voiceAvailable || kind === "subs");
  // Subtitles only keeps the original audio; dub uses the slider level (0 = off).
  const effMode: "mute" | "overlay" = subsOnly ? "overlay" : pct > 0 ? "overlay" : "mute";
  const effPct = subsOnly ? 0 : pct;
  const effSubs = audioOnly ? false : subsOnly ? true : subs;
  void mode; void setMode;

  useEffect(() => {
    let dead = false;
    lastDetected.current = null;
    setDuration(null); setFileErr(null); setLocalTracksFor(null); setServerTracksFor(null);
    marks.current = file ? { picked: performance.now() } : {};
    if (!file) { flow.remove(); return; }
    flow.remove();
    if (file.size > MAX_BYTES) { setFileErr(`This file is ${(file.size / 1048576).toFixed(0)} MB. The limit is 500 MB. Try a smaller or shorter clip.`); return; }
    if (file.size === 0) { setFileErr("This file is empty."); return; }
    if (!OK_EXT.test(file.name) && !/^(video|audio)\//.test(file.type)) { setFileErr("We can only translate MP4, MOV, MP3, M4A, OPUS or OGG files (WhatsApp voice notes work too)."); return; }
    // Cheap checks passed: start the background upload now, while the duration is read locally.
    flow.select(file);
    setChecking(true);
    probeTracks(blobReader(file)).then((t) => { if (!dead) setLocalTracksFor({ f: file, t }); }).catch(() => { /* unknown: server decides */ });
    readDuration(file).then((d) => {
      if (dead) return;
      if (d > MAX_SEC) { flow.remove(); setFileErr(`This one is ${fmtClock(d)} long. We can translate up to 30 minutes at a time. Try a shorter clip.`); }
      else { marks.current.metadata = performance.now(); setDuration(d); }
    }).catch(() => { if (!dead) { flow.remove(); setFileErr(unreadable(file)); } })
      .finally(() => { if (!dead) setChecking(false); });
    return () => { dead = true; };
  }, [file]);

  const dur = duration;
  const strip = <T extends object>(st: T): T => { if (!audioOnlyRef.current) return st; const o = { ...st } as Record<string, unknown>; delete o.subtitles_only; delete o.add_subtitles; return o as T; };
  const settings = { target_lang: effTarget, source_lang: source, add_subtitles: effSubs, audio_mode: effMode, subtitles_only: subsOnly, original_audio_percent: effPct, subtitle_position: subtitleStyle.position, subtitle_size: subtitleStyle.size } as Opts;
  const settingsRef = useRef(settings); settingsRef.current = settings;
  const selKey = `${effTarget}|${source}|${effSubs}|${effMode}|${subsOnly}|${effPct}`;

  const sendForm = (url: string, build: (fd: FormData) => void, signal?: AbortSignal, onProgress?: (p: number) => void) => token().then((bearer) => new Promise<any>((resolve, reject) => {
    if (signal?.aborted) { reject(Object.assign(new Error("Stopped."), { name: "AbortError" })); return; }
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.withCredentials = true;
    if (bearer) x.setRequestHeader("Authorization", `Bearer ${bearer}`);
    x.setRequestHeader("Accept", "application/json");
    x.setRequestHeader("X-Billing-Unit-Version", "2");
    if (onProgress) x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again."));
    x.onabort = () => reject(Object.assign(new Error("Stopped."), { name: "AbortError" }));
    x.onload = async () => {
      if (signal?.aborted) { reject(Object.assign(new Error("Stopped."), { name: "AbortError" })); return; }
      if (x.status >= 200 && x.status < 300) { try { resolve(JSON.parse(x.responseText)); } catch { reject(new Error("Unexpected response from the server.")); } }
      else reject(Object.assign(new Error(await readError(new Response(x.responseText, { status: x.status }))), { status: x.status }));
    };
    const fd = new FormData(); build(fd); x.send(fd);
  }));
  const dropStage = async (id: string) => {
    try {
      const bearer = await token();
      await fetch(`/api/translation/previews/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include", keepalive: true, headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined });
    } catch { /* best effort; the server also expires unused previews */ }
  };
  const fileRef = useRef(file); fileRef.current = file;
  const applyQuoteTracks = (r: unknown) => {
    const q = r as { has_video?: unknown; has_audio?: unknown };
    if (typeof q?.has_video === "boolean" && typeof q?.has_audio === "boolean") setServerTracks({ has_video: q.has_video, has_audio: q.has_audio });
  };
  const depsRef = useRef<FlowDeps | null>(null);
  depsRef.current = {
    stage: (f, pid, signal, onProgress) => {
      marks.current.uploadStart = performance.now();
      return sendForm("/api/translation/previews", (fd) => {
        fd.append("file", f, f.name);
        fd.append("preparation_id", pid);
        fd.append("stage_only", "true");
        fd.append("target_lang", settingsRef.current.target_lang || "en");
        fd.append("source_lang", "auto");
      }, signal, onProgress).then((r) => { marks.current.uploadEnd = performance.now(); const sr = r as StagedFile & { has_video?: unknown; has_audio?: unknown };
        if (typeof sr.has_video === "boolean" && typeof sr.has_audio === "boolean") {
          const st = { has_video: sr.has_video, has_audio: sr.has_audio };
          if (f === fileRef.current) { audioOnlyRef.current = !st.has_video && st.has_audio; setServerTracks(st, f); }
        }
        return r as StagedFile; });
    },
    prepare: (id, st, signal) => api<ExactQuote>(`/api/translation/previews/${encodeURIComponent(id)}/prepare`, { method: "POST", json: strip(st), signal })
      .catch((e: unknown) => {
        // Guard said audio but we had not normalized yet: normalize once and retry prepare only (never a job).
        if (!audioOnlyRef.current && /subtitles aren.t available/i.test(String((e as Error)?.message))) {
          audioOnlyRef.current = true; setServerTracks({ has_video: false, has_audio: true });
          return api<ExactQuote>(`/api/translation/previews/${encodeURIComponent(id)}/prepare`, { method: "POST", json: strip(st), signal });
        }
        throw e;
      }).then((r) => { applyQuoteTracks(r); marks.current.prepared = performance.now(); return r; }),
    requote: (id, st, signal) => api<ExactQuote>(`/api/translation/previews/${encodeURIComponent(id)}/quote`, { method: "POST", json: strip(st), signal }).then((r) => { applyQuoteTracks(r); return r; }),
    drop: (id) => dropStage(id),
    heartbeat: async (id: string) => { await api<unknown>(`/api/translation/previews/${encodeURIComponent(id)}/heartbeat`, { method: "POST" }); },
    startJob: async (id, st, q) => {
      marks.current.confirmed = performance.now();
      const timing = clientTiming(marks.current, { duration_sec: dur, size: file?.size, name: file?.name });
      try { sessionStorage.setItem("avt.client-timing.last", JSON.stringify(timing)); } catch { /* ignore */ }
      const intent = await api<{ upload_id: string }>("/api/translation/upload-intents", { method: "POST" });
      return sendForm("/api/translation/jobs", (fd) => {
        fd.append("preview_id", id);
        fd.append("target_lang", st.target_lang); fd.append("source_lang", st.source_lang);
        if (!audioOnlyRef.current) fd.append("add_subtitles", String(st.add_subtitles));
        if (!audioOnlyRef.current && st.add_subtitles) {
          fd.append("subtitle_position", st.subtitle_position ?? "bottom");
          fd.append("subtitle_size", st.subtitle_size ?? "medium");
        }
        fd.append("audio_mode", st.audio_mode);
        const o = st as Opts;
        if (!audioOnlyRef.current) fd.append("subtitles_only", String(!!o.subtitles_only));
        fd.append("original_audio_percent", String(o.original_audio_percent ?? 0));
        fd.append("confirmed_multiplier", String(q.multiplier ?? 1));
        fd.append("confirmed_minutes", String(q.minutes));
        fd.append("upload_id", intent.upload_id);
        fd.append("client_timing", JSON.stringify(timing));
      });
    },
  } as FlowDeps;
  const [flow] = useState(() => new TranslateFlow({
    stage: (...a) => depsRef.current!.stage(...a), prepare: (...a) => depsRef.current!.prepare(...a),
    requote: (...a) => depsRef.current!.requote(...a), drop: (...a) => depsRef.current!.drop(...a),
    startJob: (...a) => depsRef.current!.startJob(...a),
    heartbeat: (id: string) => (depsRef.current as FlowDeps & { heartbeat?: (id: string) => Promise<void> }).heartbeat?.(id) ?? Promise.resolve(),
  } as FlowDeps));
  const fs = useSyncExternalStore(flow.subscribe, flow.getState);
  useEffect(() => () => flow.dispose(), [flow]);
  // Keep the staged preparation alive while this page is open and visible.
  useEffect(() => {
    const ping = () => { if (document.visibilityState === "visible") void (flow as unknown as { keepAlive?: () => Promise<void> }).keepAlive?.(); };
    const timer = window.setInterval(ping, 60000);
    document.addEventListener("visibilitychange", ping);
    window.addEventListener("focus", ping);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", ping); window.removeEventListener("focus", ping); };
  }, [flow]);
  useEffect(() => { flow.settingsChanged(settingsRef.current); }, [selKey, flow]);
  // Upload finished and settings valid: prepare (language check) automatically. Never starts a job.
  const settingsValid = !!effTarget && duration !== null && !fileErr;
  useEffect(() => { if (settingsValid) flow.autoPrepare(settingsRef.current); }, [fs.upload, fs.phase, settingsValid, selKey, flow]);
  const onStartedRef = useRef(onStarted); onStartedRef.current = onStarted;
  useEffect(() => { if (fs.jobId) { setFile(null); onStartedRef.current(fs.jobId); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [fs.jobId]);

  useEffect(() => {
    if (fs.phase !== "confirm" || !fs.exact || marks.current.quote != null) return;
    const id = requestAnimationFrame(() => { if (marks.current.quote == null) marks.current.quote = performance.now(); });
    return () => cancelAnimationFrame(id);
  }, [fs.phase, fs.exact]);

  const bgUploading = fs.upload === "uploading";
  const processing = fs.phase === "preparing" || fs.phase === "starting";
  const requoting = fs.phase === "requoting";
  const uploading = processing; // settings lock only during explicit processing
  useEffect(() => { onUploading(processing || bgUploading); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [processing, bgUploading]);
  // An idle selection or background language/cost check is not a submitted
  // translation. Only the actual upload/start request needs a leave warning.
  useLeaveWarning(bgUploading || fs.phase === "starting");

  const q = fs.phase === "confirm" ? fs.exact : null;
  const sourceNeeded = needsSourceChoice(q, source);
  const blocked = sourceNeeded || (!q && !fs.err) || !file || !!fileErr || checking || dur === null || processing || requoting || fs.phase === "uncertain" || noSpeech || (audioOnly && !voiceAvailable);
  // Check cost prepares the staged file (detects the language, exact quote). Translate only starts that exact quote.
  const submit = (e: FormEvent) => {
    e.preventDefault(); if (blocked) return;
    if (fs.phase === "confirm" && fs.exact) void flow.confirm(settingsRef.current);
    else void flow.checkCost(settingsRef.current);
  };

  const pickFiles = (list: FileList | null | undefined) => {
    if (processing || !list || list.length === 0) return;
    setMultiNote(list.length > 1);
    setFile(list[0]);
  };
  const label = languageOptionLabel;
  const lab = { fontSize: 15, fontWeight: 600, color: "#6B6274" } as const;
  const cur = q;
  const haveUnlimited = !!(cur?.unlimited ?? credits?.unlimited);
  const have = cur?.available ?? credits?.available ?? null;
  // Cost step: the instant quote (or local balance) already shows the gap. Translate step: the server's recheck.
  const insufficient = !!q && !sourceNeeded && !haveUnlimited && (q.can_translate === false || (have !== null && have < q.minutes));
  const mins = formatSeconds;
  const fromLanguages = sourceLanguages(langs);
  const srcLang = source !== "auto" ? fromLanguages.find((l) => l.code === source) : null;
  // Server multiplier = language BASE rate (dub) or 0.5 (subtitles only). Subtitles on a dub add +0.25 (additive).
  const pairKey = `${effTarget}|${source}`;
  if (q?.detected_language) lastDetected.current = q.detected_language;
  const srcCat = fromLanguages.find((l) => l.code === (source !== "auto" ? source : lastDetected.current));
  const catalogBase = tLang?.voiceProvider === "spitch" ? 4 : srcCat?.voiceProvider === "spitch" ? 2 : 1;
  const baseRef = useRef<{ key: string; base: number } | null>(null);
    if (q && typeof q.multiplier === "number" && q.multiplier > 0 && !subsOnly) baseRef.current = { key: pairKey, base: q.multiplier };
  if (!file) baseRef.current = null;
  const langRate = baseRef.current && baseRef.current.key === pairKey ? baseRef.current.base : catalogBase;
  const effRate = audioOnly ? langRate : subsOnly ? 0.5 : langRate + (effSubs ? 0.25 : 0);
  const localMins = !q && dur !== null ? Math.max(5,Math.ceil(Math.max(5,Math.ceil(dur)) * effRate)) : null;
  const voiceLabel = tLang ? `${englishDisplayName(tLang.name)} voice` : "This voice";
  const rateLine = !subsOnly ? ratePrefix(langRate, voiceLabel).replace(/ · $/, "") : "";
  const explain = subsOnly ? "Subtitles only use half the time" : effSubs ? `Includes ${tLang ? englishDisplayName(tLang.name) : ""} subtitles (+¼)` : "";
  const rateLabel = tLang ? `${englishDisplayName(tLang.name)} ${subsOnly ? "subtitles" : "voice"}${srcLang ? ` from ${englishDisplayName(srcLang.name)}` : ""}${effSubs && !subsOnly ? " with subtitles" : ""}` : "This translation";
  void rateLabel;
  const costLine = cur ? costSentence(cur.minutes, have, dur, haveUnlimited) : localMins !== null ? costSentence(localMins, credits?.available ?? null, dur, !!credits?.unlimited) : "";
  const missingFile = /choose the file again/i.test(prepErrText());
  function prepErrText() { return String(fs.err ?? "") + " " + String(fs.uploadErr ?? ""); }
  if (q?.detected_language) lastDetected.current = q.detected_language;
  if (!file) lastDetected.current = null;
  const det = q?.detected_language ?? lastDetected.current;
  const detectedLabel = (code: string) => sourceLanguageName(code, langs);
  const fromAuto = det ? `${detectedLabel(det)} (detected)` : "Detect automatically";
  const detName = q?.detected_language ? detectedLabel(q.detected_language) : null;
  const prepErr = fs.err;
  const upErr = fs.uploadErr;
  const trialBlocked = isTrialLimitMessage(prepErr) || isTrialLimitMessage(upErr);
  return (
    <form onSubmit={submit} className="avt-split" aria-busy={uploading}>
      <div className="avt-left">
        <div className={"avt-drop" + (over ? " over" : "")}
          onDragOver={(e) => { e.preventDefault(); if (!uploading) setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); pickFiles(e.dataTransfer.files); }}>
          <input id="avt-file" ref={inputRef} type="file" accept={ACCEPT} disabled={processing} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
            onChange={(e) => { pickFiles(e.target.files); e.target.value = ""; }} />
          <label htmlFor="avt-file">
            <span style={{ width: 68, height: 68, borderRadius: 34, background: "#F4A62A", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#24173A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V5" /><path d="M7 10l5-5 5 5" /><path d="M5 20h14" /></svg>
            </span>
            <span style={{ fontSize: 26, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>Drop a video or voice note here</span>
            <span data-testid="choose-file" style={{ display: "inline-flex", alignItems: "center", minHeight: 52, padding: "0 28px", borderRadius: 26, background: "#F4A62A", color: "#24173A", fontSize: 18, fontWeight: 800 }}>Choose a file</span>
            <span style={{ fontSize: 16, color: "rgba(250,246,240,0.72)" }}>MP4, MOV, MP3, M4A, OPUS · up to 30 min</span>
          </label>
        </div>
        {multiNote && <div role="status" className="avt-info" data-testid="multi-file-note">One video at a time for now. We used the first one.</div>}
        {checking && <div role="status" className="avt-muted" style={{ fontSize: 16 }}>Checking the file...</div>}
        {fileErr && <div role="alert" className="avt-alert">{friendlyText(fileErr)}</div>}
        {file && !fileErr && (
          <div style={{ padding: 14, borderRadius: 20, background: "#fff", display: "flex", alignItems: "center", gap: 14 }}>
            <div className="avt-thumb" style={{ width: 56, height: 56 }}>
              <span style={{ width: 28, height: 28, borderRadius: 14, background: "rgba(255,255,255,0.85)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="#24173A" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
              </span>
            </div>
            <span style={{ flexGrow: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 17, fontWeight: 700, overflowWrap: "anywhere" }}>{file.name}</span>
              <span style={{ fontSize: 15, color: "#6B6274" }}>{dur !== null ? `${fmtClock(dur)} · ` : ""}{(file.size / 1048576).toFixed(file.size < 10485760 ? 1 : 0)} MB{dur !== null ? " · ready to translate" : ""}</span>
            </span>
            <button type="button" aria-label="Remove file" disabled={uploading} onClick={() => { flow.remove(); setMultiNote(false); setFile(null); }} style={{ width: 44, height: 44, flexShrink: 0, border: 0, borderRadius: 22, background: "#FAF6F0", color: "#24173A", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>
            </button>
          </div>
        )}
        {(bgUploading || processing) && (
          <div className="avt-card" style={{ borderRadius: 20 }}>
            <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 17 }} aria-live="polite" data-testid="flow-progress">{fs.phase === "starting" ? "Starting translation…" : bgUploading ? uploadStageLabel("uploading", fs.pct) : uploadStageLabel("checking", null)}</div>
            <button type="button" className="avt-linkbtn" onClick={() => flow.cancel()} disabled={fs.phase === "starting"}>Cancel</button>
            {bgUploading && <div className="avt-muted" style={{ fontSize: 14 }} data-upload-stage="uploading">Nothing is charged until you press Translate.</div>}
            <div className="avt-bar" role="progressbar" aria-valuenow={bgUploading ? fs.pct ?? 0 : 100} aria-valuemin={0} aria-valuemax={100} aria-label="Upload progress"><i style={{ width: (bgUploading ? fs.pct ?? 0 : 100) + "%" }} /></div>
          </div>
        )}
        {fs.upload === "staged" && !processing && <div className="avt-muted" style={{ fontSize: 14 }} data-upload-stage="staged">{lastDetected.current || fs.exact ? "Language checked. Nothing charged yet." : "Uploaded. Nothing charged yet."}</div>}
        {(fs.upload === "stopped" || fs.upload === "error") && !processing && file && !fileErr && !trialBlocked && <div className="avt-muted" style={{ fontSize: 14 }}>Upload paused. <button type="button" className="avt-linkbtn" onClick={() => flow.retryUpload()}>Upload again</button></div>}
        {upErr && <div role="alert" className="avt-alert">{friendlyText(upErr)}{missingFile && <> <button type="button" className="avt-linkbtn" data-testid="choose-again-upload" onClick={() => { flow.remove(); setFile(null); inputRef.current?.click(); }}>Please choose the file again</button></>}</div>}
        {(upErr || prepErr) && fs.phase !== "uncertain" && <PendingPreparations api={api} onCancelled={() => {flow.remove();setFile(null);}} />}
      </div>

      <aside className="avt-card" style={{ display: "flex", flexDirection: "column", gap: 20, borderRadius: 28 }}>
        <h2 style={{ margin: 0, fontSize: 24, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>Translation settings</h2>
        <div data-testid="lang-pair" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label className="avt-pair-row" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 18, fontWeight: 700 }}>
            <span style={{ minWidth: 52 }}>From:</span>
            <select id="avt-from" aria-label="Spoken language" data-testid="pair-from" className="avt-select" style={{ flex: 1, minWidth: 0, fontSize: 18, fontWeight: 700, minHeight: 56 }} value={source} disabled={uploading} onChange={(e) => setSource(e.target.value)}>
              <option value="auto">{fromAuto}</option>
              {groupLanguages(fromLanguages).filter(g => g.languages.length).map(g =>
                <optgroup key={g.title} label={g.title}>{g.languages.map(l =>
                  <option key={l.code} value={l.code}>{label(l)}</option>)}</optgroup>)}
            </select>
          </label>
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 18, fontWeight: 700 }}>
            <label htmlFor="avt-target" style={{ minWidth: 52 }}>To:</label>
            <div data-testid="pair-to" style={{ flex: 1, minWidth: 0 }}>
              <TargetPicker id="avt-target" value={effTarget} languages={targets} disabled={uploading || targets.length === 0}
                onChange={(c) => { setTarget(c); try { localStorage.setItem(TARGET_KEY, c); } catch { /* ignore */ } }} />
            </div>
          </div>
        </div>
        <TranslateOptions kind={kind} setKind={setKind} voiceAvailable={voiceAvailable} langName={tLang ? englishDisplayName(tLang.name) : "the target language"}
          alsoSubs={subs} setAlsoSubs={setSubs} pct={pct} setPct={setPct} disabled={uploading} audioOnly={audioOnly} />
        {effSubs && !audioOnly && (
          <div data-testid="subtitle-style-card" style={{ display: "flex", alignItems: "center", gap: 12, padding: 12, borderRadius: 18, border: "1px solid #ECE4D9", background: "#FAF6F0" }}>
            <span style={{ width: 64, flexShrink: 0 }}><SubtitleSample style={subtitleStyle} languageCode={effTarget} geometry={videoGeo} thumbnail
              sampleEndpoint={fs.previewId ? `/api/translation/previews/${encodeURIComponent(fs.previewId)}/subtitle-sample` : undefined} /></span>
            <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 16, fontWeight: 700 }}>Subtitle style</span>
              <span data-testid="subtitle-style-summary" style={{ fontSize: 15, color: "#6B6274" }}>{subtitleStyleLabel(subtitleStyle)}</span>
            </span>
            <button type="button" className="avt-btn" data-testid="subtitle-style" disabled={uploading} onClick={() => setStyleOpen(true)} style={{ flexShrink: 0, minHeight: 44 }}>Change</button>
          </div>
        )}
        {styleOpen && <SubtitleStyleDialog initial={subtitleStyle} languageCode={effTarget} geometry={videoGeo}
          sampleEndpoint={fs.previewId ? `/api/translation/previews/${encodeURIComponent(fs.previewId)}/subtitle-sample` : undefined}
          onCancel={() => setStyleOpen(false)} onApply={(style) => { setSubtitleStyle(style); saveSubtitleStyle(userId, style); setStyleOpen(false); }} />}
        {noSpeech && file && !fileErr && <div role="alert" className="avt-alert" data-testid="no-speech">This video has no speech to translate</div>}
        {(cur || localMins !== null) && !prepErr && !noSpeech && !sourceNeeded && !(audioOnly && !voiceAvailable) && (
          <div role={insufficient ? "alert" : undefined} aria-live={insufficient ? "assertive" : "polite"} data-testid="instant-quote" className="to-price" style={{ padding: "14px 16px", borderRadius: 18, background: "#FCEBCB", color: insufficient ? "#A4161A" : "#24173A", fontSize: 17, fontWeight: 700, lineHeight: 1.5 }}>
            {costLine}
            {rateLine && <span data-testid="rate-line">{rateLine}</span>}
            {explain && <span>{explain}</span>}
            {detName && <span data-testid="detected-source" style={{ fontSize: 15, fontWeight: 500 }}>Detected: {englishDisplayName(detName)} · <button type="button" className="avt-linkbtn" data-testid="not-detected-language" disabled={uploading} onClick={() => document.getElementById("avt-from")?.focus()}>Not {englishDisplayName(detName)}? Choose the correct language</button></span>}
          </div>
        )}
        {sourceNeeded && (
          <div role="alert" className="avt-alert" data-testid="choose-source" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <span><strong>Which language is spoken?</strong> We could not tell for sure. Pick one and we will show the cost.</span>
            <div className="avt-row" style={{ gap: 8, flexWrap: "wrap" }}>
              {topSourceCandidates(q?.source_candidates, fromLanguages.map((l) => l.code)).map((code) => (
                <button key={code} type="button" className="avt-btn" data-testid={`source-candidate-${code}`} disabled={uploading} onClick={() => setSource(code)}>{englishDisplayName(detectedLabel(code))}</button>
              ))}
              <button type="button" className="avt-btn" data-testid="choose-another-source" disabled={uploading} onClick={() => document.getElementById("avt-from")?.focus()}>Choose another</button>
            </div>
          </div>
        )}
        {prepErr ? (
          <div role="alert" className="avt-alert" data-testid="prep-error">{friendlyText(prepErr)}{missingFile ? <> <button type="button" className="avt-linkbtn" data-testid="choose-again" onClick={() => { flow.remove(); setFile(null); inputRef.current?.click(); }}>Please choose the file again</button></> : fs.phase !== "uncertain" && !isTrialLimitMessage(prepErr) && <> <button type="button" className="avt-linkbtn" onClick={() => flow.settingsChanged()}>Try again</button></>}</div>
        ) : fs.phase === "preparing" ? (
          <div role="status" className="avt-muted" style={{ fontSize: 15 }}>{uploadStageLabel("checking", null)}</div>
        ) : null}
        {fs.phase === "uncertain" ? (
          <Link href="/library" data-testid="uncertain-library" className="avt-btn avt-btn-primary" style={{ minHeight: 56, borderRadius: 28, padding: "0 26px" }}>Check your Library</Link>
        ) : insufficient || trialBlocked ? (
          <Link href="/minutes" data-testid="buy-minutes" className="avt-btn avt-btn-primary" style={{ minHeight: 56, borderRadius: 28, padding: "0 26px" }}>Buy minutes</Link>
        ) : (
          <button type="submit" className="avt-btn avt-btn-primary" disabled={blocked} style={{ minHeight: 56, borderRadius: 28, padding: "0 26px" }}>
            {fs.phase === "starting" ? "Starting translation…" : bgUploading ? uploadStageLabel("uploading", fs.pct) : requoting ? "Translate" : fs.phase === "preparing" ? uploadStageLabel("checking", null) : sourceNeeded ? "Choose the spoken language" : !q ? (prepErr ? "Try again" : !file ? "Choose a file" : !effTarget ? "Choose a language" : "Checking language…") : "Translate"}
          </button>
        )}
        <p style={{ margin: 0, fontSize: 14, color: "#6B6274" }}>Deleted automatically 24 hours after it’s finished.</p>
      </aside>
    </form>
  );
}
