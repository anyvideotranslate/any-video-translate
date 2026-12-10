import { useEffect, useRef, useState } from "react";
import { progressHighWater, isFinishing } from "@workspace/api-client-react/translation-progress";
import { useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@clerk/react";
import { useApi } from "@/lib/api";
import { fmtClock, isTerminal, partialCreditSummary, pct, repairNote, sourceDuration, stageSeconds, stageSteps, stageLabel, type Job } from "@/lib/jobs";
import { useNow } from "./JobCard";
import { useJobCompletion } from "./useJobCompletion";
import StopTranslation from "./StopTranslation";
import TranslationFailure from "./TranslationFailure";
import { billingPending } from "@/lib/translation-failure";
import { useLeaveWarning } from "@/lib/use-leave-warning";

export default function ActiveJob({ id, onClear, onRetried }: { id: string; onClear: () => void; onRetried?: (newJobId: string) => void }) {
  const { api } = useApi();
  const { userId } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["active-job", userId, id],
    queryFn: () => api<Job>(`/api/translation/jobs/${id}`),
    retry: (failures, error) => (error as { status?: number }).status !== 404 && failures < 2,
    refetchInterval: (s) => (
      (s.state.error as { status?: number } | null)?.status === 404 ||
      (s.state.data && isTerminal(s.state.data.stage) && !billingPending(s.state.data)) ? false : 3000
    ),
  });
  const job = q.data;
  const progressRef = useRef({ key: "", value: 0 });
  progressRef.current = progressHighWater(progressRef.current, `${userId}:${id}`, job);
  const overall = progressRef.current.value;
  useLeaveWarning(!!job && !isTerminal(job.stage));
  const stopControl = !job || !isTerminal(job.stage) ? <StopTranslation id={id} requested={job?.stop_requested} cutoff={job?.stop_completed_duration_sec}
    onUpdate={(updated) => {
      qc.setQueryData(["active-job", userId, id], updated);
      void q.refetch();
    }} /> : null;
  useJobCompletion(job);
  // React Query resets an empty errored query to pending during refetch.
  // Retain the failure until a successful response, rather than flashing a
  // blank skeleton every time the status poll retries.
  const [lastError, setLastError] = useState<Error | null>(null);
  useEffect(() => {
    if (q.error) setLastError(q.error);
    else if (q.isSuccess) setLastError(null);
  }, [q.error, q.isSuccess]);
  const checkError = q.error ?? (q.isPending ? lastError : null);
  const now = useNow(1000);
  const [, nav] = useLocation();
  const finished = job?.stage === "done";
  const clearRef = useRef(onClear); clearRef.current = onClear;
  useEffect(() => {
    // Go straight to the player for the job that just finished on this page.
    // Library ready cards are unaffected; this only runs for the active job.
    if (finished) { clearRef.current(); nav(`/watch/${id}`, { replace: true }); }
  }, [finished, id, nav]);
  useEffect(() => {
    const old = document.title;
    if (job && !isTerminal(job.stage) && !checkError) document.title = job.stop_requested ? "Cancelling translation" : `${overall}% - Translating`;
    return () => { document.title = old; };
  }, [job, checkError]);
  const gone = (q.error as { status?: number } | null)?.status === 404;
  useEffect(() => {
    // A remembered unavailable job must not block the next upload. Never clear
    // a running job on a temporary network, sign-in, or server error.
    if (gone || job?.stage === "removed") onClear();
  }, [gone, job?.stage, onClear]);
  if (gone) return (
    <div className="avt-card"><p style={{ margin: 0, fontSize: 18 }}>That translation is no longer available.</p>
      <button type="button" className="avt-btn" style={{ marginTop: 14 }} onClick={onClear}>Start a new one</button></div>
  );
  if (checkError) return (
    <div role="alert" className="avt-alert">We could not check your translation’s latest status. This connection problem does not restart or cancel it.
      <div style={{ marginTop: 12 }}><button type="button" className="avt-btn" disabled={q.isFetching} onClick={() => q.refetch()}>{q.isFetching ? "Checking again…" : "Try again"}</button></div>
      <div style={{ marginTop: 12 }}>{stopControl}</div></div>
  );
  if (q.isPending) return <><div className="avt-skel" role="status" aria-label="Loading your translation" style={{ minHeight: 180 }} />{stopControl}</>;
  if (!job) return null;
  const elapsed = Math.max(0, now - job.created_at);
  const lines = job.transcript?.slice(0, 4) ?? [];
  return (
    <section className="avt-card" aria-labelledby="active-h" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <h2 id="active-h" style={{ margin: 0, fontSize: 24, fontStretch: "108%", overflowWrap: "anywhere" }}>{job.filename}</h2>
      {job.partial && job.consumed_minutes != null && (
        <div role="status" className="avt-alert">
          {partialCreditSummary(job)}
          {job.stage === "done" && <> Translated video through {fmtClock(job.completed_duration_sec ?? 0)} is ready.</>}
        </div>
      )}
      {job.stage === "done" ? (
        <div className="avt-skel" role="status" aria-label="Opening your translation" style={{ minHeight: 120 }} />
      ) : job.stage === "removed" ? (
        <>
          <div role="alert" className="avt-alert">This translation was removed.</div>
          <div><button type="button" className="avt-btn" onClick={onClear}>Start a new one</button></div>
        </>
      ) : job.stage === "failed" ? (
        <TranslationFailure job={job} onStartNew={onClear} onRetried={(next) => (onRetried ? onRetried(next) : onClear())} />
      ) : (
        <>
          <div aria-live="polite" style={{ fontSize: 18, fontWeight: 700 }}>{job.stop_requested ? "Saving the completed portion" : job.queue_notice || stageLabel(job.stage)}</div>
          <div>{isFinishing(job) && <>Translated through {fmtClock(job.completed_duration_sec ?? 0)} of {fmtClock(sourceDuration(job))} · </>}{overall}%</div>
          <div className="avt-bar" role="progressbar" aria-valuenow={overall} aria-valuemin={0} aria-valuemax={100} aria-label="Overall translation progress"><i style={{ width: overall + "%", transition: "width 600ms ease-out" }} /></div>
          <ol aria-label="Work stages" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4, fontSize: 16 }}>
            {stageSteps(job).map((s) => {
              const secs = stageSeconds(job, s.key);
              return (
                <li key={s.key} data-stage={s.key} data-state={s.state} className={s.state === "waiting" ? "avt-muted" : undefined} style={{ fontWeight: s.state === "active" ? 700 : 400 }}>
                  {s.state === "done" ? "Done: " : s.state === "active" ? "Now: " : "Next: "}{s.label}
                  {s.done != null && s.total ? ` ${Math.min(s.done, s.total)}/${s.total}` : ""}
                  {secs != null && s.state === "done" ? ` (${fmtClock(secs)})` : ""}
                </li>
              );
            })}
          </ol>
          {repairNote(job) && <div className="avt-muted" style={{ fontSize: 15 }}>{repairNote(job)}</div>}
          {!job.stop_requested && <div className="avt-muted" style={{ fontSize: 16 }}>Running for {fmtClock(elapsed)}. You can leave this page. The translation keeps going and shows up in your library.</div>}
          {stopControl}
        </>
      )}
      {lines.length > 0 && (
        <div>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Transcript preview</div>
          {lines.map((l, i) => (
            <p key={i} style={{ margin: "0 0 6px", fontSize: 16, lineHeight: 1.45 }}><span className="avt-muted">{fmtClock(l.start)}</span> {l.text}</p>
          ))}
        </div>
      )}
    </section>
  );
}
