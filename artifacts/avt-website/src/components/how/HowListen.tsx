import { Wrap, h2 } from "./shared";
const items = [
  ["For parents and grandparents", "No small text to squint at, in the language they’re most comfortable with."],
  ["For long lectures and training", "Listen to a 30-minute class like a podcast, while you take notes."],
  ["For moments that matter", "Birthdays, weddings and goodbyes keep their warmth when you hear them spoken."],
];
const bg = "radial-gradient(circle at 40% 40%, #7A5236 0%, #35223D 60%, #120B1C 100%)";
const frame = { position: "relative", aspectRatio: "16 / 10", borderRadius: 20, overflow: "hidden", background: bg } as const;
export default function HowListen() {
  return (
    <section style={{ background: "linear-gradient(160deg, #24173A 0%, #3D2763 100%)", padding: "clamp(64px, 9vw, 112px) 0" }}>
      <Wrap style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: "clamp(36px, 5vw, 72px)", alignItems: "center" }}>
        <div>
          <div style={{ marginBottom: "clamp(32px, 4vw, 52px)" }}>
            <h2 style={{ ...h2, color: "#FAF6F0" }}>Subtitles make you read. We let you listen.</h2>
            <p style={{ margin: "14px 0 0", maxWidth: 640, fontSize: "clamp(17px, 1.6vw, 20px)", lineHeight: 1.55, color: "rgba(250,246,240,0.75)" }}>
              Other apps put small text at the bottom of the screen. We give the words a real voice, so you can watch the people instead.
            </p>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            {items.map(([t, d]) => (
              <div key={t} style={{ display: "flex", gap: 14 }}>
                <span style={{ flexShrink: 0, marginTop: 2 }}>
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#F4A62A" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                </span>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ fontSize: 19, fontWeight: 700, color: "#FAF6F0" }}>{t}</span>
                  <span style={{ fontSize: 16, lineHeight: 1.5, color: "rgba(250,246,240,0.72)" }}>{d}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: 18 }}>
          <figure style={{ margin: 0, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={frame} aria-hidden="true">
              <span style={{ position: "absolute", left: "50%", bottom: 14, transform: "translateX(-50%)", maxWidth: "92%", boxSizing: "border-box", padding: "4px 8px", borderRadius: 4, background: "rgba(0,0,0,0.65)", color: "#FFFFFF", fontSize: 12, textAlign: "center" }}>The house feels empty without you.</span>
            </div>
            <figcaption style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 18, fontWeight: 700, color: "#FAF6F0" }}>Subtitles</span>
              <span style={{ fontSize: 15, color: "rgba(250,246,240,0.7)" }}>You read, and miss the moment.</span>
            </figcaption>
          </figure>
          <figure style={{ margin: 0, display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={frame} aria-hidden="true">
              <span style={{ position: "absolute", left: 14, bottom: 14, minHeight: 36, padding: "0 14px", borderRadius: 18, background: "#F4A62A", color: "#24173A", display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 700, whiteSpace: "nowrap" }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#24173A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 10v4h3.5l4.5 4V6L7.5 10z" /><path d="M16 9.5a3.5 3.5 0 0 1 0 5" /><path d="M18.5 7a7 7 0 0 1 0 10" /></svg>
                Speaking in English
              </span>
            </div>
            <figcaption style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ fontSize: 18, fontWeight: 700, color: "#FAF6F0" }}>Any Video Translate</span>
              <span style={{ fontSize: 15, color: "rgba(250,246,240,0.7)" }}>You listen, and watch them.</span>
            </figcaption>
          </figure>
        </div>
      </Wrap>
    </section>
  );
}
