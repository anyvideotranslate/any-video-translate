import { Link } from "wouter";
import SiteHeader from "@/components/home/SiteHeader";
import SiteFooter from "@/components/home/SiteFooter";

export default function NotFound() {
  return (
    <div className="avt-root">
      <SiteHeader />
      <main style={{ maxWidth: 800, margin: "0 auto", padding: "88px clamp(20px, 5vw, 64px)", boxSizing: "border-box", width: "100%" }}>
        <p style={{ fontSize: 16, fontWeight: 700, letterSpacing: "0.08em", color: "#B36F00", margin: 0 }}>404</p>
        <h1 style={{ fontSize: "clamp(34px, 6vw, 52px)", margin: "8px 0 16px", fontWeight: 800, lineHeight: 1.1 }}>This page isn’t here.</h1>
        <p style={{ fontSize: 19, lineHeight: 1.6, margin: "0 0 28px" }}>The link may be old or mistyped.</p>
        <Link href="/" style={{ display: "inline-block", background: "#F4A62A", color: "#24173A", fontWeight: 700, fontSize: 17, padding: "14px 28px", borderRadius: 999, textDecoration: "none" }}>Back to home</Link>
      </main>
      <SiteFooter />
    </div>
  );
}
