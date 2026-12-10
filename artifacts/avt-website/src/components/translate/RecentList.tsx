import { useMemo, useState } from "react";
import { Link } from "wouter";
import JobCard from "./JobCard";
import { useLanguages, useLibrary } from "./useLibrary";
import { isActive, type Job } from "@/lib/jobs";

type F = "all" | "ready" | "progress";
export default function RecentList({ limit, filters }: { limit?: number; filters?: boolean }) {
  const lib = useLibrary();
  const langs = useLanguages();
  const [f, setF] = useState<F>("all");
  const shown = useMemo(() => {
    let j: Job[] = [...(lib.data ?? [])].sort((a, b) => b.created_at - a.created_at);
    if (f === "ready") j = j.filter((x) => x.stage === "done");
    if (f === "progress") j = j.filter(isActive);
    return limit ? j.slice(0, limit) : j;
  }, [lib.data, f, limit]);
  const tabs: [F, string][] = [["all", "All"], ["ready", "Ready"], ["progress", "In progress"]];
  return (
    <section aria-labelledby="recent-h" style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: limit ? 20 : 0 }}>
      <div className="avt-row" style={{ justifyContent: "space-between" }}>
        <h2 id="recent-h" style={{ margin: 0, fontSize: 24, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>{limit ? "Your recent translations" : "Your translations"}</h2>
        {limit && lib.data && lib.data.length > 0 && <Link href="/library" style={{ fontWeight: 600, fontSize: 16 }}>See all</Link>}
      </div>
      {filters && (
        <div className="avt-seg white" role="group" aria-label="Filter translations" style={{ alignSelf: "flex-start", gridTemplateColumns: "repeat(3, auto)" }}>
          {tabs.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={f === k} onClick={() => setF(k)}>{l}</button>
          ))}
        </div>
      )}
      {lib.isPending && (
        <div className="avt-jobs" role="status" aria-label="Loading translations"><div className="avt-skel" /><div className="avt-skel" /><div className="avt-skel" /></div>
      )}
      {lib.isError && (
        <div role="alert" className="avt-alert">
          We could not load your translations.
          <div style={{ marginTop: 12 }}><button type="button" className="avt-btn" onClick={() => lib.refetch()}>Try again</button></div>
        </div>
      )}
      {lib.data && shown.length === 0 && (
        <div className="avt-card" style={{ textAlign: "center", borderRadius: 22 }}>
          <p style={{ margin: 0, fontSize: 18 }}>{lib.data.length === 0 ? "Nothing here yet. Your finished translations will appear in this list." : "No translations match this filter."}</p>
          {lib.data.length === 0 && !limit && <Link href="/translate" className="avt-btn avt-btn-primary" style={{ marginTop: 16 }}>Translate a video</Link>}
        </div>
      )}
      {shown.length > 0 && <div className="avt-jobs">{shown.map((j) => <JobCard key={j.job_id} job={j} langs={langs.data} />)}</div>}
    </section>
  );
}
