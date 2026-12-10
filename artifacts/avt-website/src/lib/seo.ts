// Approved final website address. The domain currently hosts the old Netlify site.
export const SITE_URL = "https://anyvideotranslate.com";
// Keep shared assets reachable on the published build until Netlify is replaced.
export const PUBLIC_ASSET_URL = (import.meta.env.VITE_PUBLIC_ASSET_URL ||
  "https://plum-pastel-objectmodel.replit.app/website").replace(/\/$/, "");
export const MARKETING_PAGES = {
  "/": {
    title: "Any Video Translate – Any video. Your language. A real voice.",
    description: "Upload or share any video and hear it in your language, spoken like a native. Multi-speaker voices, no subscription, no ads. Understands 100+ languages.",
  },
  "/how-it-works": { title: "How it works | Any Video Translate", description: "Upload a video, choose your language and listen to natural translated speech. See how Any Video Translate works." },
  "/languages": { title: "Languages | Any Video Translate", description: "Explore supported translation languages and current voice availability, with language names in their own scripts." },
  "/pricing": { title: "Pricing | Any Video Translate", description: "Choose 15, 60, 150 or 400 translation minutes. Pay once for the minutes you need, with no subscription." },
  "/faq": { title: "Frequently asked questions | Any Video Translate", description: "Answers about video translation, natural voices, purchased minutes and using Any Video Translate." },
  "/privacy": { title: "Privacy policy | Any Video Translate", description: "How Any Video Translate handles your account, sign-in cookies and uploaded videos, and how to contact us about privacy." },
  "/terms": { title: "Terms of use | Any Video Translate", description: "Read the terms for using Any Video Translate, including your account, uploaded content and translation minutes." },
  "/refunds": { title: "Refund policy | Any Video Translate", description: "Unused purchased minutes are refundable on request within 14 days. Used minutes are non-refundable; failed translations return minutes automatically." },
} as const;
export type MarketingPath = keyof typeof MARKETING_PAGES;

export function pageSeo(path: string) {
  const normalized = path.replace(/\/+$/, "") || "/";
  const marketing = MARKETING_PAGES[normalized as MarketingPath];
  const appName = normalized.startsWith("/watch") ? "Watch" :
    normalized === "/translate" ? "Translate" : normalized === "/library" ? "Library" :
    normalized.startsWith("/sign-in") ? "Sign in" : normalized.startsWith("/admin") ? "Administration" : "Page not found";
  return {
    ...(marketing || { title: `${appName} | Any Video Translate`, description: `${appName} — Any Video Translate.` }),
    robots: marketing ? "index, follow" : "noindex, nofollow, noarchive",
    url: SITE_URL + (normalized === "/" ? "/" : normalized),
    image: PUBLIC_ASSET_URL + "/share-image.png",
  };
}
