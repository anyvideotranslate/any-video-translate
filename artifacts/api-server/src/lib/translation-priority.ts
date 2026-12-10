import { hasRevenueCatPurchase } from "./revenuecat-credits";
import { hasOwnerTestingAccess } from "./owner-testing";
import { isGuestIdentity } from "./guest-access";

export async function translationPriority(userId: string): Promise<"paid" | "free"> {
  if (isGuestIdentity(userId)) return "free";
  if (await hasOwnerTestingAccess(userId)) return "paid";
  return await hasRevenueCatPurchase(userId) ? "paid" : "free";
}
