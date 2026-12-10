import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/react";
import { useEffect, useRef, useState } from "react";
import { useApi } from "@/lib/api";

export type Kind = "result" | "original";
export type Pending = { t: number; paused: boolean } | null;

export default function MediaPlayer({ id, kind, videoRef, pending, onTimeUpdate, hasCaptions = false, captionsOn = false, captionLang = "en", audioOnly = false }: {
  audioOnly?: boolean;
  hasCaptions?: boolean; captionsOn?: boolean; captionLang?: string;
  id: string; kind: Kind; videoRef: React.RefObject<HTMLMediaElement | null>; pending: React.MutableRefObject<Pending>;
  onTimeUpdate: (time: number) => void;
}) {
  const { api } = useApi();
  const { userId } = useAuth();
  const [playbackError, setPlaybackError] = useState(false);
  const [fallbackFor, setFallbackFor] = useState<string | null>(null);
  const fallback = audioOnly && fallbackFor === `${id}:${kind}`;
  const mediaKind = fallback ? (kind === "original" ? "original-preview" : "preview") : kind;
  const refreshed = useRef<string | null>(null);
  const url = useQuery({
    queryKey: ["media-url", userId, id, mediaKind],
    queryFn: () => api<{ url: string; expires_at: number }>(`/api/web/jobs/${id}/media-url?kind=${mediaKind}`),
    staleTime: 60_000,
    gcTime: 0,
    retry: 1,
  });
  const src = url.data?.url;
  const cap = useQuery({
    queryKey: ["media-url", userId, id, "captions"],
    queryFn: () => api<{ url: string; expires_at: number }>(`/api/web/jobs/${id}/media-url?kind=captions`),
    enabled: hasCaptions, staleTime: 60_000, gcTime: 0, retry: 1,
  });
  const capSrc = hasCaptions ? cap.data?.url : undefined;
  // Explicit on/off: the toggle drives the text track mode, never the browser default.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const apply = () => { for (const t of Array.from(v.textTracks)) t.mode = captionsOn ? "showing" : "disabled"; };
    apply();
    v.textTracks.addEventListener?.("addtrack", apply);
    return () => v.textTracks.removeEventListener?.("addtrack", apply);
  }, [captionsOn, capSrc, src, videoRef]);
  const onMeta = () => {
    setPlaybackError(false);
    const v = videoRef.current, p = pending.current;
    if (!v || !p) return;
    pending.current = null;
    v.currentTime = Math.min(p.t, v.duration || p.t);
    if (!p.paused) v.play().catch(() => undefined);
  };
  const onError = () => {
    if (audioOnly && !fallback) {
      const v = videoRef.current;
      if (v && !pending.current) pending.current = {t:v.currentTime,paused:v.paused};
      setFallbackFor(`${id}:${kind}`);
      return;
    }
    // Do not retry indefinitely when the browser lacks this file's decoder.
    if (refreshed.current === `${id}:${kind}`) { setPlaybackError(true); return; }
    refreshed.current = `${id}:${kind}`;
    const v = videoRef.current;
    if (v && !pending.current) pending.current = { t: v.currentTime, paused: v.paused };
    url.refetch();
  };
  return (
    <>
      <div className={audioOnly ? "avt-audio" : "avt-vid"} style={audioOnly ? {padding:24,background:"#F3EFF8",borderRadius:18} : undefined}>
        {url.isPending && <div role="status">Loading {audioOnly ? "audio" : "video"}…</div>}
        {src && audioOnly ? <audio ref={el=>{videoRef.current=el;}} src={src} controls preload="metadata" onLoadedMetadata={onMeta} onError={onError} onTimeUpdate={event=>onTimeUpdate(event.currentTarget.currentTime)} aria-label={kind==="result"?"Translated audio":"Original audio"} style={{width:"100%"}} /> : src && <video ref={el=>{videoRef.current=el;}} src={src} controls playsInline preload="metadata" onLoadedMetadata={onMeta} onError={onError} onTimeUpdate={(event) => onTimeUpdate(event.currentTarget.currentTime)} aria-label={kind === "result" ? "Translated video" : "Original video"}>
          {capSrc && <track key={capSrc} kind="captions" src={capSrc} srcLang={captionLang} label="Subtitles" default={captionsOn} />}
        </video>}
      </div>
      {fallback && !playbackError && <p>Using an M4A preview. Downloads and sharing keep your original audio format.</p>}
      {playbackError && <div role="alert" className="avt-alert">This browser cannot play this {audioOnly ? "audio" : "video"}. Download the original-format translation to play it in another app.</div>}
      {url.isError && !src && (
        <div role="alert" className="avt-alert">The video could not be loaded. Please try again.
          <div style={{ marginTop: 10 }}><button type="button" className="avt-btn" onClick={() => url.refetch()}>Try again</button></div></div>
      )}
    </>
  );
}
