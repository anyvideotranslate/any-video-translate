import { useEffect, useState } from "react";
import { Link } from "wouter";
import { chargeLine, failureLabel } from "@/lib/library-charge";
import { supportReference } from "@/lib/translation-failure";
import { chunkProgress, fmtClock, fmtLeft, isActive, isExpired, langName, partialCreditSummary, pct, stageLabel, type Job, type Lang } from "@/lib/jobs";

export function useNow(ms = 30000) {
  const [n, setN] = useState(() => Date.now() / 1000);
  useEffect(() => { const t = setInterval(() => setN(Date.now() / 1000), ms); return () => clearInterval(t); }, [ms]);
  return n;
}

const Play = () => (
  <span style={{ width: 28, height: 28, borderRadius: 14, background: "rgba(255,255,255,0.85)", display: "flex", alignItems: "center", justifyContent: "center" }}>
    <svg width="13" height="13" viewBox="0 0 24 24" fill="#24173A" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" /></svg>
  </span>
);

export default function JobCard({ job, langs }: { job: Job; langs?: Lang[] }) {
  const now = useNow();
  const expired = isExpired(job, now);
  const active = isActive(job);
  const left = fmtLeft(job.expires_at, now);
  const charge = active ? null : chargeLine(job, langName(langs, job.target_lang));
  const warn = job.stage === "failed" || job.stage === "removed" || (job.stage === "done" && expired);
  let status;
  if (active) status = (
    <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <span role="progressbar" aria-valuenow={pct(job)} aria-valuemin={0} aria-valuemax={100} aria-label="Progress" style={{ width: 96, height: 6, borderRadius: 3, background: "#ECE4D9", overflow: "hidden" }}>
        <span style={{ display: "block", width: pct(job) + "%", height: 6, background: "#F4A62A" }} />
      </span>
      <span style={{ fontSize: 14, fontWeight: 600, color: "#8A5300" }}>{pct(job)}%</span>
    </span>
  );
  else if (job.stage === "failed") status = <span className="avt-pill bad" data-testid="failure-label">{job.partial ? "Cancelled" : failureLabel(job)}</span>;
  else if (job.stage === "removed") status = <span className="avt-pill gray">Removed</span>;
  else if (expired) status = <span className="avt-pill gray">Expired</span>;
  else if (job.watched) status = <span className="avt-pill gray">Watched{left ? ` · ${left}` : ""}</span>;
  else status = <span className="avt-pill ok">{job.partial ? "Saved translation" : "Ready"}{left ? ` · ${left}` : ""}</span>;
  const src = job.detected_language ? langName(langs, job.detected_language)
    : job.source_lang && job.source_lang !== "auto" ? langName(langs, job.source_lang) : "Detecting";
  const body = (
    <>
      <div className={"avt-thumb" + (warn ? " warn" : "")}>
        {warn ? <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 7v6M12 17h.01" /><circle cx="12" cy="12" r="9" /></svg> : <Play />}
      </div>
      <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 5 }}>
        <span style={{ fontSize: 17, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{job.filename}</span>
        <span style={{ fontSize: 14, color: "#6B6274" }}>{src} → {langName(langs, job.target_lang)}{job.partial ? ` · ${fmtClock(job.completed_duration_sec ?? 0)} translated` : ""}</span>
        {charge && <span data-testid="charge-line" style={{ fontSize: 14, color: "#6B6274", fontVariantNumeric: "tabular-nums" }}>{charge}</span>}
        {job.partial && job.consumed_minutes != null && <span style={{ fontSize: 14, color: "#6B6274" }}>{partialCreditSummary(job)}</span>}
        <span>{status}</span>
        {job.stage === "failed" && !job.partial && <span className="avt-muted" style={{ fontSize: 13 }}>Reference <b data-testid="card-ref" style={{ whiteSpace: "nowrap" }}>{supportReference(job)}</b></span>}
        {active && <span style={{ fontSize: 14, color: "#6B6274" }}>{job.queue_notice || stageLabel(job.stage)}{chunkProgress(job) ? ` · ${chunkProgress(job)}` : ""}</span>}
      </span>
    </>
  );
  if (job.stage === "removed") return <div className="avt-jcard">{body}</div>;
  return <Link href={`/watch/${job.job_id}`} className="avt-jcard" aria-label={`${job.filename}`}>{body}</Link>;
}
