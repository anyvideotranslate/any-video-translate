import { SignIn } from "@clerk/react";
import SiteHeader from "@/components/home/SiteHeader";
import SiteFooter from "@/components/home/SiteFooter";

const base = import.meta.env.BASE_URL.replace(/\/$/, "");

export default function SignInPage() {
  return (
    <div className="avt-root">
      <SiteHeader />
      <main style={{ padding: "clamp(32px, 6vw, 72px) 16px", display: "flex", flexDirection: "column", alignItems: "center", gap: 20 }}>
        <h1 className="avt-h1" style={{ textAlign: "center", fontSize: "clamp(30px,5vw,44px)" }}>Sign in to translate</h1>
        <p className="avt-muted" style={{ margin: 0, fontSize: 18, textAlign: "center", maxWidth: 440 }}>Use the same account as the Android app and your minutes are already here.</p>
        <SignIn routing="path" path={`${base}/sign-in`} fallbackRedirectUrl={`${base}/translate`} forceRedirectUrl={`${base}/translate`} appearance={{ variables: { colorPrimary: "#24173A", colorBackground: "#FFFFFF", colorForeground: "#24173A", borderRadius: "14px" } }} />
      </main>
      <SiteFooter />
    </div>
  );
}
