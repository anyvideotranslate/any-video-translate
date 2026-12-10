/** Provider/SQL orchestration. An intent is durable BEFORE dispatch. Ambiguous
 * requests are never blindly reissued; ordinary billing remains paused. */
export type CutoverWallet = {
  operation_key: string; user_id: string; before_amount: number;
  expected_amount: number; status: string;
};
export interface WalletOperations {
  read(userId: string): Promise<number>;
  adjust(userId: string, amount: number, key: string): Promise<void>;
  mark(key: string, status: string): Promise<void>;
}
function equal(actual: number, expected: number) {
  if (!Number.isSafeInteger(actual) || actual !== expected)
    throw new Error("Wallet differs from its approved amount. Keep billing paused.");
}
export async function convertWallet(wallet: CutoverWallet, io: WalletOperations) {
  if (!Number.isSafeInteger(wallet.before_amount) || wallet.before_amount < 0 ||
      wallet.expected_amount !== wallet.before_amount * 60)
    throw new Error("Invalid wallet plan.");
  const current = await io.read(wallet.user_id);
  if (wallet.status === "verified") { equal(current, wallet.expected_amount); return; }
  if (wallet.status === "submitted") {
    // A crash after dispatch can be recovered by the authoritative after-read.
    // If it is not the exact target, do not guess whether it was accepted.
    equal(current, wallet.expected_amount);
  } else {
    if (wallet.status !== "prepared") throw new Error("Wallet is not ready for conversion.");
    equal(current, wallet.before_amount);
    await io.mark(wallet.operation_key, "submitted");
    if (wallet.before_amount !== 0) {
      try { await io.adjust(wallet.user_id, wallet.expected_amount - wallet.before_amount, wallet.operation_key); }
      catch(error) {
        // Only explicit rejection statuses prove the request did not commit.
        // Timeouts, 409 and 5xx remain submitted/uncertain.
        if (typeof error==="object" && error!==null && "definitelyRejected" in error && error.definitelyRejected===true)
          await io.mark(wallet.operation_key,"prepared");
        throw error;
      }
    }
    equal(await io.read(wallet.user_id), wallet.expected_amount);
  }
  await io.mark(wallet.operation_key, "verified");
}
export async function restoreWallet(wallet: CutoverWallet, io: WalletOperations) {
  const current = await io.read(wallet.user_id);
  if (wallet.status === "restored" || wallet.status === "prepared") {
    equal(current, wallet.before_amount);
  } else if (wallet.status === "undo_submitted") {
    equal(current, wallet.before_amount);
  } else {
    if (!["submitted", "verified"].includes(wallet.status))
      throw new Error("Unknown wallet operation. Keep billing paused.");
    equal(current, wallet.expected_amount);
    await io.mark(wallet.operation_key, "undo_submitted");
    if (wallet.before_amount !== 0)
      await io.adjust(wallet.user_id, wallet.before_amount - wallet.expected_amount, `${wallet.operation_key}:undo`);
    equal(await io.read(wallet.user_id), wallet.before_amount);
  }
  await io.mark(wallet.operation_key, "restored");
}
