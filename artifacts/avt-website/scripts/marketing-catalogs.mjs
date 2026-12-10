import fs from "node:fs/promises";

export const snapshotPath = new URL("./marketing-catalogs.json", import.meta.url);

export function validateCatalogs({ pricing, languages }) {
  if (pricing?.currency !== "USD" ||
      JSON.stringify(pricing.packs?.map(p => p.minutes)) !== "[15,60,150,400]" ||
      !pricing.packs.every(p => p.currency === "USD" && Number.isFinite(p.amount) && p.amount > 0) ||
      !Array.isArray(languages?.languages) || !languages.languages.length ||
      !languages.languages.every(l => typeof l.code === "string" && typeof l.name === "string" &&
        typeof l.native === "string" && typeof l.voiceAvailable === "boolean") ||
      !Array.isArray(languages.regions) || !languages.regions.length) {
    throw Error("Static marketing build requires the approved USD packs (15/60/150/400) and configured language availability. Refresh the public catalog snapshot after approved catalog changes.");
  }
  return { pricing, languages };
}

export async function fetchCatalogs(origin, fetchImpl = fetch) {
  const url = new URL(origin);
  if (url.username || url.password) throw Error("Public catalog origins must not contain credentials.");
  async function catalog(endpoint, headers = {}) {
    const response = await fetchImpl(new URL(endpoint, url), {
      headers, signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw Error(`Static marketing build failed: ${endpoint} returned ${response.status}`);
    return response.json();
  }
  const [pricing, languages] = await Promise.all([
    catalog("/api/pricing", { "cf-ipcountry": "US" }), catalog("/api/languages"),
  ]);
  return validateCatalogs({ pricing, languages });
}

export async function loadCatalogs({ origin, file = snapshotPath, fetchImpl = fetch } = {}) {
  // An explicit origin is a strict live check (used by the Netlify release).
  // Ordinary Replit builds use the checked-in real public catalog, not a
  // development server or the previous deployment they are replacing.
  if (origin) return fetchCatalogs(origin, fetchImpl);
  const snapshot = JSON.parse(await fs.readFile(file, "utf8"));
  if (snapshot.schemaVersion !== 1 || !snapshot.capturedAt) {
    throw Error("Missing public catalog snapshot provenance. Run catalog:refresh.");
  }
  return validateCatalogs(snapshot);
}
