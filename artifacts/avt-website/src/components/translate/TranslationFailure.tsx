import { useRef, useState } from "react";
import { useApi } from "@/lib/api";
import type { Job } from "@/lib/jobs";
import { MEDIA_GONE_MESSAGE, failureMessage, retryErrorMessage, supportReference } from "@/lib/translation-failure";

export type FailedJob = Pick<Job, "job_id"> & { billing_released?: boolean | null; billing_checked?: boolean | null; billing_refunded?: boolean | null; stage?: string; consumed_minutes?: number | null; media_available?: boolean | null; expires_at?: number | null; support_reference?: string | null };

/** Friendly failed-translation panel. Retry reuses the stored file and settings server-side. */
export default function TranslationFailure({ job, onRetried, onStartNew }: { job: FailedJob; onRetried: (newJobId: string) => void; onStartNew: () => void }) {
  const { api } = useApi();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ message: string; uncertain: boolean } | null>(null);
  const inFlight = useRef(false);
  const retriedRef = useRef(onRetried); retriedRef.current = onRetried;
  const retry = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setNote(null);
    try {
      const next = await api<{ job_id?: string }>(`/api/translation/jobs/${encodeURIComponent(job.job_id)}/retry`, { method: "POST" });
      if (!next || typeof next.job_id !== "string" || !next.job_id) throw Object.assign(new Error("bad"), { status: 502 });
      retriedRef.current(next.job_id);
    } catch (e) {
      setNote(retryErrorMessage(e));
    } finally { inFlight.current = false; setBusy(false); }
  };
  const ref = supportReference(job);
  // Same-file retry needs the stored original; after deletion only Start a new one remains.
  const mediaGone = job.media_available === false || (job.expires_at != null && job.expires_at <= Date.now() / 1000);
  return (
    <div className="avt-failure" data-testid="translation-failure">
      <h3>We couldn't finish this translation</h3>
      <div role="alert" className="avt-alert">
        <div style={{ fontWeight: 700, fontSize: 18 }}>{failureMessage(job)}</div>
        <div className="avt-muted" style={{ marginTop: 8, fontSize: 15 }}>If you contact support, mention reference <b data-testid="support-ref" style={{ letterSpacing: ".04em", whiteSpace: "nowrap" }}>{ref}</b>.</div>
      </div>
      {note && <div role="status" className="avt-info" style={{ marginTop: 10 }}>{note.message}</div>}
      <div className="avt-row avt-actions-row" style={{ marginTop: 14 }}>
        <button type="button" className="avt-btn avt-btn-primary" disabled={busy || mediaGone} aria-busy={busy} onClick={() => { if (!mediaGone) void retry(); }}>{busy ? "Starting again…" : "Try again"}</button>
        <button type="button" className="avt-btn" disabled={busy} onClick={onStartNew}>Start a new one</button>
      </div>
      <div className="avt-muted" data-testid="retry-hint" style={{ marginTop: 8, fontSize: 14 }}>{mediaGone ? MEDIA_GONE_MESSAGE : "Try again uses the same file, language and settings. No new upload needed."}</div>
    </div>
  );
}
