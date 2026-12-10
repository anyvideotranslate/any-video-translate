import { type ReactNode } from "react";
import SiteHeader from "./SiteHeader";
import SiteFooter from "./SiteFooter";

export type Section = { h: string; body: ReactNode };

export default function InfoPage({ title, intro, sections }: { title: string; intro: string; sections: Section[] }) {
  return (
    <div className="avt-root">
      <SiteHeader />
      <main style={{ width: "100%", maxWidth: 800, margin: "0 auto", padding: "56px clamp(20px, 5vw, 64px) 72px", boxSizing: "border-box" }}>
        <h1 style={{ fontSize: "clamp(34px, 6vw, 52px)", lineHeight: 1.1, margin: 0, fontWeight: 800 }}>{title}</h1>
        <div aria-hidden="true" style={{ width: 64, height: 5, borderRadius: 3, background: "#F4A62A", margin: "20px 0" }} />
        <p style={{ fontSize: 19, lineHeight: 1.6, margin: "0 0 32px", color: "rgba(36,23,58,0.8)" }}>{intro}</p>
        {sections.map((s) => (
          <section key={s.h} style={{ padding: "22px 0", borderTop: "1px solid rgba(36,23,58,0.15)" }}>
            <h2 style={{ fontSize: 22, margin: "0 0 10px", fontWeight: 700 }}>{s.h}</h2>
            <div style={{ fontSize: 17, lineHeight: 1.65, color: "rgba(36,23,58,0.85)" }}>{s.body}</div>
          </section>
        ))}
      </main>
      <SiteFooter />
    </div>
  );
}
export const Mail = () => (
  <a href="mailto:hello@anyvideotranslate.com" style={{ color: "#24173A", fontWeight: 700, textDecorationColor: "#F4A62A", textUnderlineOffset: 3 }}>hello@anyvideotranslate.com</a>
);
