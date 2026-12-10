import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import AuthGate, { AppShell } from "@/components/translate/AuthGate";
import { loadPricing } from "@/pages/pricing";
import { formatPackPrice, formatPerMinutePrice } from "@/lib/price-format";
import { useCredits, useCreditHistory, minutesWord, signedMinutes, type HistoryItem } from "@/lib/credits";
import { formatSeconds, signedSeconds } from "@/lib/billing-format";
import TesterCodeForm from "@/components/TesterCodeForm";

const MUTED = "#6B6274";

function fmtDate(s: string) {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

const STATUS_STYLE: Record<HistoryItem["status"], { bg: string; fg: string }> = {
  Completed: { bg: "#E3F0E1", fg: "#1F5130" },
  Failed: { bg: "#F8DDDD", fg: "#7A1F1F" },
  Cancelled: { bg: "#ECE4D9", fg: "#4A4152" },
  Refunded: { bg: "#FCEBCB", fg: "#5E3900" },
};

function Balance() {
  const { credits, starter, maintenancePaused } = useCredits();
  const d = starter.isError && !maintenancePaused ? undefined : credits.data;
  return (
    <section data-testid="minutes-balance" style={{ padding: "26px 28px", borderRadius: 28, background: "#24173A", color: "#FAF6F0", display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 15, color: "rgba(250,246,240,0.72)" }}>You have</span>
      {starter.isError && !maintenancePaused ? (
        <div role="alert" style={{ fontSize: 16, color: "#FFD9D6" }}>We could not check your welcome minutes, so your balance is not shown yet. <button type="button" className="avt-linkbtn" style={{ color: "#F4A62A" }} onClick={() => starter.refetch()}>Try again</button></div>
      ) : (starter.isPending && !maintenancePaused) || credits.isPending ? (
        <span role="status" aria-label="Loading your balance" style={{ display: "block", width: 140, height: 52, borderRadius: 26, background: "rgba(250,246,240,0.16)" }} />
      ) : credits.isError ? (
        <div role="alert" style={{ fontSize: 16, color: "#FFD9D6" }}>We could not load your minutes. <button type="button" className="avt-linkbtn" style={{ color: "#F4A62A" }} onClick={() => credits.refetch()}>Try again</button></div>
      ) : d?.unlimited ? (
        <span style={{ fontSize: 44, fontWeight: 700, fontStretch: "112%", color: "#F4A62A" }}>Unlimited minutes</span>
      ) : d ? (
        <span style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <span style={{ fontSize: 64, lineHeight: 1, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em", color: "#F4A62A", fontVariantNumeric: "tabular-nums" }}>{formatSeconds(d.available)}</span>
          <span style={{ fontSize: 20, fontWeight: 600 }}>minutes</span>
        </span>
      ) : null}
      {!!d && d.reserved > 0 && <span style={{ fontSize: 14, color: "rgba(250,246,240,0.72)" }}>{formatSeconds(d.reserved)} reserved for unfinished translations. Not charged yet.</span>}
      <span style={{ fontSize: 14, color: "rgba(250,246,240,0.72)" }}>One balance on the web and in the Android app. Standard minutes never expire.</span>
      <TesterCodeForm />
    </section>
  );
}

function Packs() {
  const pricing = useQuery({ queryKey: ["pricing", "country-only"], queryFn: ({ signal }) => loadPricing(signal), retry: false });
  const packs = pricing.data ? [...pricing.data.packs].sort((a, b) => a.minutes - b.minutes) : [];
  return (
    <section aria-labelledby="buy-h" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <h2 id="buy-h" style={{ margin: 0, fontSize: 26, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>Buy minutes</h2>
      {pricing.isPending ? (
        <div role="status" aria-label="Loading prices" className="avt-min-packs">{[0, 1, 2, 3].map((i) => <div key={i} className="avt-skel" style={{ minHeight: 170 }} />)}</div>
      ) : pricing.isError ? (
        <div role="alert" className="avt-alert">We could not load prices right now. <button type="button" className="avt-linkbtn" onClick={() => pricing.refetch()}>Try again</button></div>
      ) : (
        <>
          <div className="avt-min-packs">
            {packs.map((p) => {
              const pop = p.minutes === 60;
              return (
                <article key={p.id} data-testid={`pack-${p.minutes}`} style={{ position: "relative", padding: "22px 20px 18px", borderRadius: 22, background: pop ? "#FCEBCB" : "#fff", border: pop ? "2px solid #F4A62A" : "1px solid #ECE4D9", display: "flex", flexDirection: "column", gap: 2 }}>
                  {(pop || p.minutes === 400) && <span style={{ position: "absolute", top: -11, left: 18, padding: "2px 9px", borderRadius: 10, background: pop ? "#F4A62A" : "#24173A", color: pop ? "#24173A" : "#FAF6F0", fontSize: 13, fontWeight: 700 }}>{pop ? "Most popular" : "Best value"}</span>}
                  <span style={{ fontSize: 40, lineHeight: 1, fontWeight: 700, fontStretch: "112%" }}>{p.minutes}</span>
                  <span style={{ fontSize: 15, color: MUTED }}>minutes</span>
                  <span style={{ marginTop: 12, fontSize: 22, fontWeight: 700 }}>{formatPackPrice(p.amount, p.currency)}</span>
                  <span style={{ fontSize: 14, color: MUTED }}>{formatPerMinutePrice(p.amount, p.minutes, p.currency)} per minute</span>
                  {/* Web checkout availability is unchanged: not offered on the web yet. */}
                  <button type="button" disabled aria-disabled="true" style={{ marginTop: 14, minHeight: 44, width: "100%", boxSizing: "border-box", whiteSpace: "normal", padding: "6px 12px", lineHeight: 1.25, borderRadius: 22, background: "transparent", border: "1.5px solid #ECE4D9", color: MUTED, fontFamily: "inherit", fontSize: 15, fontWeight: 700, cursor: "not-allowed" }}>Web purchases coming soon</button>
                </article>
              );
            })}
          </div>
          {pricing.data?.message && <p style={{ margin: 0, fontSize: 15, color: MUTED }}>{pricing.data.message}</p>}
          <p style={{ margin: 0, fontSize: 15, color: MUTED }}>Prices shown for your location are estimates. You can buy these packs today in the Android app through Google Play, and they appear here in the same balance.</p>
        </>
      )}
    </section>
  );
}

function HistoryList() {
  const h = useCreditHistory();
  return (
    <section aria-labelledby="hist-h" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <h2 id="hist-h" style={{ margin: 0, fontSize: 26, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>History</h2>
      {h.isPending ? (
        <div role="status" aria-label="Loading history" style={{ display: "flex", flexDirection: "column", gap: 8 }}>{[0, 1, 2].map((i) => <div key={i} className="avt-skel" style={{ minHeight: 64 }} />)}</div>
      ) : h.isError ? (
        <div role="alert" className="avt-alert">We could not load your history. <button type="button" className="avt-linkbtn" onClick={() => h.refetch()}>Try again</button></div>
      ) : (
        <>
          {!h.data.purchaseHistoryAvailable && <div className="avt-info" data-testid="purchase-history-unavailable">Purchase records are not available right now. Your balance above is up to date.</div>}
          {h.data.items.length === 0 ? (
            <div data-testid="history-empty" style={{ padding: "28px 22px", borderRadius: 22, border: "1.5px dashed #ECE4D9", textAlign: "center", color: MUTED, fontSize: 16 }}>
              <div style={{ fontWeight: 700, color: "#24173A", fontSize: 18, marginBottom: 4 }}>Nothing here yet</div>
              Purchases, translations and refunds will show up here.
            </div>
          ) : (
            <ul data-testid="history-list" style={{ listStyle: "none", margin: 0, padding: 0, background: "#fff", borderRadius: 22, overflow: "hidden" }}>
              {h.data.items.map((it, i) => {
                const st = STATUS_STYLE[it.status];
                return (
                  <li key={`${it.reference}-${i}`} className="avt-hist-row" style={{ borderTop: i ? "1px solid #F1EAE0" : 0 }}>
                    <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 16, fontWeight: 700, overflowWrap: "anywhere" }}>{it.description}</span>
                      <span style={{ fontSize: 13, color: MUTED, overflowWrap: "anywhere" }}>{fmtDate(it.date)} · Ref {it.reference}</span>
                    </div>
                    <span style={{ padding: "3px 10px", borderRadius: 10, background: st.bg, color: st.fg, fontSize: 13, fontWeight: 700, justifySelf: "start" }}>{it.status}</span>
                    <span aria-label={it.entryType === "conversion" ? "Balance preserved" : `${signedSeconds(it.minutes)} · ${it.description}`} style={{ fontSize: 18, fontWeight: 700, fontVariantNumeric: "tabular-nums", color: it.minutes > 0 ? "#1F5130" : "#24173A", textAlign: "right", whiteSpace: "nowrap" }}>{it.entryType === "conversion" ? "—" : signedSeconds(it.minutes)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export default function Minutes() {
  useEffect(() => { document.title = "Minutes | Any Video Translate"; }, []);
  return (
    <AuthGate>
      <AppShell>
        <div style={{ display: "flex", flexDirection: "column", gap: 34, maxWidth: 920 }}>
          <h1 style={{ margin: 0, fontSize: "clamp(36px, 4.5vw, 56px)", lineHeight: 1, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>Minutes</h1>
          <Balance />
          <Packs />
          <HistoryList />
        </div>
      </AppShell>
    </AuthGate>
  );
}
