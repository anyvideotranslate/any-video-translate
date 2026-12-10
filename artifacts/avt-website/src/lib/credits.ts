import { useAuth } from "@clerk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLocation } from "wouter";
import { useApi } from "@/lib/api";
import { useBillingAvailability } from "@/components/BillingMaintenance";

export type BonusGrant = { minutes: number; remainingMinutes: number; expiresAt: string | null; message: string };
export type Credits = { balance: number; reserved: number; available: number; unlimited?: boolean; paidBalance?: number; bonusMinutes?: number; bonusGrants?: BonusGrant[] };

export type HistoryStatus = "Completed" | "Failed" | "Cancelled" | "Refunded";
export type HistoryItem = { date: string; description: string; minutes: number; status: HistoryStatus; reference: string; entryType?: "conversion" };
export type History = { items: HistoryItem[]; purchaseHistoryAvailable: boolean };

const STATUSES: HistoryStatus[] = ["Completed", "Failed", "Cancelled", "Refunded"];

export function parseHistory(j: unknown): History {
  const o = j as Partial<History> | null;
  if (!o || !Array.isArray(o.items) || typeof o.purchaseHistoryAvailable !== "boolean") throw new Error("Unexpected history response.");
  const bad = o.items.some((i) => !( !!i && typeof i.date === "string" && typeof i.description === "string" &&
    typeof i.minutes === "number" && Number.isFinite(i.minutes) && STATUSES.includes(i.status) && typeof i.reference === "string"));
  if (bad) throw new Error("Your minutes history contained an unreadable record.");
  return { items: o.items as HistoryItem[], purchaseHistoryAvailable: o.purchaseHistoryAvailable };
}

/** Shared balance query. Same key as the Translate page so every invalidation updates the header too. */
/** The welcome claim is server-idempotent per account. Same key/options as the Translate page so it runs once per session. */
export function useWebStarter() {
  const { api } = useApi();
  const { isSignedIn, userId } = useAuth();
  const availability = useBillingAvailability();
  return useQuery({
    queryKey: ["web-starter", userId],
    queryFn: () => api<Credits>("/api/credits/web-starter", { method: "POST" }),
    enabled: !!isSignedIn && !!userId && availability.data?.paused === false,
    staleTime: Infinity, gcTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
}

/** Balance is read only after the starter claim settles, so brand-new accounts never flash 0. */
export function useCredits() {
  const { api } = useApi();
  const { isSignedIn, userId } = useAuth();
  const starter = useWebStarter();
  const availability = useBillingAvailability();
  const maintenancePaused = availability.data?.paused === true;
  const queryClient = useQueryClient();
  useEffect(() => {
    // The starter response is cached for the session. Never replay that old
    // balance over a newer read when Back remounts a balance display.
    if (starter.isSuccess && !queryClient.getQueryData(["credits", userId]))
      queryClient.setQueryData(["credits", userId], starter.data);
  }, [starter.isSuccess, starter.data, userId, queryClient]);
  const credits = useQuery({
    queryKey: ["credits", userId],
    queryFn: () => api<Credits>("/api/credits"),
    enabled: !!isSignedIn && !!userId && (starter.isSuccess || maintenancePaused),
    staleTime: 30_000, retry: 1,
    // Every page load and tab focus re-reads the verified balance (reads only, never mutations).
    refetchOnMount: "always", refetchOnWindowFocus: "always",
  });
  useBalanceRefresh(isSignedIn ? userId : null);
  return { credits, starter, maintenancePaused };
}

export function useCreditHistory() {
  const { api } = useApi();
  const { isSignedIn, userId } = useAuth();
  return useQuery({
    queryKey: ["credits-history", userId],
    queryFn: async () => parseHistory(await api<unknown>("/api/credits/history")),
    enabled: !!isSignedIn && !!userId,
    retry: 1,
  });
}

export const minutesWord = (n: number) => (Math.abs(n) === 1 ? "minute" : "minutes");
export const signedMinutes = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${Math.abs(n)}` : "0");

export const BALANCE_CHANGED_EVENT = "avt:balance-changed";
/** Ask every mounted balance display to re-read. Used after translation done/failed/refund and purchases. */
export function notifyBalanceChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BALANCE_CHANGED_EVENT));
}
/** Re-read the signed-in owner's balance on pageshow (including bfcache Back/Forward), tab return and balance events.
 *  Scoped to ["credits", userId] so another account's cache is never touched. */
export function useBalanceRefresh(userId: string | null | undefined) {
  const queryClient = useQueryClient();
  const [location] = useLocation();
  useEffect(() => {
    if (!userId) return;
    const refresh = () => { void queryClient.invalidateQueries({ queryKey: ["credits", userId], exact: true }); };
    refresh();
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("pageshow", refresh);
    window.addEventListener("popstate", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(BALANCE_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("popstate", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(BALANCE_CHANGED_EVENT, refresh);
    };
  }, [userId, queryClient, location]);
}
