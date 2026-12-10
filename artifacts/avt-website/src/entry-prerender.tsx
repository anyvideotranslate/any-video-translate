import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import Home from "@/pages/home";
import HowItWorks from "@/pages/how-it-works";
import Languages from "@/pages/languages";
import Pricing from "@/pages/pricing";
import FAQ from "@/pages/faq";
import Privacy from "@/pages/privacy";
import Terms from "@/pages/terms";
import Refunds from "@/pages/refunds";
import NotFound from "@/pages/not-found";
import { MARKETING_PAGES, pageSeo, PUBLIC_ASSET_URL } from "@/lib/seo";

export { MARKETING_PAGES, pageSeo, PUBLIC_ASSET_URL };
export { htmlDocument, escapeHtml } from "@/lib/seo-document";
const pages = { "/": Home, "/how-it-works": HowItWorks, "/languages": Languages, "/pricing": Pricing,
  "/faq": FAQ, "/privacy": Privacy, "/terms": Terms, "/refunds": Refunds };
export function render(path: string, base: string, catalogs: { pricing: unknown; languages: unknown }) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["pricing", "country-only"], catalogs.pricing);
  client.setQueryData(["languages"], catalogs.languages);
  const Page = pages[path as keyof typeof pages] || NotFound;
  const html = renderToStaticMarkup(<QueryClientProvider client={client}>
    <Router base={base} ssrPath={base + path}><Page /></Router>
  </QueryClientProvider>);
  client.clear();
  return html;
}
