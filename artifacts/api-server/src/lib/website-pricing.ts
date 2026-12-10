import { pool } from "@workspace/db";
import geoip from "geoip-lite";
import { isIP } from "node:net";
import type { Request } from "express";

export const CURRENCIES = ["USD", "EUR", "GBP", "INR"] as const;
export type Currency = typeof CURRENCIES[number];
export const PACK_MINUTES = [15, 60, 150, 400] as const;
export const PRICE_MESSAGE = "Prices may vary slightly at checkout";
const euroCountries = new Set([
  "AT", "AX", "BE", "BG", "CY", "DE", "EE", "ES", "FI", "FR",
  "GF", "GP", "GR", "HR", "IE", "IT", "LT", "LU", "LV",
  "MQ", "MT", "NL", "PT", "RE", "SI", "SK", "YT",
]);
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

export function normalizeCountry(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "ZZ" || code === "XX") return null;
  return regionNames.of(code) !== code ? code : null;
}

export function currencyForCountry(country: string | null): Currency {
  if (country === "IN") return "INR";
  if (country === "GB") return "GBP";
  if (country && euroCountries.has(country)) return "EUR";
  return "USD";
}

// A display-only estimate, never an authorization or checkout price decision.
// Prefer host-provided geo information; the local database covers other hosts.
// No visitor IP is stored or sent to an external geolocation service.
export function countryFromRequest(req: Request): string | null {
  for (const header of ["cf-ipcountry", "x-vercel-ip-country"]) {
    const country = normalizeCountry(req.header(header));
    if (country) return country;
  }
  const netlifyGeo = req.header("x-nf-geo");
  if (netlifyGeo && netlifyGeo.length < 4096) {
    try {
      const geo = JSON.parse(Buffer.from(netlifyGeo, "base64").toString("utf8"));
      const country = normalizeCountry(geo.country?.code);
      if (country) return country;
    } catch { /* Missing/invalid host metadata falls back to the local lookup. */ }
  }
  const forwarded = req.header("x-forwarded-for");
  const candidate = forwarded && forwarded.length < 2048
    ? forwarded.split(",")[0].trim()
    : req.socket.remoteAddress ?? "";
  const ip = candidate.replace(/^::ffff:/, "");
  if (!isIP(ip)) return null;
  return normalizeCountry(geoip.lookup(ip)?.country);
}

type PriceRow = { currency: string; minutes: number; amount: string };
export function pricingFromRows(rows: PriceRow[], country: string | null) {
  // Reject incomplete/invalid data instead of substituting illustrative prices.
  if (rows.length !== CURRENCIES.length * PACK_MINUTES.length ||
      new Set(rows.map(r => `${r.currency}:${r.minutes}`)).size !== rows.length ||
      rows.some(r => !CURRENCIES.includes(r.currency as Currency) ||
        !PACK_MINUTES.includes(r.minutes as typeof PACK_MINUTES[number]) ||
        !Number.isFinite(Number(r.amount)) || Number(r.amount) <= 0)) {
    throw new Error("Website price table is incomplete or invalid");
  }
  const currency = currencyForCountry(country);
  return {
    source: "website_price_table" as const, country, currency,
    message: PRICE_MESSAGE,
    packs: PACK_MINUTES.map(minutes => {
      const row = rows.find(r => r.currency === currency && r.minutes === minutes)!;
      return { id: `web_minutes_${minutes}`, minutes, amount: Number(row.amount), currency };
    }),
  };
}

let cached: { rows: PriceRow[]; until: number } | undefined;
let pending: Promise<PriceRow[]> | undefined;
export async function getWebsitePricing(country: string | null) {
  if (!cached || cached.until <= Date.now()) {
    pending ??= pool.query<PriceRow>(
      "SELECT currency, minutes, amount FROM website_prices WHERE minutes IN (15, 60, 150, 400) ORDER BY currency, minutes",
    ).then(({ rows }) => {
      pricingFromRows(rows, null); // Validate before caching.
      cached = { rows, until: Date.now() + 30_000 };
      return rows;
    }).finally(() => { pending = undefined; });
    await pending;
  }
  return pricingFromRows(cached!.rows, country);
}
