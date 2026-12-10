import { useState } from "react";
import { formatSeconds } from "@/lib/billing-format";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/react";
import { useApi } from "@/lib/api";
import { fmtClock, type Job } from "@/lib/jobs";

export default function StopTranslation({ id, requested, cutoff, onUpdate }: {
  id: string; requested?: boolean; cutoff?: number | null; onUpdate: (job: Job) => void;
}) {
  const { api } = useApi();
  const { userId } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ["stop-quote", userId, id],
    queryFn: () => api<{ completedDurationSec: number; consumedMinutes: number;
      releasedMinutes: number; billingExempt: boolean }>(
      `/api/translation/jobs/${encodeURIComponent(id)}/stop-quote`),
    enabled: open, retry: false, refetchOnWindowFocus: false, refetchInterval: open ? 5000 : false,
  });
  async function stop() {
    setBusy(true); setError(null);
    try {
      const result = await api<{ accepted: boolean; job: Job }>(
        `/api/translation/jobs/${encodeURIComponent(id)}/stop`, { method: "POST", json: {} });
      onUpdate(result.job); setOpen(false);
    } catch (e) {
      setError(`Cancellation could not be confirmed. You can retry; this does not start another translation.`);
    } finally { setBusy(false); }
  }
  return (
    <div>
      {requested ? <p role="status" style={{ margin: 0 }}>
        {cutoff != null ? `Saving through ${fmtClock(cutoff)}. ` : "Cancellation requested. Saving the completed portion. "}Unused minutes will be released.
      </p> : <AlertDialog.Root open={open} onOpenChange={(v) => { if (!busy) setOpen(v); }}>
        <AlertDialog.Trigger asChild>
          <button type="button" className="avt-btn">Cancel translation</button>
        </AlertDialog.Trigger>
        <AlertDialog.Portal>
          <AlertDialog.Overlay style={{ position: "fixed", inset: 0, background: "#24173A88", zIndex: 1000 }} />
          <AlertDialog.Content style={{ position: "fixed", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: "min(90vw, 480px)", boxSizing: "border-box", maxHeight: "90dvh", overflowY: "auto", padding: 24, borderRadius: 24, background: "#FFFDF8", color: "#24173A", zIndex: 1001 }}>
            <AlertDialog.Title style={{ fontSize: 22, marginTop: 0 }}>Cancel translation?</AlertDialog.Title>
            <AlertDialog.Description style={{ fontSize: 16, lineHeight: 1.5 }}>
              {preview.isFetching && !preview.data ? "Checking translated minutes…" : preview.data ? <>
                {fmtClock(preview.data.completedDurationSec)} translated.{" "}
                {preview.data.billingExempt ? "This is a free translation; no minutes will be charged."
                  : `About ${formatSeconds(preview.data.consumedMinutes)} will be charged; ${formatSeconds(preview.data.releasedMinutes)} released.`}
              </> : "The estimate is unavailable. Charges cover only the saved part; unused minutes are released."}
            </AlertDialog.Description>
            {error && <p role="alert">{error}</p>}
            <div className="avt-row" style={{ gap: 12, flexWrap: "wrap" }}>
              <AlertDialog.Cancel asChild><button type="button" disabled={busy} className="avt-btn">Cancel</button></AlertDialog.Cancel>
              <button type="button" disabled={busy || (preview.isFetching && !preview.data)} onClick={() => void stop()} className="avt-btn avt-btn-primary">
                {busy ? "Stopping…" : "Okay"}
              </button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>}
    </div>
  );
}
