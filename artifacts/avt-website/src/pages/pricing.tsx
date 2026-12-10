import { useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import SiteHeader from "@/components/home/SiteHeader";
import CallToAction from "@/components/home/CallToAction";
import SiteFooter from "@/components/home/SiteFooter";
import NoticeBar from "@/components/home/NoticeBar";
import { formatPackPrice, formatPerMinutePrice, type PriceCurrency } from "@/lib/price-format";

type Pack = { id: string; minutes: number; amount: number; currency: PriceCurrency };
export type PricingData = { source: string; country: string | null; currency: PriceCurrency; packs: Pack[]; message: string };
const FONT = "'Anek Latin','Anek Tamil','Anek Devanagari','Anek Malayalam','Anek Telugu','Anek Kannada','Anek Bangla','Anek Gujarati','Anek Gurmukhi',system-ui,sans-serif";
const wrap = { width: "100%", maxWidth: 1200, margin: "0 auto", padding: "0 clamp(20px, 5vw, 64px)", boxSizing: "border-box" as const };
const MUTED = "#6B6274";

export async function loadPricing(signal?: AbortSignal): Promise<PricingData> {
  const r = await fetch("/api/pricing", { signal, credentials: "include", headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error("Request failed (" + r.status + ")");
  const j = await r.json();
  if (JSON.stringify(j?.packs?.map((p: Pack) => p.minutes)) !== "[15,60,150,400]") {
    throw new Error("The published pricing service has not been updated to the current minute packs.");
  }
  if (!j || !Array.isArray(j.packs) || !["USD", "EUR", "GBP", "INR"].includes(j.currency) ||
    !j.packs.every((p: Pack) => p && typeof p.minutes === "number" && p.minutes > 0 && Number.isFinite(p.amount) && p.amount > 0 && p.currency === j.currency)) throw new Error("Unexpected response");
  return j as PricingData;
}

const items: { t: string; d: string; icon: ReactNode }[] = [
  { t: "1 minute of video = 1 minute", d: "Each video is rounded up to the next full minute. A 3:08 clip uses 4 minutes.", icon: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></> },
  { t: "Pay once, never expires", d: "No subscription and no monthly fee. Unused minutes stay in your account.", icon: <><circle cx="12" cy="12" r="8" /><path d="M12 8v8" /><path d="M9 10.5c0-1.2 1.3-2 3-2s3 .8 3 2-1.3 1.6-3 1.6-3 .6-3 1.8 1.3 2 3 2 3-.8 3-2" /></> },
  { t: "Only pay for success", d: "If a translation fails, the minutes go straight back to you.", icon: <><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" /><path d="M9 12l2 2 4-4" /></> },
  { t: "App and web, one balance", d: "Sign in on your phone or computer and use the same minutes anywhere.", icon: <><rect x="3" y="5" width="12" height="9" rx="2" /><rect x="15" y="9" width="6" height="11" rx="1.5" /><path d="M7 18h4" /></> },
];

export default function Pricing() {
  useEffect(() => { document.title = "Pricing | Any Video Translate"; }, []);
  const { data, error, isPending, isFetching, refetch } = useQuery({ queryKey: ["pricing", "country-only"], queryFn: ({ signal }) => loadPricing(signal), retry: false });
  const packs = data ? [...data.packs].sort((a, b) => a.minutes - b.minutes) : [];
  const best = packs.find((p) => p.minutes === 400) ?? null;
  const popular = packs.find((p) => p.minutes === 60) ?? null;

  return (
    <div className="avt-root">
      <SiteHeader />
      <main>
        <section style={{ padding: "clamp(48px, 7vw, 88px) 0 clamp(28px, 4vw, 44px)" }}>
          <div style={wrap}>
            <h1 style={{ margin: 0, fontSize: "clamp(42px, 5.5vw, 72px)", lineHeight: 1, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>Simple pricing</h1>
            <p style={{ margin: "18px 0 0", maxWidth: 680, fontSize: "clamp(18px, 1.8vw, 21px)", lineHeight: 1.55, color: MUTED }}>Pay once for the minutes you need. No subscription, no ads.</p>
          </div>
        </section>
        <section style={{ padding: "0 0 clamp(48px, 6vw, 72px)" }}>
          <div style={wrap}>
            {isPending && (
              <div role="status" aria-label="Loading prices" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: "22px 18px" }}>
                {[0, 1, 2, 3].map((i) => <div key={i} style={{ height: 250, borderRadius: 26, background: "#FFFFFF", border: "1px solid #ECE4D9" }} />)}
                <span style={{ fontSize: 16, color: MUTED }}>Loading prices…</span>
              </div>
            )}
            {error && (
              <div role="alert" style={{ padding: 22, borderRadius: 20, background: "#FFFFFF", border: "1px solid #ECE4D9" }}>
                <p style={{ margin: "0 0 14px", fontSize: 18 }}>We couldn’t load prices right now.</p>
                <button type="button" onClick={() => refetch()} disabled={isFetching} style={{ height: 48, padding: "0 24px", borderRadius: 24, border: "1.5px solid #24173A", background: "transparent", color: "#24173A", fontFamily: FONT, fontSize: 16, fontWeight: 700, cursor: "pointer" }}>Try again</button>
              </div>
            )}
            {data && (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 230px), 1fr))", gap: "22px 18px", opacity: isFetching ? 0.6 : 1 }}>
                  {packs.map((p) => {
                    const isPop = popular?.id === p.id, isBest = best?.id === p.id && !isPop;
                    return (
                      <article key={p.id} style={{ position: "relative", padding: "30px 24px 24px", borderRadius: 26, background: isPop ? "#FCEBCB" : "#FFFFFF", border: isPop ? "2px solid #F4A62A" : "1px solid #ECE4D9", display: "flex", flexDirection: "column", gap: 4 }}>
                        {(isPop || isBest) && (
                          <span style={{ position: "absolute", top: -13, left: 24, padding: "4px 10px", borderRadius: 12, background: isPop ? "#F4A62A" : "#24173A", color: isPop ? "#24173A" : "#FAF6F0", fontSize: 16, fontWeight: 700, whiteSpace: "nowrap" }}>{isPop ? "Most popular" : "Best value"}</span>
                        )}
                        <span style={{ fontSize: 52, lineHeight: 1, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>{p.minutes}</span>
                        <span style={{ fontSize: 16, color: MUTED }}>minutes</span>
                        <span style={{ marginTop: 18, fontSize: 26, fontWeight: 700 }}>{formatPackPrice(p.amount, p.currency)}</span>
                        <span style={{ fontSize: 16, color: MUTED }}>{formatPerMinutePrice(p.amount, p.minutes, p.currency)} per minute</span>
                        <button type="button" disabled aria-disabled="true" style={{ marginTop: 18, height: 48, borderRadius: 24, background: "transparent", border: "1.5px solid #ECE4D9", color: MUTED, fontFamily: FONT, fontSize: 16, fontWeight: 700, cursor: "not-allowed", whiteSpace: "nowrap" }}>Web purchases coming soon</button>
                      </article>
                    );
                  })}
                </div>
                <p style={{ margin: "18px 0 0", fontSize: 16, color: MUTED }}>{data.message}</p>
                <p style={{ margin: "6px 0 0", fontSize: 16, color: MUTED }}>Location-based prices are display estimates only. When web checkout is available, your verified card or billing country determines the charge. INR prices are only for Indian cards or Indian payment methods.</p>
              </>
            )}
          </div>
        </section>
        <section style={{ background: "#FFFFFF", padding: "clamp(64px, 9vw, 112px) 0" }}>
          <div style={wrap}>
            <h2 style={{ margin: "0 0 clamp(32px, 4vw, 52px)", fontSize: "clamp(32px, 4vw, 52px)", lineHeight: 1.05, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>How minutes work</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: 28 }}>
              {items.map((it) => (
                <div key={it.t} style={{ display: "flex", gap: 14 }}>
                  <span style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 14, background: "#FCEBCB", color: "#8A5300", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{it.icon}</svg>
                  </span>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontSize: 19, fontWeight: 700 }}>{it.t}</span>
                    <span style={{ fontSize: 16, lineHeight: 1.5, color: MUTED }}>{it.d}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <CallToAction description="Sign in to start translating in the app. Browser translation is coming soon." />
      </main>
      <SiteFooter />
      <NoticeBar />
    </div>
  );
}
