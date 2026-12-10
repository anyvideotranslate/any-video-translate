import { type ReactNode } from "react";
import { Wrap } from "./shared";
const card = { padding: 28, borderRadius: 26, background: "#FFFFFF", display: "flex", flexDirection: "column", gap: 14 } as const;
const num = { width: 44, height: 44, borderRadius: 22, background: "#F4A62A", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, fontWeight: 700 } as const;
const h = { margin: "4px 0 0", fontSize: 25, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" } as const;
const p = { margin: 0, fontSize: 17, lineHeight: 1.55, color: "#6B6274" } as const;
function Step({ n, title, text, children }: { n: string; title: string; text: string; children: ReactNode }) {
  return (
    <article style={card}>
      <span style={num}>{n}</span>
      <h2 style={h}>{title}</h2>
      <p style={p}>{text}</p>
      <div style={{ marginTop: "auto", paddingTop: 10 }} aria-hidden="true">{children}</div>
    </article>
  );
}
const chip = (on: boolean) => ({ height: 40, padding: "0 16px", borderRadius: 20, background: on ? "#24173A" : "#FAF6F0", color: on ? "#FAF6F0" : "#24173A", display: "inline-flex", alignItems: "center", fontSize: 17, fontWeight: 600 }) as const;
export default function HowSteps() {
  return (
    <section style={{ padding: "0 0 clamp(56px, 8vw, 96px)" }}>
      <Wrap style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 18 }}>
        <Step n="1" title="Choose a video" text="From your gallery, files or straight from WhatsApp. Family clips, lectures, interviews and voice notes, up to 30 minutes.">
          <div style={{ minHeight: 96, padding: "12px 16px", boxSizing: "border-box", borderRadius: 18, border: "1.5px dashed #D9C7A8", background: "#FAF6F0", display: "flex", alignItems: "center", justifyContent: "center", gap: 12, fontSize: 16, fontWeight: 600 }}>
            <span style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 20, background: "#F4A62A", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#24173A" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
            </span>
            Choose a video or voice note
          </div>
        </Step>
        <Step n="2" title="Pick your language" text="Choose the language you want to hear. We detect the spoken language automatically, and you can change it if needed.">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {["English", "Español", "Français", "العربية", "हिन्दी"].map((l, i) => <span key={l} style={chip(i === 0)}>{l}</span>)}
          </div>
        </Step>
        <Step n="3" title="Listen" text="A natural voice speaks the translation with the original sound softly underneath, plus a transcript to read along.">
          <div style={{ minHeight: 96, padding: "12px 18px", boxSizing: "border-box", borderRadius: 18, background: "#24173A", color: "#FAF6F0", display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 22, background: "#F4A62A", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="#24173A"><path d="M8 5.5v13l11-6.5z" /></svg>
            </span>
            <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 13, color: "rgba(250,246,240,0.7)" }}>0:38 · natural English voice</span>
              <span style={{ fontSize: 17, fontWeight: 600 }}>“The house feels empty without you.”</span>
            </span>
          </div>
        </Step>
      </Wrap>
    </section>
  );
}
