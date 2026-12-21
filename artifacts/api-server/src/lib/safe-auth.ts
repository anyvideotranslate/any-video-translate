import { getAuth } from "@clerk/express";
import type { Request } from "express";

/**
 * Safely read the authenticated Clerk userId when Clerk is configured.
 * On Cloud Run environments where Clerk is disabled (prior to Supabase Auth),
 * clerkMiddleware is not mounted and calling getAuth(req) directly throws.
 */
export function safeGetUserId(req: Request): string | null {
  if (!process.env.CLERK_SECRET_KEY) return null;
  return getAuth(req).userId ?? null;
}
