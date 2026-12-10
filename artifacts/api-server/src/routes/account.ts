import { Router, type RequestHandler } from "express";
import { getAuth, clerkClient } from "@clerk/express";
import { logger } from "../lib/logger";
import { billingConfiguration } from "../lib/billing-units";
import { maintenanceResponse } from "../lib/billing-maintenance";
import {
  getAccountLifecycleStatus,
  withAccountAdvisoryLock,
} from "../lib/account-state";
import {
  AccountHasUnfinishedJobsError,
  beginAccountDeletion,
  continueAccountDeletion,
} from "../lib/account-deletion";

const router = Router();

type ClerkUser = Awaited<ReturnType<typeof clerkClient.users.getUser>>;

const requireSignedIn: RequestHandler = (req, res, next) => {
  const userId = getAuth(req).userId;
  if (!userId) {
    res.status(401).json({ error: "Sign in to access your account." });
    return;
  }
  res.locals.userId = userId;
  next();
};


function verifiedPrimaryEmail(user: {
  primaryEmailAddress?: {
    emailAddress: string;
    verification?: { status?: string } | null;
  } | null;
}): string | null {
  const primary = user.primaryEmailAddress;
  if (!primary || primary.verification?.status !== "verified") return null;
  return primary.emailAddress;
}

function publicAccountProfile(userId: string, user: ClerkUser, status: string | null) {
  const email = verifiedPrimaryEmail(user) ?? user.primaryEmailAddress?.emailAddress ?? null;
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || null;
  return {
    userId,
    email: email ?? "",
    name: name ?? "",
    status: status && status !== "deleted" ? "deleting" : "active",
  };
}

function accountNameInput(body: unknown): { firstName: string | null; lastName: string | null } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length !== 2 || !keys.includes("firstName") || !keys.includes("lastName") ||
      typeof input.firstName !== "string" || typeof input.lastName !== "string") {
    return null;
  }
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  if (firstName.length > 100 || lastName.length > 100) return null;
  return {
    firstName: firstName || null,
    lastName: lastName || null,
  };
}

function isClerkNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { status?: number; statusCode?: number };
  return candidate.status === 404 || candidate.statusCode === 404;
}

router.get("/", requireSignedIn, async (req, res) => {
  const userId = res.locals.userId as string;
  try {
    // Older APKs verify this endpoint immediately before invoking Play billing.
    // Maintenance must stop them too, not only the new UI's purchase button.
    const billing = await billingConfiguration();
    if (req.header("x-billing-unit-version") !== "2") {
      if (!billing.active) { maintenanceResponse(res); return; }
      if (billing.version === 2) {
        res.status(409).json({error:"Update the app before purchasing: billing now uses seconds."}); return;
      }
    }
    const status = await getAccountLifecycleStatus(userId);
    if (status === "deleted") {
      res.json({ userId, email: "", name: "", isAdmin: false, status: "deleted" });
      return;
    }
    let user;
    try {
      user = await clerkClient.users.getUser(userId);
    } catch (error) {
      if (!status || !isClerkNotFound(error)) throw error;
      res.json({ userId, email: "", name: "", isAdmin: false, status: "deleting" });
      return;
    }
    res.json(publicAccountProfile(userId, user, status));
  } catch (error) {
    logger.error({ error }, "Could not load account details.");
    res.status(503).json({ error: "Account details are temporarily unavailable." });
  }
});

router.patch("/", requireSignedIn, async (req, res) => {
  const names = accountNameInput(req.body);
  if (!names) {
    res.status(400).json({
      error: "Provide only firstName and lastName as strings of at most 100 characters each.",
    });
    return;
  }
  const userId = res.locals.userId as string;
  try {
    const user = await withAccountAdvisoryLock(userId, async (client) => {
      const state = await client.query<{ status: string }>(
        "SELECT status FROM account_deletion_state WHERE user_id = $1",
        [userId],
      );
      if (state.rows[0]) return null;
      return clerkClient.users.updateUser(
        userId,
        names as unknown as Parameters<typeof clerkClient.users.updateUser>[1],
      );
    });
    if (!user) {
      res.status(409).json({ error: "This account is being deleted or has been deleted." });
      return;
    }
    res.json(publicAccountProfile(userId, user, null));
  } catch (error) {
    logger.error({ error }, "Could not update account display name.");
    res.status(503).json({ error: "Account details are temporarily unavailable." });
  }
});

router.delete("/", requireSignedIn, async (req, res) => {
  if (req.body?.confirmation !== "DELETE") {
    res.status(400).json({ error: 'Explicit confirmation is required: { "confirmation": "DELETE" }.' });
    return;
  }
  const userId = res.locals.userId as string;
  try {
    await beginAccountDeletion(userId);
    const status = await continueAccountDeletion(userId);
    if (status === "deleted") {
      res.json({ deleted: true });
    } else {
      res.status(503).json({ error: "Account deletion is in progress and will be retried. Please try again later." });
    }
  } catch (error) {
    if (error instanceof AccountHasUnfinishedJobsError) {
      res.status(409).json({ error: error.message });
      return;
    }
    logger.error({ error }, "Account deletion could not complete and will be retried.");
    res.status(503).json({
      error: "Account deletion is in progress and will be retried. Please try again later.",
    });
  }
});

export default router;