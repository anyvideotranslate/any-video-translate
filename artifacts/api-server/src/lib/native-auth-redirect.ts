import { clerkClient } from "@clerk/express";

// Keep sharetest authorized alongside the final app's distinct native scheme.
export const NATIVE_AUTH_REDIRECT_URL = "any-video-translate://sso-callback";
export const FINAL_NATIVE_AUTH_REDIRECT_URL = "anyvideotranslate://sso-callback";
export const NATIVE_AUTH_REDIRECT_URLS = [
  NATIVE_AUTH_REDIRECT_URL,
  FINAL_NATIVE_AUTH_REDIRECT_URL,
] as const;

type RedirectClient = Pick<typeof clerkClient, "redirectUrls">;

export function shouldRegisterNativeAuthRedirects(
  env: Partial<Record<"NODE_ENV" | "PREPUBLISH_DB_SCHEMA" | "CLERK_SECRET_KEY", string>> = process.env,
): boolean {
  // The proxy derives the production publishable key from the request host;
  // its raw environment variable is not a reliable production-tenant signal.
  return env.NODE_ENV === "production" && !env.PREPUBLISH_DB_SCHEMA &&
    !!env.CLERK_SECRET_KEY?.startsWith("sk_live_");
}

export async function ensureNativeAuthRedirect(
  client: RedirectClient = clerkClient,
): Promise<void> {
  const authorized = await client.redirectUrls.getRedirectUrlList();
  const existing = new Set(authorized.data.map((entry) => entry.url));
  for (const url of NATIVE_AUTH_REDIRECT_URLS) {
    if (existing.has(url)) continue;
    try {
      const created = await client.redirectUrls.createRedirectUrl({ url });
      if (created.url !== url) {
        throw new Error("Clerk did not confirm the Android sign-in callback.");
      }
    } catch (error) {
      // Concurrent server starts may have registered this exact callback.
      const current = await client.redirectUrls.getRedirectUrlList();
      if (!current.data.some((entry) => entry.url === url)) throw error;
    }
    existing.add(url);
  }
}