import { useEffect, useState } from "react";
import { Link } from "wouter";

// EU + EEA. Unknown geolocation shows the notice rather than hiding it.
const EUROPE = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO".split(" "));
const ACK = "avt-essential-cookie-notice-v1";
export default function CookieNotice() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    try { if (localStorage.getItem(ACK)) return; } catch { /* Notice still works if browser storage is disabled. */ }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    fetch("/api/pricing", { signal: controller.signal, headers: { Accept: "application/json" } })
      .then(r => { if (!r.ok) throw Error("Location unavailable"); return r.json(); })
      .then(data => { if (!disposed) setVisible(!data.country || EUROPE.has(data.country)); })
      .catch(() => { if (!disposed) setVisible(true); })
      .finally(() => clearTimeout(timer));
    let disposed = false;
    return () => { disposed = true; clearTimeout(timer); controller.abort(); };
  }, []);
  if (!visible) return null;
  return <aside aria-label="Essential sign-in cookies" className="avt-cookie-notice">
    <p>We use essential sign-in cookies to keep you securely signed in. This notice does not enable optional tracking. <Link href="/privacy">Privacy policy</Link></p>
    <button type="button" onClick={() => {
      try { localStorage.setItem(ACK, "acknowledged"); } catch { /* Dismiss for this visit. */ }
      setVisible(false);
    }}>Got it</button>
  </aside>;
}
