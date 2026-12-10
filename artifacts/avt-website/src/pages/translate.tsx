import { useEffect, useRef, useState } from "react";
import { useNoPullToRefresh } from "@/lib/use-leave-warning";
import { formatSeconds } from "@/lib/billing-format";
import { useBillingAvailability } from "@/components/BillingMaintenance";
import { useAuth } from "@clerk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "wouter";
import AuthGate, { AppShell } from "@/components/translate/AuthGate";
import ActiveJob from "@/components/translate/ActiveJob";
import UploadForm from "@/components/translate/UploadForm";
import { useLanguages } from "@/components/translate/useLibrary";
import { ApiError, readError, useApi } from "@/lib/api";
import { useBalanceRefresh } from "@/lib/credits";
import { failedReadRecoveryInterval, isRecoverableServiceError } from "@/lib/service-recovery";
import { getActiveId, setActiveId } from "@/lib/jobs";
import { friendlyServiceDetail, friendlyText } from "@/lib/translation-failure";

type BonusGrant = { minutes: number; remainingMinutes: number; expiresAt: string | null; message: string };
type Credits = { balance: number; reserved: number; available: number; unlimited?: boolean; paidBalance?: number; bonusMinutes?: number; bonusGrants?: BonusGrant[] };

function Inner() {
  useNoPullToRefresh();
  const { userId } = useAuth();
  const uid = userId as string;
  const { api } = useApi();
  const qc = useQueryClient();
  const langs = useLanguages();
  const [activeId, setActive] = useState<string | null>(() => getActiveId(uid));
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [reuseErr, setReuseErr] = useState<string | null>(null);
  const [reusing, setReusing] = useState(false);
  const parent = new URLSearchParams(useSearch()).get("parent");

  // The claim is server-idempotent by account. Normally ask once; allow only
  // bounded recovery after the authenticated reads have proved the API is back.
  const starter = useQuery({
    queryKey: ["web-starter", uid],
    queryFn: () => api("/api/credits/web-starter", { method: "POST" }),
    staleTime: Infinity, gcTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const credits = useQuery({
    queryKey: ["credits", uid],
    queryFn: () => api<Credits>("/api/credits"),
    enabled: !starter.isPending,
    staleTime: 30_000, retry: 1, refetchOnMount: "always", refetchOnWindowFocus: "always",
    refetchInterval: failedReadRecoveryInterval,
  });
  useBalanceRefresh(uid);

  // The header balance may read before the starter claim settles; refresh it once the claim is done.
  useEffect(() => { if (starter.isSuccess) void qc.invalidateQueries({ queryKey: ["credits", uid] }); }, [starter.isSuccess, qc, uid]);

  const welcome = useQuery({
    queryKey: ["welcome-minutes"],
    queryFn: async () => {
      const r = await fetch("/api/credits/settings", { credentials: "include", headers: { Accept: "application/json", "X-Billing-Unit-Version": "2" } });
      if (!r.ok) throw new ApiError(r.status, await readError(r));
      const b = await r.json().catch(() => null);
      if (typeof b?.welcomeMinutes !== "number") throw new ApiError(502, "Welcome settings returned an invalid response.");
      return b.welcomeMinutes as number;
    },
    staleTime: 60_000, retry: 1,
    refetchInterval: failedReadRecoveryInterval,
  });
  const starterRecoveryAttempts = useRef(0);
  useEffect(() => {
    if (starter.isSuccess) {
      starterRecoveryAttempts.current = 0;
      return;
    }
    if (!starter.isError || starter.isFetching || !isRecoverableServiceError(starter.error) ||
        !credits.isSuccess || !langs.isSuccess || !welcome.isSuccess ||
        starterRecoveryAttempts.current >= 3) return;
    let fired = false;
    const retry = () => {
      if (fired || document.visibilityState !== "visible" || !navigator.onLine) return;
      fired = true;
      starterRecoveryAttempts.current += 1;
      void starter.refetch();
    };
    const timer = window.setTimeout(retry, 5000 * 2 ** starterRecoveryAttempts.current);
    // If the timer elapsed in a hidden/offline tab, resume when the user returns.
    document.addEventListener("visibilitychange", retry);
    window.addEventListener("online", retry);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", retry);
      window.removeEventListener("online", retry);
    };
  }, [starter.isSuccess, starter.isError, starter.isFetching, starter.error, starter.errorUpdatedAt,
      starter.refetch, credits.isSuccess, langs.isSuccess, welcome.isSuccess]);
  const failedLoads = [credits, welcome, starter, langs].filter((query) => query.isError);
  const sharedLoadFailure = failedLoads.length >= 2;
  const reconnecting = failedLoads.some((query) => isRecoverableServiceError(query.error));
  const failureDetail = failedLoads.map((query) => friendlyServiceDetail(query.error)).find(Boolean);
  const grants = (credits.data?.bonusGrants ?? []).filter((g) => g.remainingMinutes > 0);

  // Write only when the user starts or clears a job. A mount effect could
  // restore a pointer that a child has just cleared after observing completion.
  const started = (id: string) => { setActiveId(uid, id); setActive(id); qc.invalidateQueries({ queryKey: ["library", uid] }); qc.invalidateQueries({ queryKey: ["credits", uid] }); };
  const cleared = () => { setActiveId(uid, null); setActive(null); qc.invalidateQueries({ queryKey: ["library", uid] }); };

  const reuse = async () => {
    if (!parent) return;
    setReusing(true); setReuseErr(null);
    try {
      const [job, m] = await Promise.all([
        api<{ job: { filename: string } }>(`/api/web/jobs/${parent}`),
        api<{ url: string }>(`/api/web/jobs/${parent}/media-url?kind=original`),
      ]);
      const r = await fetch(m.url, { credentials: "include" });
      if (!r.ok) throw new Error(`Download failed (${r.status})`);
      const blob = await r.blob();
      setFile(new File([blob], job.job.filename, { type: blob.type || "video/mp4" }));
    } catch (e) { setReuseErr(friendlyText((e as Error).message, "We could not get the original video. Please try again.")); } finally { setReusing(false); }
  };

  return (
    <>
      <div>
        <h1 className="avt-h1" style={{ lineHeight: 1.15 }}>What shall we translate?</h1>
        <p style={{ margin: "10px 0 4px", fontSize: 18, color: "#6B6274" }}>Add a video or voice note, pick a language, and listen in a few minutes.</p>
        {credits.isError && !sharedLoadFailure && <div role="alert" className="avt-alert" style={{ marginTop: 10 }}>We could not load your minutes. {friendlyServiceDetail(credits.error)} {isRecoverableServiceError(credits.error) && "Reconnecting automatically."} <button type="button" className="avt-linkbtn" onClick={() => credits.refetch()}>Try again</button></div>}
      </div>

      {sharedLoadFailure && (
        <div role="alert" className="avt-alert">
          {reconnecting ? "The translation service connection was interrupted. Reconnecting automatically."
            : "The translation page could not verify access to the service."}
          {" "}Your existing minutes are unchanged.
          {failureDetail && <div style={{ marginTop: 8 }}>{failureDetail}</div>}
          <button type="button" className="avt-btn" style={{ marginTop: 10 }}
            onClick={() => { void credits.refetch(); void welcome.refetch(); void langs.refetch(); }}>
            Reconnect now
          </button>
          {!reconnecting && <button type="button" className="avt-linkbtn" onClick={() => window.location.reload()}>Reload page</button>}
        </div>
      )}
      {welcome.isError && !sharedLoadFailure && (
        <div role="alert" className="avt-alert">
          Welcome minutes are unavailable right now. {friendlyServiceDetail(welcome.error)} <button type="button" className="avt-linkbtn" onClick={() => welcome.refetch()}>Try again</button>
        </div>
      )}
      {grants.map((g, i) => (
        <div key={i} className="avt-info">
          <b>{g.message}</b>
          <div>{formatSeconds(g.remainingMinutes)} remaining · {g.expiresAt ? `expires ${new Date(g.expiresAt).toLocaleDateString()}` : "non-expiring"} · used first.</div>
          {typeof credits.data?.paidBalance === "number" && <div>{formatSeconds(credits.data.paidBalance)} standard minutes (non-expiring)</div>}
        </div>
      ))}
      {starter.isError && !sharedLoadFailure && (
        <div role="alert" className="avt-alert">
          We could not check your account’s welcome minutes. Your existing balance is unchanged.
          {" "}{friendlyServiceDetail(starter.error)}
          <button type="button" className="avt-btn" onClick={() => starter.refetch()}>Try again</button>
        </div>
      )}
      {parent && !activeId && (
        <div className="avt-info">
          You chose to translate a video you already uploaded into another language. Nothing starts on its own.
          <div style={{ marginTop: 12 }}>
            <button type="button" className="avt-btn" disabled={reusing || !!file} onClick={reuse}>{reusing ? "Getting the original..." : file ? "Original ready below" : "Use the original video"}</button>
          </div>
          {reuseErr && <div role="alert" className="avt-alert" style={{ marginTop: 10 }}>{reuseErr}</div>}
        </div>
      )}

      {activeId ? (
        <ActiveJob key={activeId} id={activeId} onClear={cleared} onRetried={started} />
      ) : langs.isPending ? (
        <div className="avt-skel" role="status" aria-label="Loading languages" style={{ minHeight: 320 }} />
      ) : langs.isError ? (
        sharedLoadFailure ? <div className="avt-skel" role="status" aria-label="Reconnecting to languages" style={{ minHeight: 320 }} />
          : <div role="alert" className="avt-alert">We could not load the language list. {friendlyServiceDetail(langs.error)} {isRecoverableServiceError(langs.error) && "Reconnecting automatically."} <button type="button" className="avt-btn" style={{ marginTop: 10 }} onClick={() => langs.refetch()}>Try again</button></div>
      ) : (
        <UploadForm credits={credits.data} langs={langs.data} file={file} setFile={setFile} onStarted={started} onUploading={setUploading} />
      )}
      {uploading && <span className="sr-only" role="status">Upload in progress</span>}
    </>
  );
}

export default function Translate() {
  const availability = useBillingAvailability();
  return <AuthGate><AppShell>{availability.data?.paused || availability.isPending || availability.isError
    ? <p role="status">Translation and cost checks are temporarily unavailable. Your saved videos are still in your Library.</p>
    : <Inner />}</AppShell></AuthGate>;
}
