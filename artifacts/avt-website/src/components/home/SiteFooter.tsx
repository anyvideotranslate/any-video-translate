import { PLAY_STORE_URL, ANDROID_SOON_LABEL } from "@/lib/site-config";
import SoftLink from "./SoftLink";
export default function SiteFooter({ genderNote = false, variant }: { genderNote?: boolean; variant?: "home" }) {
  const home = variant === "home";
  return (
    <>
      <footer
        style={{
          flexGrow: "1",
          background: "#24173A",
          color: "#FAF6F0",
          padding: "56px 0 40px",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "1200px",
            margin: "0 auto",
            padding: "0 clamp(20px, 5vw, 64px)",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            gap: "40px",
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              gap: "36px",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                maxWidth: "320px",
              }}
            >
              <span
                style={{ display: "flex", alignItems: "center", gap: "10px" }}
              >
                <svg
                  width="40"
                  height="40"
                  viewBox="0 0 64 64"
                  aria-hidden="true"
                >
                  <circle cx="32" cy="32" r="32" fill="#3D2763"></circle>
                  <rect
                    x="10"
                    y="14"
                    width="30"
                    height="22"
                    rx="6"
                    fill="#FAF6F0"
                  ></rect>
                  <path d="M15 33 L15 42 L24 35 Z" fill="#FAF6F0"></path>
                  <rect
                    x="15"
                    y="22"
                    width="2.6"
                    height="6"
                    rx="1.3"
                    fill="#F4A62A"
                  ></rect>
                  <rect
                    x="19.5"
                    y="19"
                    width="2.6"
                    height="12"
                    rx="1.3"
                    fill="#F4A62A"
                  ></rect>
                  <rect
                    x="24"
                    y="17.5"
                    width="2.6"
                    height="15"
                    rx="1.3"
                    fill="#F4A62A"
                  ></rect>
                  <rect
                    x="28.5"
                    y="20.5"
                    width="2.6"
                    height="9"
                    rx="1.3"
                    fill="#F4A62A"
                  ></rect>
                  <rect
                    x="33"
                    y="22.5"
                    width="2.6"
                    height="5"
                    rx="1.3"
                    fill="#F4A62A"
                  ></rect>
                  <rect
                    x="24"
                    y="28"
                    width="30"
                    height="22"
                    rx="6"
                    fill="#F4A62A"
                    stroke="#3D2763"
                    strokeWidth="3"
                  ></rect>
                  <path d="M49 46 L49 56 L40 48 Z" fill="#F4A62A"></path>
                  <rect
                    x="29"
                    y="34"
                    width="18"
                    height="2.8"
                    rx="1.4"
                    fill="#3D2763"
                  ></rect>
                  <rect
                    x="29"
                    y="40"
                    width="12"
                    height="2.8"
                    rx="1.4"
                    fill="#3D2763"
                  ></rect>
                </svg>
                <span style={{ fontSize: "18px", fontWeight: "700" }}>
                  Any Video Translate
                </span>
              </span>
              <span
                style={{
                  fontSize: "16px",
                  lineHeight: "1.5",
                  color: "rgba(250,246,240,0.7)",
                }}
              >
                Hear any video in a voice that sounds real.
              </span>
              {home && genderNote && (
                <span style={{ fontSize: "13px", lineHeight: "1.5", color: "rgba(250,246,240,0.55)" }}>
                  *Each speaker’s voice is matched automatically. It’s right most of the time, but it can occasionally pick the wrong voice.
                </span>
              )}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "48px" }}>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <span
                  style={{
                    fontSize: "14px",
                    fontWeight: "700",
                    letterSpacing: "0.08em",
                    color: "rgba(250,246,240,0.6)",
                  }}
                >
                  PRODUCT
                </span>
                <SoftLink
                  to="/translate"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  Translate online
                </SoftLink>
{PLAY_STORE_URL ? (
<a href={PLAY_STORE_URL} style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}>Android app</a>
) : (
<span style={{ fontSize: "16px", color: "rgba(250,246,240,0.7)" }}>{ANDROID_SOON_LABEL}</span>
)}
                <SoftLink
                  to="/how-it-works"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  How it works
                </SoftLink>
                <SoftLink
                  to="/languages"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  Languages
                </SoftLink>
                <SoftLink
                  to="/pricing"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  Pricing
                </SoftLink>
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <span
                  style={{
                    fontSize: "14px",
                    fontWeight: "700",
                    letterSpacing: "0.08em",
                    color: "rgba(250,246,240,0.6)",
                  }}
                >
                  HELP
                </span>
                <SoftLink
                  to="/faq"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  FAQ
                </SoftLink>
                <a
                  href="mailto:hello@anyvideotranslate.com"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  hello@anyvideotranslate.com
                </a>
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <span
                  style={{
                    fontSize: "14px",
                    fontWeight: "700",
                    letterSpacing: "0.08em",
                    color: "rgba(250,246,240,0.6)",
                  }}
                >
                  LEGAL
                </span>
                <SoftLink
                  to="/privacy"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  Privacy policy
                </SoftLink>
                <SoftLink
                  to="/terms"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  Terms of use
                </SoftLink>
                {!home && <SoftLink
                  to="/refunds"
                  style={{
                    fontSize: "16px",
                    color: "#FAF6F0",
                    textDecoration: "none",
                  }}
                >
                  Refund policy
                </SoftLink>}
              </div>
            </div>
          </div>
          <span
            style={{
              paddingTop: "24px",
              borderTop: "1px solid rgba(250,246,240,0.15)",
              fontSize: "14px",
              color: "rgba(250,246,240,0.6)",
            }}
          >
            {home ? "© 2026 Any Video Translate" : "© 2026 Any Video Translate · Stockholm, Sweden · hello@anyvideotranslate.com"}
          </span>
          {!home && genderNote && (
            <span style={{ fontSize: "13px", lineHeight: "1.5", color: "rgba(250,246,240,0.55)" }}>
              *Each speaker’s voice is matched automatically. It’s right most of the time, but it can occasionally pick the wrong voice.
            </span>
          )}
        </div>
      </footer>
    </>
  );
}
