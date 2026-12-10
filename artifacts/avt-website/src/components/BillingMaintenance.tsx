import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";

const MESSAGE = "We’re upgrading billing. Translations will be back in a few minutes.";

export function useBillingAvailability() {
  return useQuery({
    queryKey: ["billing-availability"],
    queryFn: async () => {
      const response = await fetch("/api/billing/status", { headers: { Accept: "application/json" }, cache: "no-store" });
      const data = await response.json();
      if (typeof data?.paused !== "boolean") throw new Error("Billing availability could not be checked.");
      return { paused: data.paused as boolean };
    },
    staleTime: 5_000, refetchInterval: 5_000, retry: false,
  });
}

// Not a site-wide maintenance screen: public marketing, authentication and
// library routes are deliberately left alone.
export default function BillingMaintenance() {
  const [location] = useLocation();
  const status = useBillingAvailability();
  if (!["/translate", "/minutes"].includes(location) || !status.data?.paused) return null;
  return <aside role="status" aria-live="polite" data-testid="billing-maintenance"
    style={{ margin: "16px auto", padding: "18px 22px", maxWidth: 1120, boxSizing: "border-box",
      borderRadius: 16, background: "#FCEBCB", color: "#24173A", fontSize: 16, lineHeight: 1.5 }}>
    <strong>{MESSAGE}</strong>
    <div>Your balance is safe. Sign-in and saved translations are still available. Purchases are temporarily paused.</div>
  </aside>;
}
