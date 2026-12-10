import { PLAY_STORE_URL, ANDROID_SOON_LABEL } from "@/lib/site-config";
import SoftLink from "./SoftLink";
export default function CallToAction({ description = "Sign in and try it free, in your browser or in the app." }: { description?: string }) {
  return (
    <>
      <section style={{ padding: "clamp(56px, 8vw, 96px) 0" }}>
        <div
          style={{
            width: "100%",
            maxWidth: "1200px",
            margin: "0 auto",
            padding: "0 clamp(20px, 5vw, 64px)",
            boxSizing: "border-box",
          }}
        >
          <div
            style={{
              position: "relative",
              overflow: "hidden",
              padding: "clamp(36px, 6vw, 64px)",
              borderRadius: "36px",
              background: "linear-gradient(160deg, #24173A 0%, #3D2763 100%)",
              color: "#FAF6F0",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "32px",
            }}
          >
            <div style={{ maxWidth: "600px" }}>
              <h2
                style={{
                  margin: "0",
                  fontSize: "clamp(32px, 4vw, 50px)",
                  lineHeight: "1.05",
                  fontWeight: "700",
                  fontStretch: "112%",
                  letterSpacing: "-0.02em",
                }}
              >
                Got a video you can’t understand?
              </h2>
              <p
                style={{
                  margin: "14px 0 0",
                  fontSize: "19px",
                  lineHeight: "1.5",
                  color: "rgba(250,246,240,0.75)",
                }}
              >
                {description}
              </p>
            </div>
            <div className="avt-actions" style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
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
                  display: "inline-flex",
                  alignItems: "center",
                  height: 56,
                }}
              >
                <img
                  src={`${import.meta.env.BASE_URL}google-play-badge.png`}
                  alt="Get it on Google Play"
                  style={{ height: 56, width: "auto", display: "block" }}
                />
              </a>
              ) : (
<span className="avt-soon" style={{ height: "56px", padding: "0 26px", boxSizing: "border-box", borderRadius: "28px", border: "1.5px dashed rgba(250,246,240,0.5)", color: "rgba(250,246,240,0.75)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "17px", fontWeight: "700", whiteSpace: "nowrap" }}>{ANDROID_SOON_LABEL}</span>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
