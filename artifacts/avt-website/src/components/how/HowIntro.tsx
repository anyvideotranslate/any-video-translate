import { Wrap } from "./shared";
export default function HowIntro() {
  return (
    <section style={{ padding: "clamp(48px, 7vw, 88px) 0 clamp(28px, 4vw, 44px)" }}>
      <Wrap>
        <h1 style={{ margin: 0, fontSize: "clamp(42px, 5.5vw, 72px)", lineHeight: 1, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" }}>How it works</h1>
        <p style={{ margin: "18px 0 0", maxWidth: 680, fontSize: "clamp(18px, 1.8vw, 21px)", lineHeight: 1.55, color: "#6B6274" }}>
          Choose a video, pick a language, and listen. Here’s what happens in between, and why it sounds so natural.
        </p>
      </Wrap>
    </section>
  );
}
