import { useEffect, useMemo, useRef, useState } from "react";
import { progressHighWater } from "@workspace/api-client-react/translation-progress";
import { Link, useLocation, useParams } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@clerk/react";
import AuthGate, { AppShell } from "@/components/translate/AuthGate";
import MediaPlayer, { type Kind, type Pending } from "@/components/translate/MediaPlayer";
import WrongLanguage from "@/components/translate/WrongLanguage";
import StopTranslation from "@/components/translate/StopTranslation";
import { partialCreditSummary, setActiveId, stoppedResultLabel } from "@/lib/jobs";
import TranslationFailure from "@/components/translate/TranslationFailure";
import { billingPending, friendlyText } from "@/lib/translation-failure";
import { useLeaveWarning, useNoPullToRefresh } from "@/lib/use-leave-warning";
import DownloadMenu, { Icon, downloadMediaBlob, renderSubtitledVideo, useDesktopBrowser, type DlOption } from "@/components/translate/ResultDownload";
import SubtitleStyleDialog, { loadSubtitleStyle, saveSubtitleStyle, subtitleStyleLabel, type SubtitleStyleValue } from "@/components/translate/SubtitleStyle";
import Modal from "@/components/translate/Modal";
import { useNow } from "@/components/translate/JobCard";
import { useLanguages } from "@/components/translate/useLibrary";
import { useJobCompletion } from "@/components/translate/useJobCompletion";
import { ApiError, useApi } from "@/lib/api";
import { translatedText } from "@/lib/translated-text";
import { baseName, chunkProgress, estimate, fmtClock, fmtLeft, isExpired, isTerminal, langName, pct, stageLabel, type Job } from "@/lib/jobs";

type Fb = { rating: string; reason: string | null; comment: string | null };
const REASONS: [string, string][] = [["wrong_words", "Wrong words"], ["voice_sounds_off", "Voice sounds off"], ["wrong_language", "Wrong language"], ["out_of_sync", "Out of sync"], ["other", "Other"]];
const svg = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const iconBtn = { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 44, height: 44, padding: 0 } as const;

