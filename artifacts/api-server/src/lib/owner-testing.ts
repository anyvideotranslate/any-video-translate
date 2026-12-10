import { clerkClient } from "@clerk/express";

// Compatibility value for older APKs that only understand numeric availability.
// This is admission capacity, not a purchased or granted credit balance.
export const OWNER_TEST_AVAILABLE_MINUTES = 10000;

export function matchesOwnerTestingAccount(
  user: {
    banned?: boolean;
    locked?: boolean;
    primaryEmailAddress?: {
      emailAddress: string;
      verification?: { status?: string } | null;
    } | null;
  },
  configuredEmail: string,
): boolean {
  const expected = configuredEmail.trim().toLowerCase();
  const email = user.primaryEmailAddress;
  return Boolean(expected && !user.banned && !user.locked &&
    email?.verification?.status === "verified" &&
    email.emailAddress.toLowerCase() === expected);
}

export async function hasOwnerTestingAccess(userId: string): Promise<boolean> {
  const configuredEmail = process.env.AVT_OWNER_TEST_EMAIL ?? "";
  if (!configuredEmail.trim()) return false;
  // No client-provided email, device ID or admin flag can grant this permission.
  const user = await clerkClient.users.getUser(userId);
  return matchesOwnerTestingAccount(user, configuredEmail);
}