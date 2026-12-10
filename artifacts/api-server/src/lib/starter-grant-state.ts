export type StarterClaimStatus = "pending" | "uncertain" | "granted";

export async function applyClaimedStarterGrant(
  ensureClaim: () => Promise<StarterClaimStatus>,
  applyGrant: () => Promise<void>,
  markUncertain: () => Promise<void>,
  markGranted: () => Promise<void>,
): Promise<boolean> {
  const status = await ensureClaim();
  if (status === "granted") return false;
  try {
    await applyGrant();
    await markGranted();
    return true;
  } catch (error) {
    // The claim was already durably committed before this function starts.
    // Retain it for same-key retry even if the provider applied the grant but
    // its response, or our local status update, was lost.
    await markUncertain();
    throw error;
  }
}