function Inner({ id }: { id: string }) {
  const { api } = useApi();
  const { userId } = useAuth();
  const qc = useQueryClient();
  const [, nav] = useLocation();
  const langs = useLanguages();
  const videoRef = useRef<HTMLMediaElement | null>(null);
  const [time, setTime] = useState(0);
  const [wrong, setWrong] = useState(false);
  const [del, setDel] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<{ text: string; id: number } | null>(null);
  const downloadSerial = useRef(0);
  useEffect(() => {
    if (!downloadNotice) return;
    const timer = setTimeout(() => setDownloadNotice(null), 2000);
    return () => clearTimeout(timer);
  }, [downloadNotice]);
  useEffect(() => { setDownloadNotice(null); setNote(null); }, [id, userId]);
  const [busy, setBusy] = useState<string | null>(null);
  const [choices, setChoices] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const [comment, setComment] = useState("");
  const now = useNow(1000);
  const [kind, setKind] = useState<Kind>("result");
  const [captionsPref, setCaptionsPref] = useState<boolean | null>(null);
  const pending = useRef<Pending>(null);
  const switchTo = (k: Kind) => {
    if (k === kind) return;
    const v = videoRef.current;
    if (v) pending.current = { t: v.currentTime, paused: v.paused };
    setKind(k);
  };

  const q = useQuery({
    queryKey: ["web-job", userId, id],
    queryFn: () => api<{ job: Job }>(`/api/web/jobs/${id}`).then((r) => r.job),
    refetchInterval: (s) => (s.state.data && isTerminal(s.state.data.stage) && !billingPending(s.state.data) ? false : 3000),
  });
  const job = q.data;
  const progressRef = useRef({ key: "", value: 0 });
  progressRef.current = progressHighWater(progressRef.current, `${userId}:${id}`, job);
  const overall = progressRef.current.value;
  useLeaveWarning(!!job && !isTerminal(job.stage));
  useNoPullToRefresh();
  useJobCompletion(job);
  const ready = job?.stage === "done" && !isExpired(job, now);

  const watchedSent = useRef<string | null>(null);
  const markWatched = useMutation({ mutationFn: () => api(`/api/web/jobs/${id}/watched`, { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["library"] }) });
  const markRef = useRef(markWatched.mutate);
  markRef.current = markWatched.mutate;
  useEffect(() => {
    if (ready && job && !job.watched && watchedSent.current !== id) { watchedSent.current = id; markRef.current(); }
  }, [ready, job, id]);

  const [saved, setSaved] = useState<Fb | null>(null);
  const rate = useMutation({
    mutationFn: async (body: { rating: "good" | "needs_work"; reason?: string; comment?: string }) => {
      const response = await api<{ saved: boolean; feedback: Fb | null }>(`/api/web/jobs/${id}/rating`, { method: "POST", json: body });
      if (!response.saved || !response.feedback) throw new Error("Your feedback could not be saved. Please try again.");
      return response.feedback;
    },
    onSuccess: (feedback) => { setSaved(feedback); setChoices(false); setOtherOpen(false); setComment(""); },
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/translation/jobs/${id}`, { method: "DELETE" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["library"] }); setDel(false); nav("/library"); },
  });

  const tr = job?.transcript ?? [];
  const active = useMemo(() => {
    let a = -1;
    tr.forEach((l, i) => { if (time >= l.start) a = i; });
    return a;
  }, [tr, time]);
  // Playback updates highlighting only; the viewer controls all scrolling.

  const hasSubs = !!job && (job.add_subtitles === true || job.subtitles_only === true);
  // Captions default ON for every job with subtitles; the viewer can still switch them off.
  const captionsOn = hasSubs && (captionsPref ?? true);
  const stem = job ? `${baseName(job.filename)}-${job.target_lang}` : "video";
  const userRef = useRef(userId); userRef.current = userId;
  const saveKind = async (kindName: "download" | "subtitles" | "text", name: string, type: string) => {
    setBusy(kindName); setNote(null); setDownloadNotice(null);
    const what = kindName === "text" ? "the text file" : kindName === "subtitles" ? "the subtitle file" : "the video with subtitles";
    const owner = userId;
    const sameOwner = () => userRef.current === owner;
    let stage: "link" | "file" = "link";
    try {
      let blob: Blob;
      try {
        const m = await api<{ url: string }>(`/api/web/jobs/${id}/media-url?kind=${kindName}`);
        stage = "file";
        blob = new Blob([await downloadMediaBlob(m.url)], { type });
      } catch (e) {
        // TXT compatibility: only a 404 for the text file falls back to fresh, owned, completed, unexpired metadata.
        if (kindName !== "text" || !(e instanceof ApiError) || e.status !== 404) throw e;
        stage = "file";
        const fresh = await api<{ job: Job }>(`/api/web/jobs/${id}`).then((r) => r.job);
        if (!sameOwner()) throw new Error("Your account changed before the file could be downloaded.");
        if (!fresh || fresh.stage !== "done") throw new Error("This translation has not finished yet.");
        if (isExpired(fresh)) throw new Error("This file has expired after 24 hours.");
        const text = translatedText(fresh.transcript);
        if (!text.trim()) throw new Error("No translated text is available for this translation.");
        blob = new Blob([text], { type: "text/plain; charset=utf-8" });
      }
      if (!sameOwner()) throw new Error("Your account changed before the file could be downloaded.");
      const u = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 10000);
      setDownloadNotice({text: "Download started", id: ++downloadSerial.current});
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null;
      const reason = status === 401 || status === 403 ? "Sign in again and retry." : status === 410 ? "This file has expired after 24 hours." : status === 404 ? "It isn't available for this translation." : e instanceof Error && !/^Could not|^Request failed|^Download failed/.test(e.message) ? e.message : "Check your connection and retry.";
      setNote(`${stage === "link" ? "Could not load the download link" : `Could not download ${what}`}. ${reason}`);
    } finally { setBusy(null); }
  };
  const fileName = job?.download_name ?? (job ? `${baseName(job.filename)} (${langName(langs.data ?? [], job.target_lang)}).${job.output_extension ?? "mp4"}` : "translation.mp4");
  const fetchResult = async () => {
    const m = await api<{ url: string }>(`/api/web/jobs/${id}/media-url?kind=result`);
    return downloadMediaBlob(m.url);
  };
  const download = async () => {
    setBusy("download"); setNote(null); setDownloadNotice(null);
    try {
      const blob = await fetchResult();
      const u = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = u; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 10000);
      setDownloadNotice({text: "Download started", id: ++downloadSerial.current});
    } catch (e) { setNote(friendlyText((e as Error).message, "That didn’t work. Please try again.")); } finally { setBusy(null); }
  };
  const share = async () => {
    setBusy("share"); setNote(null);
    try {
      const owner = userId;
      const sameOwner = () => userRef.current === owner;
      const blob = job?.subtitles_only
        ? await renderSubtitledVideo(api, token, id, subStyle, sameOwner, job.duration_sec)
        : await fetchResult();
      if (!sameOwner()) throw new Error("Your account changed before the file could be shared.");
      const f = new File([blob], fileName, { type: job?.output_mime ?? blob.type ?? "video/mp4" });
      if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: job?.filename });
      else setNote("This browser cannot share video files directly. Use Download and share the saved file from your device.");
    } catch (e) { if ((e as Error).name !== "AbortError") setNote(friendlyText((e as Error).message, "That didn’t work. Please try again.")); } finally { setBusy(null); }
  };

  const { token } = useApi();
  const desktop = useDesktopBrowser();
  const [subStyle, setSubStyle] = useState<SubtitleStyleValue>(() => loadSubtitleStyle(userId));
  const [styleOpen, setStyleOpen] = useState(false);
  const [videoGeo, setVideoGeo] = useState<{ width: number; height: number } | null>(null);
  const openStyle = () => {
    const v = videoRef.current as HTMLVideoElement | null;
    if (v && v.videoWidth > 0 && v.videoHeight > 0) setVideoGeo({ width: v.videoWidth, height: v.videoHeight });
    else if (job?.video_width && job.video_height) setVideoGeo({ width: job.video_width, height: job.video_height });
    setStyleOpen(true);
  };
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [renderProgress, setRenderProgress] = useState(0);
  useEffect(() => {
    if (job?.stage !== "done" || job.audio_only || isExpired(job)) return;
    // Also warm restored/older results and the device's saved style. No download
    // or paid translation is triggered, and style taps remain entirely local.
    void api(`/api/translation/jobs/${encodeURIComponent(id)}/subtitle-renders`, {
      method: "POST", json: subStyle,
    }).catch(() => { /* Export action reports a recoverable preparation failure. */ });
  }, [api, id, job?.stage, job?.audio_only, subStyle.position, subStyle.size]);
  const [copied, setCopied] = useState<"ok" | "err" | null>(null);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(null), 2000); return () => clearTimeout(t); }, [copied]);
  const copyTranscript = async () => {
    try { await navigator.clipboard.writeText(tr.map((l) => `${fmtClock(l.start)}  ${l.text}`).join("\n")); setCopied("ok"); } catch { setCopied("err"); }
  };
  const saveBlob = (blob: Blob, name: string) => {
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 10000);
    setDownloadNotice({ text: "Download started", id: ++downloadSerial.current });
  };
  const downloadSubtitled = async (st: SubtitleStyleValue) => {
    if (busy !== null) return;
    const owner = userId;
    setBusy("subtitled"); setRenderProgress(0); setNote(null); setRetry(null); setDownloadNotice(null);
    try {
      const blob = await renderSubtitledVideo(api, token, id, st, () => userRef.current === owner, job?.duration_sec ?? 0, setRenderProgress);
      if (userRef.current !== owner) throw new Error("Your account changed before the file could be downloaded.");
      saveBlob(blob, `${stem}-subtitled.mp4`);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : null;
      setNote(`Could not make the video with subtitles. ${status === 401 || status === 403 ? "Sign in again and retry." : status === 410 ? "This file has expired after 24 hours." : friendlyText((e as Error).message, "Please try again.")}`);
      setRetry(() => () => { void downloadSubtitled(st); });
    } finally { setBusy(null); }
  };
  if (q.isPending) return <div className="avt-skel" role="status" aria-label="Loading translation" style={{ minHeight: 320 }} />;
  if (q.isError || !job) {
    const nf = (q.error as { status?: number } | null)?.status === 404;
    return (
      <div role="alert" className="avt-alert">{nf ? "We could not find this translation." : "We could not load this translation. Please try again."}
        <div className="avt-row" style={{ marginTop: 12 }}>
          {!nf && <button type="button" className="avt-btn" onClick={() => q.refetch()}>Try again</button>}
          <Link href="/library" className="avt-btn">Back to library</Link></div></div>
    );
  }
  const target = langName(langs.data, job.target_lang);
  const fb = saved ?? job.feedback ?? null;
  const left = fmtLeft(job.expires_at, now);
  const expired = isExpired(job, now);

  const srcName = job.detected_language ? langName(langs.data, job.detected_language)
    : job.source_lang !== "auto" ? langName(langs.data, job.source_lang) : "Unknown";
  const isDub = !job.subtitles_only;
  const outExt = (job.output_extension ?? (job.audio_only ? "m4a" : "mp4")).toUpperCase();
  const dlOptions: DlOption[] = [
    ...(isDub ? [{ key: "video", icon: job.audio_only ? Icon.audio : Icon.video, label: `${job.audio_only ? "Audio" : "Video"} · ${target} translation`, hint: outExt }] : []),
    ...(!job.audio_only ? [{ key: "subtitled", icon: Icon.subs, label: "Video with subtitles", hint: subtitleStyleLabel(subStyle), onChangeStyle: openStyle }] : []),
    { key: "text", icon: Icon.text, label: "Subtitles as text (.txt)", hint: "All translated lines" },
    ...(desktop ? [{ key: "srt", icon: Icon.srt, label: "Subtitle file (.srt)", hint: "For YouTube or video editors" }] : []),
  ];
  const pick = (k: string) => {
    if (k === "video") void download();
    else if (k === "subtitled") void downloadSubtitled(subStyle);
    else if (k === "srt") void saveKind("subtitles", `${stem}.srt`, "application/x-subrip");
    else void saveKind("text", `${stem}.txt`, "text/plain; charset=utf-8");
  };
  const Terminal = ({ children }: { children: React.ReactNode }) => (
    <div className="avt-card">{children}</div>
  );
  return (
    <>
      <div>
        <Link href="/library" style={{ display: "inline-flex", alignItems: "center", gap: 8, minHeight: 44, fontSize: 16, fontWeight: 600, color: "#24173A", textDecoration: "none" }}>
          <span style={{ transform: "rotate(180deg)", display: "flex" }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg></span>
          All translations
        </Link>
      </div>

      {job.stage === "removed" || (job.stage === "done" && expired) ? (
        <Terminal>
          <h1 className="avt-h1" style={{ fontSize: "clamp(26px,3vw,34px)" }}>{job.filename}</h1>
          <p style={{ margin: "12px 0 0", fontSize: 18 }}>{job.stage === "removed" ? "This translation was removed from our servers." : "This translation has expired and was removed from our servers."}</p>
          <div className="avt-row avt-actions-row" style={{ marginTop: 16 }}>
            <Link href="/translate" className="avt-btn avt-btn-primary">Translate a video</Link>
            <Link href="/library" className="avt-btn">Back to library</Link>
          </div>
        </Terminal>
      ) : job.stage === "failed" ? (
        <Terminal>
          <h1 className="avt-h1" style={{ fontSize: "clamp(26px,3vw,34px)" }}>{job.filename}</h1>
          <div style={{ marginTop: 14 }}>
            <TranslationFailure job={job} onStartNew={() => nav("/translate")}
              onRetried={(next) => { if (userId) setActiveId(userId, next); void qc.invalidateQueries({ queryKey: ["library", userId] }); nav("/translate"); }} />
          </div>
          <div className="avt-row avt-actions-row" style={{ marginTop: 12 }}>
            <button type="button" className="avt-btn avt-btn-danger" onClick={() => setDel(true)}>Delete now</button>
          </div>
        </Terminal>
      ) : job.stage !== "done" ? (
        <Terminal>
          <h1 className="avt-h1" style={{ fontSize: "clamp(26px,3vw,34px)" }}>{job.filename}</h1>
          <>
            <div aria-live="polite" style={{ fontSize: 20, fontWeight: 700, margin: "16px 0 10px" }}>{job.stop_requested ? "Saving the completed portion" : job.queue_notice || stageLabel(job.stage)} · {overall}%</div>
            {chunkProgress(job) && <p aria-live="polite" style={{ margin: "0 0 10px", color: "#6B6274" }}>{chunkProgress(job)}</p>}
            <p style={{ margin: "0 0 12px", fontSize: 14, color: "#6B6274" }}>The percentage shows completed video. It can stay unchanged while words are translated or a voice chunk is generated.</p>
            <div className="avt-bar" role="progressbar" aria-valuenow={overall} aria-valuemin={0} aria-valuemax={100} aria-label="Overall translation progress"><i style={{ width: overall + "%", transition: "width 600ms ease-out" }} /></div>
            {!job.stop_requested && <p className="avt-muted" style={{ fontSize: 16, margin: "10px 0 16px" }}>{estimate(job, now)}. This page updates by itself, and you can leave at any time.</p>}
          </>
          <StopTranslation id={id} requested={job.stop_requested} onUpdate={(updated) => {
            qc.setQueryData(["web-job", userId, id], updated); void q.refetch();
          }} />
        </Terminal>
      ) : (
        <div className="avt-res">
          <div className="avt-res-left">
            <h1 className="avt-res-title" title={job.filename}>{job.filename}</h1>
            <div style={{ position: "relative" }}>
              <MediaPlayer id={id} kind={kind} videoRef={videoRef} pending={pending} onTimeUpdate={setTime} hasCaptions={hasSubs} captionsOn={captionsOn} captionLang={job.target_lang} audioOnly={job.audio_only} />
              {hasSubs && !job.audio_only && (
                <button type="button" aria-pressed={captionsOn} aria-label={captionsOn ? "Hide subtitles" : "Show subtitles"} title={captionsOn ? "Hide subtitles" : "Show subtitles"} data-testid="cc-toggle"
                  onClick={() => setCaptionsPref(!captionsOn)}
                  style={{ position: "absolute", top: 10, right: 10, zIndex: 2, minWidth: 40, height: 30, padding: "0 8px", borderRadius: 8, border: "1px solid rgba(250,246,240,.55)", background: captionsOn ? "rgba(250,246,240,.92)" : "rgba(20,13,32,.55)", color: captionsOn ? "#24173A" : "#FAF6F0", font: "inherit", fontSize: 12, fontWeight: 800, letterSpacing: ".04em", cursor: "pointer", textDecoration: captionsOn ? "none" : "line-through" }}>CC</button>
              )}
            </div>
          </div>
          <div className="avt-res-right">
            <div className="avt-meta">
              <span className="avt-chip">{srcName} → {target}</span>
              <span>{[job.duration_sec ? fmtClock(job.duration_sec) : null, job.subtitles_only ? "Subtitles" : job.audio_only ? "Audio" : "Dub"].filter(Boolean).join(" · ")}</span>
              {job.partial ? <span>{stoppedResultLabel(job)}</span> : job.correction_used ? <span>Language already corrected</span> : <button type="button" className="avt-wl" onClick={() => setWrong(true)}>Wrong language?</button>}
            </div>
            {job.partial && job.consumed_minutes != null && <p role="status" style={{ fontSize: 14, margin: 0 }}>{partialCreditSummary(job)}</p>}
            {isDub && (
              <div className="avt-mseg" role="group" aria-label="Audio">
                <button type="button" aria-pressed={kind === "result"} onClick={() => switchTo("result")}>{target} translation</button>
                <button type="button" aria-pressed={kind === "original"} onClick={() => switchTo("original")}>Original</button>
              </div>
            )}
            <div className="avt-acts">
              <DownloadMenu options={dlOptions} disabled={busy !== null} busyLabel={busy === null || busy === "share" ? null : busy === "subtitled" ? renderProgress >= 100 ? "Downloading…" : `Adding subtitles… ${renderProgress}%` : "Preparing…"} onPick={pick} />
              <button type="button" className="avt-sh" disabled={busy !== null} onClick={share} aria-label="Share"><svg {...svg} width={18} height={18}><circle cx="18" cy="5" r="2.5" /><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="19" r="2.5" /><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4" /></svg>{busy === "share" ? "Preparing…" : <span className="avt-sh-l">Share</span>}</button>
            </div>
            {busy === "subtitled" && <div className="avt-render" role="status"><i />Adding {subtitleStyleLabel(subStyle).toLowerCase()} subtitles. No new translation, no charge.</div>}
            {note && <div role="status" className="avt-info">{note}{retry && <> <button type="button" className="avt-linkbtn" onClick={() => { const r = retry; setRetry(null); r(); }}>Try again</button></>}</div>}
            {downloadNotice && <div key={downloadNotice.id} role="status" className="avt-download-toast">{downloadNotice.text}</div>}
            {left && <p className="avt-keep">{left === "Expired" ? "Deleted from our servers." : `Kept for 24 hours (${left.toLowerCase()}) · download to keep it.`} <button type="button" className="avt-linkbtn" onClick={() => setDel(true)}>Delete now</button></p>}
            <section className="avt-tcard" aria-label="Transcript">
              <div className="h"><span>Transcript</span>
                {tr.length > 0 && <button type="button" onClick={copyTranscript} data-testid="copy-transcript"><svg {...svg} width={14} height={14}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></svg>{copied === "ok" ? "Copied" : copied === "err" ? "Copy failed" : "Copy"}</button>}
              </div>
              {tr.length === 0 ? <p className="avt-muted" style={{ margin: "8px 0 0", fontSize: 14 }}>No transcript is available for this video.</p> : (
                <div className="avt-tr">
                  {tr.map((l, i) => (
                    <button key={i} type="button" className={i === active ? "on" : ""} aria-current={i === active ? "true" : undefined} aria-label={`Jump to ${fmtClock(l.start)}`}
                      onClick={() => { setTime(l.start); const v = videoRef.current; if (v) { v.currentTime = l.start; v.play().catch(() => undefined); } }}>
                      <span className="avt-muted t" style={{ width: 36, flexShrink: 0, paddingTop: 1, fontVariantNumeric: "tabular-nums" }}>{fmtClock(l.start)}</span>
                      <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                        <span style={{ lineHeight: 1.45, fontWeight: i === active ? 700 : 500, overflowWrap: "anywhere" }}>{l.text}</span>
                        {l.original && <span className="avt-muted" style={{ fontSize: 13, overflowWrap: "anywhere" }}>{l.original}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
            <section aria-label="Feedback" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="avt-foot">
                <div className="avt-rate">Rate
                  <button type="button" className="good" aria-label="Good translation" aria-pressed={fb?.rating === "good"} disabled={rate.isPending} onClick={() => { setChoices(false); rate.mutate({ rating: "good" }); }}><svg {...svg} width={16} height={16}><path d="M7 11v9H4v-9h3zM7 11l4-7c1.5 0 2.5 1.2 2.2 2.7L12.7 9H19a2 2 0 0 1 2 2.4l-1.3 6.5A2 2 0 0 1 17.8 20H7" /></svg></button>
                  <button type="button" aria-label="Translation needs work" aria-pressed={choices || fb?.rating === "needs_work"} aria-expanded={choices} disabled={rate.isPending} onClick={() => setChoices((v) => !v)}><svg {...svg} width={16} height={16}><path d="M7 13V4H4v9h3zM7 13l4 7c1.5 0 2.5-1.2 2.2-2.7L12.7 15H19a2 2 0 0 0 2-2.4l-1.3-6.5A2 2 0 0 0 17.8 4H7" /></svg></button>
                </div>
                <Link href="/translate" className="avt-new" data-testid="translate-another"><svg {...svg} width={14} height={14}><path d="M12 5v14M5 12h14" /></svg>Translate another</Link>
              </div>
              {choices && (
                <div className="avt-row" role="group" aria-label="What went wrong?" style={{ gap: 8 }}>
                  {REASONS.map(([k, l]) => (
                    <button key={k} type="button" className="avt-btn" aria-pressed={k === "other" ? otherOpen : undefined} disabled={rate.isPending} onClick={() => k === "other" ? setOtherOpen(true) : rate.mutate({ rating: "needs_work", reason: k })}>{l}</button>
                  ))}
                </div>
              )}
              {choices && otherOpen && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 420 }}>
                  <label htmlFor="fb-comment" className="avt-muted" style={{ fontSize: 16 }}>Tell us more (optional, {300 - comment.length} left)</label>
                  <textarea id="fb-comment" value={comment} maxLength={300} rows={3} onChange={(e) => setComment(e.target.value.slice(0, 300))} style={{ font: "inherit", fontSize: 16, padding: 10, borderRadius: 12, border: "1px solid #ECE4D9" }} />
                  <button type="button" className="avt-btn avt-btn-primary" style={{ alignSelf: "flex-start" }} disabled={rate.isPending} onClick={() => { const c = comment.trim(); rate.mutate(c ? { rating: "needs_work", reason: "other", comment: c } : { rating: "needs_work", reason: "other" }); }}>{rate.isPending ? "Sending..." : "Send"}</button>
                </div>
              )}
              {rate.isError && <div role="alert" className="avt-alert">{friendlyText((rate.error as Error).message, "Your rating was not saved.")} Choose again to retry.</div>}
              {rate.isPending && <div role="status" className="avt-muted" style={{ fontSize: 14 }}>Saving…</div>}
              {fb && !rate.isPending && !rate.isError && !choices && <div role="status" className="avt-muted" style={{ fontSize: 14 }}>Thanks for the feedback</div>}
            </section>
          </div>
        </div>
      )}

      {styleOpen && (
        <SubtitleStyleDialog initial={subStyle} languageCode={job.target_lang} geometry={videoGeo} jobId={id} sampleText={tr.find((l) => l.text.trim())?.text.slice(0, 60)}
          onCancel={() => setStyleOpen(false)}
          onApply={(st) => { setStyleOpen(false); setSubStyle(st); saveSubtitleStyle(userId, st); void downloadSubtitled(st); }} />
      )}
      {wrong && langs.data && <WrongLanguage job={job} langs={langs.data} onClose={() => setWrong(false)} />}
      {del && (
        <Modal title={job.stage === "done" ? "Delete this translation?" : "Cancel this translation?"} onClose={() => setDel(false)}>
          <p style={{ fontSize: 16, lineHeight: 1.5, margin: "0 0 16px" }}>{job.stage === "done" ? "The translated video and transcript will be removed for good." : "The work stops. Eligible paid minutes go back to your balance; consumed bonus minutes are never refunded."}</p>
          {remove.isError && <div role="alert" className="avt-alert" style={{ marginBottom: 12 }}>{friendlyText((remove.error as Error).message, "We could not delete this translation. Please try again.")}</div>}
          <div className="avt-row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="avt-btn" onClick={() => setDel(false)}>Keep it</button>
            <button type="button" className="avt-btn avt-btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>{remove.isPending ? "Removing..." : "Yes, remove"}</button>
          </div>
        </Modal>
      )}
    </>
  );
}

export default function Watch() {
  const { id } = useParams<{ id: string }>();
  const { userId } = useAuth();
  return <AuthGate><AppShell><Inner key={`${userId}:${id}`} id={id} /></AppShell></AuthGate>;
}
