import { useClerk } from '@clerk/expo';
import * as WebBrowser from 'expo-web-browser';
import type { AuthStep } from './authDiagnostics';

/** Same resource contract as this installed Clerk version's useSSO hook,
 * with explicit boundary events so a reload failure cannot erase the actual
 * browser return status. No URL, nonce, session ID or token is recorded. */
export function useInstrumentedGoogleSSO() {
  const clerk = useClerk();
  return async (redirectUrl: string, boundary: (step: AuthStep, status: string) => void,
    step: <T>(name: string, work: () => Promise<T>) => Promise<T>) => {
    boundary('browser_open', 'not_started');
    const signIn = clerk.client?.signIn;
    const signUp = clerk.client?.signUp;
    if (!signIn || !signUp) throw Object.assign(new Error('Account service is not ready.'), { code: 'oauth_service_not_ready' });
    await step('google_create', () => signIn.create({ strategy: 'oauth_google', redirectUrl }));
    const url = signIn.firstFactorVerification.externalVerificationRedirectURL;
    if (!url) throw Object.assign(new Error('No authorization URL.'), { code: 'oauth_missing_authorization_url' });
    const browserResult = await step('google_browser_return', () => WebBrowser.openAuthSessionAsync(url.toString(), redirectUrl));
    boundary('return_to_app', browserResult.type);
    if (browserResult.type !== 'success' || !browserResult.url) {
      return { createdSessionId: null, authSessionResult: browserResult, signIn, signUp, setActive: clerk.setActive };
    }
    const rotatingTokenNonce = new URL(browserResult.url).searchParams.get('rotating_token_nonce') ?? '';
    await step('google_callback_reload', () => signIn.reload({ rotatingTokenNonce }));
    const transferred = signIn.firstFactorVerification.status === 'transferable';
    if (transferred) await step('google_signup_transfer', () => signUp.create({ transfer: true }));
    return { createdSessionId: transferred ? signUp.createdSessionId : signIn.createdSessionId,
      authSessionResult: browserResult, signIn, signUp, setActive: clerk.setActive };
  };
}
