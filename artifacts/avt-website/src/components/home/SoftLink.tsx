import { type CSSProperties, type ReactNode } from "react";
import { Link } from "wouter";
import { notify } from "./notice";

const LABELS: Record<string, string> = {
  "/how-it-works": "The How it works page",
  "/languages": "The Languages page",
  "/pricing": "The Pricing page",
  "/faq": "The FAQ page",
  "/translate": "The online translator",
  "/sign-in": "Sign in",
  "/privacy": "The Privacy policy page",
  "/terms": "The Terms of use page",
  "google-play":
    "The Android app is coming soon to Google Play and is not published yet",
};

export default function SoftLink({
  to,
  className,
  style,
  children,
  ariaCurrent,
}: {
  to: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  ariaCurrent?: "page";
}) {
  if (to === "/" || to === "/sign-in" || to === "/how-it-works" || to === "/languages" || to === "/pricing" || to === "/translate" || to === "/library" || to === "/faq" || to === "/privacy" || to === "/terms" || to === "/refunds")
    return (
      <Link href={to} className={className} style={style} aria-current={ariaCurrent}>
        {children}
      </Link>
    );
  return (
    <a
      href={to.startsWith("/") ? to : "#google-play"}
      className={className}
      style={style}
      onClick={(e) => {
        e.preventDefault();
        const l = LABELS[to];
        notify(
          to === "google-play"
            ? `${l}.`
            : `${l} is not built yet. Coming soon.`,
        );
      }}
    >
      {children}
    </a>
  );
}
