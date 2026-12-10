import { Fragment, type ReactNode } from "react";
import { useAuth } from "@clerk/react";
import { Redirect } from "wouter";
import SiteHeader from "@/components/home/SiteHeader";
import SiteFooter from "@/components/home/SiteFooter";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="avt-root">
      <SiteHeader />
      <main className="avt-wrap avt-page" style={{ flexGrow: 0 }}>{children}</main>
      <SiteFooter />
    </div>
  );
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId } = useAuth();
  if (!isLoaded)
    return (
      <AppShell>
        <div role="status" aria-live="polite" className="avt-skel" style={{ minHeight: 240 }}>
          <span style={{ position: "absolute", left: -9999 }}>Loading your account</span>
        </div>
      </AppShell>
    );
  if (!isSignedIn) return <Redirect to="/sign-in" />;
  return <Fragment key={userId}>{children}</Fragment>;
}
