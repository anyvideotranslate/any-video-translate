import { type ReactNode } from "react";
export const wrap = { width: "100%", maxWidth: "1200px", margin: "0 auto", padding: "0 clamp(20px, 5vw, 64px)", boxSizing: "border-box" } as const;
export const h2 = { margin: 0, fontSize: "clamp(32px, 4vw, 52px)", lineHeight: 1.05, fontWeight: 700, fontStretch: "112%", letterSpacing: "-0.02em" } as const;
export function Wrap({ children, style }: { children: ReactNode; style?: React.CSSProperties }) {
  return <div style={{ ...wrap, ...style }}>{children}</div>;
}
