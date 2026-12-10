import { PLAY_STORE_URL, ANDROID_SOON_LABEL } from "@/lib/site-config";
import SoftLink from "./SoftLink";
export default function Hero() {
  return (
    <>
      <section
        style={{ padding: "clamp(40px, 7vw, 88px) 0 clamp(64px, 8vw, 104px)" }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "1200px",
            margin: "0 auto",
            padding: "0 clamp(20px, 5vw, 64px)",
            boxSizing: "border-box",
            display: "grid",
            gridTemplateColumns:
              "repeat(auto-fit, minmax(min(100%, 440px), 1fr))",
            gap: "clamp(36px, 5vw, 72px)",
            alignItems: "center",
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
            }}
          >
            <span
              style={{
                height: "36px",
                padding: "0 14px",
                borderRadius: "18px",
                background: "#FCEBCB",
                color: "#8A5300",
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "15px",
                fontWeight: "700",
              }}
            >
              <svg
                width="18"
                height="18"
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
              Understands 100+ languages
            </span>
            <h1
              style={{
                margin: "22px 0 0",
                fontSize: "clamp(44px, 6vw, 80px)",
                lineHeight: "0.98",
                fontWeight: "700",
                fontStretch: "112%",
                letterSpacing: "-0.02em",
              }}
            >
              A voice that sounds{" "}
              <span
                style={{
                  background: "linear-gradient(transparent 62%, #FCEBCB 62%)",
                  padding: "0 4px",
                }}
              >
                real and authentic.
              </span>
            </h1>
            <p
              style={{
                margin: "22px 0 0",
                maxWidth: "520px",
                fontSize: "clamp(18px, 1.8vw, 21px)",
                lineHeight: "1.55",
                color: "#6B6274",
              }}
            >
              <b style={{ color: "#24173A" }}>Translated like a local. Spoken like a local.</b> We turn what people say into your language and speak it back in a natural, authentic voice that keeps every laugh, pause and feeling. Not a robot. Not subtitles.
            </p>
            <div
              className="avt-actions"
              style={{
                marginTop: "32px",
                display: "flex",
                flexWrap: "wrap",
                gap: "12px",
              }}
            >
              <SoftLink
                to="/sign-in"
                style={{
                  height: "56px",
                  padding: "0 26px",
                  boxSizing: "border-box",
                  borderRadius: "28px",
                  background: "#F4A62A",
                  color: "#24173A",
                  border: "0",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "10px",
                  textDecoration: "none",
                  fontSize: "17px",
                  fontWeight: "700",
                  whiteSpace: "nowrap",
                }}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14"></path>
                  <path d="M13 6l6 6-6 6"></path>
                </svg>
                Start translating
              </SoftLink>
              {PLAY_STORE_URL ? (
              <a
                href={PLAY_STORE_URL}
                style={{
                  height: "56px",
                  padding: "0 26px",
                  boxSizing: "border-box",
                  borderRadius: "28px",
                  background: "transparent",
                  color: "#24173A",
                  border: "1.5px solid #24173A",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "10px",
                  textDecoration: "none",
                  fontSize: "17px",
                  fontWeight: "700",
                  whiteSpace: "nowrap",
                }}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="7" y="3" width="10" height="18" rx="2.5"></rect>
                  <path d="M11 18h2"></path>
                </svg>
                Get the Android app
              </a>
              ) : (
<span className="avt-soon" style={{ height: "56px", padding: "0 26px", boxSizing: "border-box", borderRadius: "28px", border: "1.5px dashed #6B6274", color: "#6B6274", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "17px", fontWeight: "700", whiteSpace: "nowrap" }}>{ANDROID_SOON_LABEL}</span>
              )}
            </div>
            <ul
              style={{
                margin: "22px 0 0",
                padding: 0,
                listStyle: "none",
                display: "flex",
                flexWrap: "wrap",
                gap: "10px",
              }}
            >
              {["No subscription", "No ads", "Multi-speaker voices", "Automatic gender detection*"].map((t) => (
                <li
                  key={t}
                  className="avt-pill"
                  style={{
                    height: "40px",
                    padding: "0 14px 0 10px",
                    borderRadius: "20px",
                    background: "#FFFFFF",
                    border: "1px solid #ECE4D9",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "8px",
                    fontSize: "15px",
                    fontWeight: 600,
                    color: "#24173A",
                    whiteSpace: "nowrap",
                  }}
                >
                  <span style={{ width: "22px", height: "22px", borderRadius: "11px", background: "#DFF1E7", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#2E7D5B" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <div
            role="img"
            aria-label="A Spanish birthday message turned into a natural English voice"
            style={{
              position: "relative",
              overflow: "hidden",
              borderRadius: "32px",
              background: "linear-gradient(160deg, #24173A 0%, #3D2763 100%)",
              padding: "clamp(24px, 4vw, 40px)",
              display: "flex",
              flexDirection: "column",
              gap: "18px",
              minHeight: "520px",
              boxSizing: "border-box",
            }}
          >
            <svg
              viewBox="0 0 400 400"
              aria-hidden="true"
              style={{
                position: "absolute",
                right: "-90px",
                top: "-90px",
                width: "420px",
                height: "420px",
                opacity: "0.18",
              }}
            >
              <circle
                cx="200"
                cy="200"
                r="60"
                fill="none"
                stroke="#F4A62A"
                strokeWidth="1.5"
               style={{ transformOrigin: "200px 200px", animation: "avtRing 6s ease-in-out 0.0s infinite" }}></circle>
              <circle
                cx="200"
                cy="200"
                r="110"
                fill="none"
                stroke="#F4A62A"
                strokeWidth="1.5"
               style={{ transformOrigin: "200px 200px", animation: "avtRing 6s ease-in-out 0.8s infinite" }}></circle>
              <circle
                cx="200"
                cy="200"
                r="160"
                fill="none"
                stroke="#F4A62A"
                strokeWidth="1.5"
               style={{ transformOrigin: "200px 200px", animation: "avtRing 6s ease-in-out 1.6s infinite" }}></circle>
              <circle
                cx="200"
                cy="200"
                r="200"
                fill="none"
                stroke="#F4A62A"
                strokeWidth="1.5"
               style={{ transformOrigin: "200px 200px", animation: "avtRing 6s ease-in-out 2.4000000000000004s infinite" }}></circle>
            </svg>
            <div
              style={{
                position: "relative",
                borderRadius: "22px",
                overflow: "hidden",
                aspectRatio: "16 / 10",
                background:
                  "radial-gradient(circle at 35% 40%, #8C5A33 0%, #3A2440 55%, #140D20 100%)",
              }}
            >
              <span
                style={{
                  position: "absolute",
                  left: "50%",
                  top: "45%",
                  margin: "-32px 0 0 -32px",
                  animation: "avtPulse 2.4s ease-in-out infinite",
                  width: "64px",
                  height: "64px",
                  borderRadius: "32px",
                  background: "rgba(250,246,240,0.92)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="#24173A"
                  aria-hidden="true"
                >
                  <path d="M8 5.5v13l11-6.5z"></path>
                </svg>
              </span>
              <span
                style={{
                  position: "absolute",
                  left: "18px",
                  right: "18px",
                  bottom: "16px",
                  height: "4px",
                  borderRadius: "2px",
                  background: "rgba(250,246,240,0.3)",
                  overflow: "hidden",
                }}
              >
                <span
                  style={{
                    display: "block",
                    width: "100%",
                    animation: "avtProgress 9s linear infinite",
                    height: "4px",
                    borderRadius: "2px",
                    background: "#F4A62A",
                  }}
                ></span>
              </span>
            </div>
            <div
              style={{
                position: "relative",
                alignSelf: "flex-start",
                maxWidth: "80%",
                marginTop: "-64px",
                marginLeft: "-6px",
                padding: "14px 18px",
                borderRadius: "22px 22px 22px 6px",
                background: "#FAF6F0",
                color: "#24173A",
                boxShadow: "0 12px 30px rgba(0,0,0,0.3)",
                animation: "avtBubbleA 9s ease-in-out infinite",
                display: "flex",
                flexDirection: "column",
                gap: "4px",
              }}
            >
              <span
                style={{
                  fontSize: "12px",
                  fontWeight: "600",
                  letterSpacing: "0.1em",
                  color: "#6B6274",
                }}
              >
                THEY SAID · SPANISH
              </span>
              <span style={{ fontSize: "21px", fontWeight: "600" }}>
                ¡Feliz cumpleaños, mamá! Te extrañamos mucho.
              </span>
            </div>
            <div
              style={{
                position: "relative",
                alignSelf: "flex-end",
                maxWidth: "80%",
                padding: "14px 18px",
                borderRadius: "22px 22px 6px 22px",
                background: "#F4A62A",
                color: "#24173A",
                boxShadow: "0 12px 30px rgba(0,0,0,0.3)",
                animation: "avtBubbleB 9s ease-in-out infinite",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  fontSize: "12px",
                  fontWeight: "600",
                  letterSpacing: "0.1em",
                }}
              >
                YOU HEAR · ENGLISH{" "}
                <span
                  style={{ display: "flex", alignItems: "center", gap: "2px", height: "16px" }}
                >
                  <span style={{ width: "3px", height: "6px", borderRadius: "2px", background: "#24173A", transformOrigin: "center", animation: "avtBar 0.9s ease-in-out 0.00s infinite" }}></span>
                  <span style={{ width: "3px", height: "12px", borderRadius: "2px", background: "#24173A", transformOrigin: "center", animation: "avtBar 0.9s ease-in-out 0.09s infinite" }}></span>
                  <span style={{ width: "3px", height: "16px", borderRadius: "2px", background: "#24173A", transformOrigin: "center", animation: "avtBar 0.9s ease-in-out 0.18s infinite" }}></span>
                  <span style={{ width: "3px", height: "9px", borderRadius: "2px", background: "#24173A", transformOrigin: "center", animation: "avtBar 0.9s ease-in-out 0.27s infinite" }}></span>
                  <span style={{ width: "3px", height: "14px", borderRadius: "2px", background: "#24173A", transformOrigin: "center", animation: "avtBar 0.9s ease-in-out 0.36s infinite" }}></span>
                  <span style={{ width: "3px", height: "7px", borderRadius: "2px", background: "#24173A", transformOrigin: "center", animation: "avtBar 0.9s ease-in-out 0.45s infinite" }}></span>
                </span>
              </span>
              <span style={{ fontSize: "23px", fontWeight: "700" }}>
                Happy birthday, Mum! We miss you so much.
              </span>
            </div>
            <div
              style={{
                position: "relative",
                alignSelf: "flex-start",
                height: "44px",
                padding: "0 16px",
                borderRadius: "22px",
                background: "rgba(250,246,240,0.12)",
                color: "#FAF6F0",
                display: "flex",
                alignItems: "center",
                gap: "12px",
                fontSize: "14px",
                fontWeight: "600",
              }}
            >
              <span
                style={{ display: "flex", alignItems: "center", gap: "3px", height: "26px" }}
              >
                <span style={{ width: "4px", height: "8px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.00s infinite" }}></span>
                <span style={{ width: "4px", height: "16px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.09s infinite" }}></span>
                <span style={{ width: "4px", height: "22px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.18s infinite" }}></span>
                <span style={{ width: "4px", height: "12px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.27s infinite" }}></span>
                <span style={{ width: "4px", height: "18px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.36s infinite" }}></span>
                <span style={{ width: "4px", height: "26px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.45s infinite" }}></span>
                <span style={{ width: "4px", height: "14px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.54s infinite" }}></span>
                <span style={{ width: "4px", height: "9px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.63s infinite" }}></span>
                <span style={{ width: "4px", height: "20px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.72s infinite" }}></span>
                <span style={{ width: "4px", height: "11px", borderRadius: "2px", background: "#F4A62A", transformOrigin: "center", animation: "avtBar 1.1s ease-in-out 0.81s infinite" }}></span>
              </span>
              Warm, natural voice. Same emotion.
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
