import { useEffect } from "react";
import { useAuth } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { notifyBalanceChanged } from "@/lib/credits";
import { clearFinishedActiveId, isTerminal, type Job } from "@/lib/jobs";

/** Observing completion never starts, cancels or retries translation work. */
export function useJobCompletion(job: Job | undefined) {
  const { userId } = useAuth();
  const qc = useQueryClient();
  const id = job?.job_id, stage = job?.stage;
  useEffect(() => {
    if (!userId || !id || !stage || !isTerminal(stage)) return;
    clearFinishedActiveId(userId, { job_id: id, stage });
    void qc.invalidateQueries({ queryKey: ["credits", userId] });
    void qc.invalidateQueries({ queryKey: ["library", userId] });
  }, [userId, id, stage, qc]);
  // A late billing confirmation or refund changes the balance: refresh every display now.
  const billing = job ? `${job.billing_checked ?? ""}|${job.billing_released ?? ""}|${job.billing_refunded ?? ""}` : "";
  useEffect(() => {
    if (!userId || !id || !stage || !isTerminal(stage)) return;
    notifyBalanceChanged();
  }, [userId, id, stage, billing]);
}
