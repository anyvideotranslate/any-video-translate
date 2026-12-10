import { type ReactNode } from "react";
import { Wrap, h2 } from "./shared";
const items: [string, string, ReactNode][] = [
  ["Deleted after you watch", "Translations are removed from our servers 24 hours after they’re ready, or straight away if you choose. Download the ones you want to keep.", <><path d="M5 7h14" /><path d="M10 7V5h4v2" /><path d="M7 7l1 13h8l1-13" /></>],
  ["Never sold or shared", "We don’t sell your videos or use them for advertising. They’re only processed to make your translation.", <><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" /><path d="M9 12l2 2 4-4" /></>],
  ["Your minutes, everywhere", "Sign in once with Google or your email, and your minutes work in the app and in the browser.", <><circle cx="12" cy="8" r="4" /><path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" /></>],
];
export default function HowPrivacy() {
  return (
    <section id="privacy" style={{ background: "#FFFFFF", padding: "clamp(64px, 9vw, 112px) 0" }}>
      <Wrap>
        <div style={{ marginBottom: "clamp(32px, 4vw, 52px)" }}>
          <h2 style={{ ...h2, color: "#24173A" }}>Your videos stay yours.</h2>
          <p style={{ margin: "14px 0 0", maxWidth: 640, fontSize: "clamp(17px, 1.6vw, 20px)", lineHeight: 1.55, color: "#6B6274" }}>Built for private moments, not for publishing.</p>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 18 }}>
          {items.map(([t, d, icon]) => (
            <article key={t} style={{ padding: 28, borderRadius: 26, border: "1px solid #ECE4D9", display: "flex", flexDirection: "column", gap: 12 }}>
              <span style={{ width: 48, height: 48, borderRadius: 16, background: "#DFF1E7", color: "#2E7D5B", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
              </span>
              <h3 style={{ margin: "6px 0 0", fontSize: 23, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>{t}</h3>
              <p style={{ margin: 0, fontSize: 17, lineHeight: 1.55, color: "#6B6274" }}>{d}</p>
            </article>
          ))}
        </div>
      </Wrap>
    </section>
  );
}
