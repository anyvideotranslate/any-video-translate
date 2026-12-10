import SamplePlayer from "./SamplePlayer";
import { samplePair } from "@/lib/samples";
const SAMPLES = [
  { mood: "Joyful", pair: "Spanish → English", quote: "“Happy birthday, Mum! We miss you so much.”" },
  { mood: "Emotional", pair: "Tamil → English", quote: "“The house feels empty without you.”" },
  { mood: "Calm", pair: "Japanese → English", quote: "“Today we’ll look at how the heart pumps blood.”" },
];
const BARS = [10, 18, 26, 14, 22, 30, 16, 10, 24, 12, 20, 28, 14, 8, 18];

export default function Voices() {
  const anyPair = SAMPLES.some((x) => samplePair(x.mood));
  return (
    <>
      <section
        id="voices"
        style={{ background: "#FFFFFF", padding: "clamp(64px, 9vw, 112px) 0" }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "1200px",
            margin: "0 auto",
            padding: "0 clamp(20px, 5vw, 64px)",
            boxSizing: "border-box",
          }}
        >
          <div style={{ marginBottom: "clamp(32px, 4vw, 52px)" }}>
            <h2
              style={{
                margin: "0",
                fontSize: "clamp(32px, 4vw, 52px)",
                lineHeight: "1.05",
                color: "#24173A",
                fontWeight: "700",
                fontStretch: "112%",
                letterSpacing: "-0.02em",
              }}
            >
              Voices that sound like real people.
            </h2>
            <p
              style={{
                margin: "14px 0 0",
                maxWidth: "640px",
                fontSize: "clamp(17px, 1.6vw, 20px)",
                lineHeight: "1.55",
                color: "#6B6274",
              }}
            >
              Most translators read text out in a flat, robotic voice. We use a variety of the newest AI voices, so the translation keeps the rhythm, warmth and feeling of the person speaking.
            </p>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns:
                "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
              gap: "32px 28px",
            }}
          >
            <div
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <span
                style={{
                  width: "48px",
                  height: "48px",
                  borderRadius: "16px",
                  background: "#FCEBCB",
                  color: "#8A5300",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 10v4h3.5l4.5 4V6L7.5 10z"></path>
                  <path d="M16 9.5a3.5 3.5 0 0 1 0 5"></path>
                  <path d="M18.5 7a7 7 0 0 1 0 10"></path>
                </svg>
              </span>
              <h3
                style={{
                  margin: "4px 0 0",
                  fontSize: "22px",
                  fontWeight: "700",
                  fontStretch: "112%",
                  letterSpacing: "-0.02em",
                }}
              >
                Keeps the emotion
              </h3>
              <p
                style={{
                  margin: "0",
                  fontSize: "17px",
                  lineHeight: "1.55",
                  color: "#6B6274",
                }}
              >
                Laughter, tears and excitement come through in the translated
                voice, not just the words.
              </p>
            </div>
            <div
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <span
                style={{
                  width: "48px",
                  height: "48px",
                  borderRadius: "16px",
                  background: "#FCEBCB",
                  color: "#8A5300",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="8" r="4"></circle>
                  <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5"></path>
                </svg>
              </span>
              <h3
                style={{
                  margin: "4px 0 0",
                  fontSize: "22px",
                  fontWeight: "700",
                  fontStretch: "112%",
                  letterSpacing: "-0.02em",
                }}
              >
                One voice per person
              </h3>
              <p
                style={{
                  margin: "0",
                  fontSize: "17px",
                  lineHeight: "1.55",
                  color: "#6B6274",
                }}
              >
                Each speaker gets their own voice, matched to them, from the
                first word to the last.
              </p>
            </div>
            <div
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <span
                style={{
                  width: "48px",
                  height: "48px",
                  borderRadius: "16px",
                  background: "#FCEBCB",
                  color: "#8A5300",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 6h9"></path>
                  <path d="M8.5 4v2"></path>
                  <path d="M11 6c-.8 3.5-3 6-6 7.5"></path>
                  <path d="M6.5 9.5c1.2 1.8 2.8 3 4.5 3.5"></path>
                  <path d="M13 20l4-9 4 9"></path>
                  <path d="M14.3 17h5.4"></path>
                </svg>
              </span>
              <h3
                style={{
                  margin: "4px 0 0",
                  fontSize: "22px",
                  fontWeight: "700",
                  fontStretch: "112%",
                  letterSpacing: "-0.02em",
                }}
              >
                Natural rhythm
              </h3>
              <p
                style={{
                  margin: "0",
                  fontSize: "17px",
                  lineHeight: "1.55",
                  color: "#6B6274",
                }}
              >
                Pauses and emphasis in the right places, like someone actually
                talking to you.
              </p>
            </div>
            <div
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <span
                style={{
                  width: "48px",
                  height: "48px",
                  borderRadius: "16px",
                  background: "#FCEBCB",
                  color: "#8A5300",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"></path>
                  <path d="M10 21h4"></path>
                </svg>
              </span>
              <h3
                style={{
                  margin: "4px 0 0",
                  fontSize: "22px",
                  fontWeight: "700",
                  fontStretch: "112%",
                  letterSpacing: "-0.02em",
                }}
              >
                The original sound stays
              </h3>
              <p
                style={{
                  margin: "0",
                  fontSize: "17px",
                  lineHeight: "1.55",
                  color: "#6B6274",
                }}
              >
                Music, laughter and background noise play softly underneath, so
                the moment still feels real.
              </p>
            </div>
          </div>
          <div
            style={{
              marginTop: "clamp(40px, 5vw, 56px)",
              padding: "clamp(20px, 3vw, 28px)",
              borderRadius: "30px",
              background: "#FAF6F0",
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "baseline",
                gap: "8px",
                marginBottom: "18px",
              }}
            >
              <h3 style={{ margin: "0", fontSize: "24px", fontWeight: "700", fontStretch: "112%", letterSpacing: "-0.02em" }}>
                Hear the difference
              </h3>
              {!anyPair && (
                <span style={{ fontSize: "16px", color: "#6B6274" }}>
                  Sample coming soon
                </span>
              )}
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))",
                gap: "14px",
              }}
            >
              {SAMPLES.map((x) => (
                <article
                  key={x.mood}
                  style={{ minWidth: 0, padding: "22px", borderRadius: "24px", background: "#FFFFFF", display: "flex", flexDirection: "column", gap: "14px" }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 12px", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ padding: "4px 10px", borderRadius: "12px", background: "#FCEBCB", color: "#8A5300", fontSize: "16px", fontWeight: "700", whiteSpace: "nowrap" }}>
                      {x.mood}
                    </span>
                    <span style={{ fontSize: "16px", color: "#6B6274" }}>{x.pair}</span>
                  </div>
                  <p style={{ margin: "0", fontSize: "19px", lineHeight: "1.4", fontWeight: "600" }}>{x.quote}</p>
                  {(() => {
                    const p = samplePair(x.mood);
                    return p ? <SamplePlayer original={p.original} translated={p.translated} /> : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
                    <span aria-hidden="true" style={{ display: "flex", alignItems: "center", gap: "3px", overflow: "hidden", minWidth: 0, height: "30px" }}>
                      {BARS.map((h, k) => (
                        <span key={k} style={{ width: "4px", flexShrink: 0, height: h + "px", borderRadius: "2px", background: "#D9C7A8" }}></span>
                      ))}
                    </span>
                    <span style={{ fontSize: "16px", fontWeight: "700", color: "#6B6274" }}>Sample coming soon</span>
                  </div>
                    );
                  })()}
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
