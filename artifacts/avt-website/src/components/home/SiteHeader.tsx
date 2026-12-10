import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { UserButton, useAuth } from "@clerk/react";
import SoftLink from "./SoftLink";
import { MARKETING_ONLY } from "@/lib/hosting";
import { useCredits } from "@/lib/credits";
import { formatSeconds } from "@/lib/billing-format";

const APP_LINKS = [
  { to: "/translate", label: "Translate" },
  { to: "/library", label: "Library" },
];
const LINKS = [
  { to: "/how-it-works", label: "How it works" },
  { to: "/languages", label: "Languages" },
  { to: "/pricing", label: "Pricing" },
  { to: "/faq", label: "FAQ" },
];

export default function SiteHeader() {
  return MARKETING_ONLY ? <HeaderContents isSignedIn={false} /> : <AuthenticatedHeader />;
}

function AuthenticatedHeader() {
  const { isSignedIn } = useAuth();
  return <HeaderContents isSignedIn={!!isSignedIn} />;
}

function HeaderContents({ isSignedIn }: { isSignedIn: boolean }) {
  const [open, setOpen] = useState(false);
  const [loc] = useLocation();
  const links = isSignedIn ? [...APP_LINKS, ...LINKS.filter((l) => l.to !== "/faq")] : LINKS;
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [open]);
  const close = () => setOpen(false);
  return (
    <header className={"avt-header" + (isSignedIn ? " avt-header-auth" : "")}>
      <div className="avt-header-in">
        <SoftLink to="/" aria-label="Any Video Translate home" style={{ display: "flex", alignItems: "center", gap: "10px", textDecoration: "none", color: "#24173A", flexShrink: 0 }}>
          <svg className="avt-logo" width="38" height="38" viewBox="0 0 64 64" aria-hidden="true">
            <circle cx="32" cy="32" r="32" fill="#24173A"></circle>
            <rect x="10" y="14" width="30" height="22" rx="6" fill="#FAF6F0"></rect>
            <path d="M15 33 L15 42 L24 35 Z" fill="#FAF6F0"></path>
            <rect x="15" y="22" width="2.6" height="6" rx="1.3" fill="#F4A62A"></rect>
            <rect x="19.5" y="19" width="2.6" height="12" rx="1.3" fill="#F4A62A"></rect>
            <rect x="24" y="17.5" width="2.6" height="15" rx="1.3" fill="#F4A62A"></rect>
            <rect x="28.5" y="20.5" width="2.6" height="9" rx="1.3" fill="#F4A62A"></rect>
            <rect x="33" y="22.5" width="2.6" height="5" rx="1.3" fill="#F4A62A"></rect>
            <rect x="24" y="28" width="30" height="22" rx="6" fill="#F4A62A" stroke="#24173A" strokeWidth="3"></rect>
            <path d="M49 46 L49 56 L40 48 Z" fill="#F4A62A"></path>
            <rect x="29" y="34" width="18" height="2.8" rx="1.4" fill="#24173A"></rect>
            <rect x="29" y="40" width="12" height="2.8" rx="1.4" fill="#24173A"></rect>
          </svg>
          <span className="avt-brand">Any Video Translate</span>
        </SoftLink>
        <nav aria-label="Main" className="avt-nav-desktop">
          {links.map((l) => (
            <SoftLink key={l.to} to={l.to} ariaCurrent={loc === l.to ? "page" : undefined} style={{ fontSize: "16px", fontWeight: loc === l.to ? "700" : "500", color: "#24173A", textDecoration: "none", padding: "8px 0", borderBottom: loc === l.to ? "2px solid #F4A62A" : "2px solid transparent" }}>
              {l.label}
            </SoftLink>
          ))}
        </nav>
        <div className="avt-header-right">
          {isSignedIn ? <><HeaderBalance /><UserButton /></> : <SoftLink to="/sign-in" className="avt-signin-desktop" style={{ height: "46px", padding: "0 20px", boxSizing: "border-box", borderRadius: "23px", border: "1.5px solid #24173A", fontSize: "15px", fontWeight: "700", color: "#24173A", textDecoration: "none", display: "inline-flex", alignItems: "center", justifyContent: "center", whiteSpace: "nowrap" }}>
            Sign in
          </SoftLink>}
          <button
            ref={btn}
            type="button"
            className="avt-menu-btn"
            aria-expanded={open}
            aria-controls="avt-mobile-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
          </button>
        </div>
      </div>
      <nav id="avt-mobile-menu" aria-label="Menu" className={"avt-mobile-menu" + (open ? " is-open" : "")} hidden={!open} onClick={(event) => {
        if ((event.target as HTMLElement).closest("a")) close();
      }}>
        {!isSignedIn && <span onClick={close}>
          <SoftLink to="/sign-in" className="avt-signin-mobile" style={{ border: "1.5px solid #24173A", justifyContent: "center", borderRadius: 28, fontWeight: 700, whiteSpace: "nowrap" }}>
            Sign in
          </SoftLink>
        </span>}
        {links.map((l) => (
          <SoftLink key={l.to} to={l.to} ariaCurrent={loc === l.to ? "page" : undefined} style={{}}>
            <span onClick={close}>{l.label}</span>
          </SoftLink>
        ))}
      </nav>
    </header>
  );
}

function HeaderBalance() {
  const { credits, starter, maintenancePaused } = useCredits();
  const d = credits.data;
  // A failed welcome claim is never shown as a balance; the Minutes page offers the retry.
  const text = starter.isError && !maintenancePaused ? "Minutes unavailable" : d ? (d.unlimited ? "Unlimited" : formatSeconds(d.available)) : credits.isError ? "Minutes unavailable" : null;
  return (
    <Link href="/minutes" className="avt-balance" aria-label={starter.isError || credits.isError ? "Minutes unavailable. Open Minutes to retry" : d ? (d.unlimited ? "Unlimited minutes. Open Minutes" : `You have ${formatSeconds(d.available)}. Open Minutes`) : "Open Minutes"}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      {text === null ? <span className="avt-balance-skel" aria-hidden="true" /> : <span data-testid="header-balance">{text}</span>}
    </Link>
  );
}
