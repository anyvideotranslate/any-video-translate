import SoftLink from "./SoftLink";

const STEPS = [
  { title: "Choose a video", note: "From your phone, files or WhatsApp" },
  { title: "Pick your language", note: "Understands 100+ languages" },
  { title: "Listen", note: "Watch their faces, not subtitles" },
];

export default function Steps() {
  return (
    <section style={{ padding: "clamp(56px, 8vw, 96px) 0 0" }}>
      <div style={{ width: "100%", maxWidth: "1200px", margin: "0 auto", padding: "0 clamp(20px, 5vw, 64px)", boxSizing: "border-box" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: "16px", marginBottom: "28px" }}>
          <h2 style={{ margin: "0", fontSize: "clamp(32px, 4vw, 50px)", lineHeight: "1.05", fontWeight: "700", fontStretch: "112%", letterSpacing: "-0.02em" }}>
            Three taps. Then just listen.
          </h2>
          <SoftLink to="/how-it-works" style={{ display: "inline-flex", alignItems: "center", gap: "8px", minHeight: "44px", fontSize: "17px", fontWeight: "700" }}>
            See how it works
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14"></path>
              <path d="M13 6l6 6-6 6"></path>
            </svg>
          </SoftLink>
        </div>
        <ol style={{ margin: "0", padding: "0", listStyle: "none", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "14px" }}>
          {STEPS.map((s, i) => (
            <li key={s.title} style={{ minWidth: 0, padding: "22px 24px", borderRadius: "22px", background: "#FFFFFF", display: "flex", alignItems: "center", gap: "16px" }}>
              <span style={{ width: "44px", height: "44px", flexShrink: 0, borderRadius: "22px", background: "#F4A62A", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "19px", fontWeight: "700" }}>
                {i + 1}
              </span>
              <span style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 }}>
                <span style={{ fontSize: "20px", fontWeight: "700" }}>{s.title}</span>
                <span style={{ fontSize: "16px", color: "#6B6274" }}>{s.note}</span>
              </span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
