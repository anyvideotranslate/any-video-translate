import { ReplitConnectors } from "@replit/connectors-sdk";
import { createClient } from "@replit/revenuecat-sdk/client";

export function getUncachableRevenueCatClient() {
  const connector = new ReplitConnectors();
  return createClient({
    baseUrl: "https://api.revenuecat.com/v2",
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.origin !== "https://api.revenuecat.com") throw new Error("Unexpected RevenueCat host.");
      return connector.proxy("revenuecat", url.pathname + url.search, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        ...(!["GET", "HEAD"].includes(request.method) ? { body: await request.text() } : {}),
      });
    },
  });
}
