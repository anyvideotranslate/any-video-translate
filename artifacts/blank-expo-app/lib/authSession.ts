import { AuthAttempt } from './authAttempt';

let signingOut: Promise<void> | null = null;
export async function waitForSignOut() { if (signingOut) await signingOut; }

/** All-device-client SDK sign-out clears Clerk's persisted token; do not emulate it
 * by only clearing UI/account state or manually deleting unrelated storage. */
export function cleanSignOut(signOut: () => Promise<unknown>, reset: () => Promise<unknown>) {
  if (!signingOut) {
    const task = (async () => {
      await signOut();
      await reset();
    })().finally(() => { if (signingOut === task) signingOut = null; });
    signingOut = task;
  }
  // A timeout releases the caller's UI, not the actual SDK operation. A late
  // logout must settle before any new sign-in may start, or it could log out
  // the newly created session. Dialog/Google callers bound this barrier too.
  const attempt = new AuthAttempt();
  const transaction = signingOut;
  return attempt.step('sign_out_cleanup', () => transaction).finally(() => attempt.cancel());
}
