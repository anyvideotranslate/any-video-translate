import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { useSignIn } from '@clerk/expo';
import * as Linking from 'expo-linking';
import Svg, { Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import { nativeAuthScheme } from '@/lib/nativeAppIdentity';
import { friendlyAuthError } from '@/lib/authMessages';
import { newAuthReference, recordAuthFailure, type AuthStep } from '@/lib/authDiagnostics';
import { useInstrumentedGoogleSSO } from '@/lib/useInstrumentedGoogleSSO';
import { AuthAttempt, AuthInterrupted, AUTH_TIMEOUT_MESSAGE } from '@/lib/authAttempt';
import { waitForSignOut } from '@/lib/authSession';

export type GoogleSignInButtonProps = {
  primary?: boolean;
  friendlyRetry?: boolean;
  visible: boolean;
  disabled?: boolean;
  onSuccess: () => void;
  onBusyChange?: (busy: boolean) => void;
};

type FlowProps = GoogleSignInButtonProps;

function errorDetails(error: unknown): { message: string; codes: string[] } {
  if (!error || typeof error !== 'object') return { message: '', codes: [] };

  const candidate = error as {
    message?: unknown;
    errors?: unknown;
    code?: unknown;
  };
  const codes = typeof candidate.code === 'string' ? [candidate.code] : [];
  const errors = Array.isArray(candidate.errors) ? candidate.errors : [];
  const messages = errors.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as { code?: unknown; longMessage?: unknown; message?: unknown };
    if (typeof item.code === 'string') codes.push(item.code);
    return [
      typeof item.longMessage === 'string' ? item.longMessage : '',
      typeof item.message === 'string' ? item.message : '',
    ];
  });
  return {
    message: [
      typeof candidate.message === 'string' ? candidate.message : '',
      ...messages,
    ].filter(Boolean).join(' '),
    codes,
  };
}

function userFacingGoogleError(error: unknown): string {
  if (error instanceof AuthInterrupted && error.timedOut) return `${AUTH_TIMEOUT_MESSAGE} Reference: ${(error as AuthInterrupted & {diagnosticReference?: string}).diagnosticReference}`;
  const reference = error && typeof error === 'object' ? (error as { diagnosticReference?: string }).diagnosticReference : undefined;
  if (reference && /^AVT-[A-F0-9]{12}$/.test(reference)) {
    return `Google sign-in could not be completed. Please try again. Reference: ${reference}`;
  }
  if (Platform.OS === 'android') return friendlyAuthError(error, 'Google sign-in could not be completed. Please try again.');
  const { message, codes } = errorDetails(error);
  const normalized = `${codes.join(' ')} ${message}`.toLowerCase();

  if (
    normalized.includes('strategy_not_enabled') ||
    normalized.includes('oauth_provider_disabled') ||
    (normalized.includes('google') && /(not enabled|disabled|not available)/.test(normalized))
  ) {
    return 'Google sign-in is not enabled yet. Please contact support.';
  }
  if (normalized.includes('unable to load expo-auth-session')) {
    return 'Google sign-in could not start in this build. Please contact support.';
  }
  return message || 'Google sign-in could not be completed. Please try again.';
}

function useFlowState({ visible, onBusyChange }: FlowProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const inFlight = useRef(false);
  const attempt = useRef<AuthAttempt | null>(null);
  const mounted = useRef(true);
  const visibleRef = useRef(visible);
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  visibleRef.current = visible;

  const reportBusy = useCallback((nextBusy: boolean) => {
    if (!mounted.current) return;
    setBusy(nextBusy);
    onBusyChangeRef.current?.(nextBusy);
  }, []);

  useEffect(() => {
    if (!visible) {
      attempt.current?.cancel();
      generation.current += 1;
      inFlight.current = false;
      setError('');
      reportBusy(false);
    }
  }, [visible, reportBusy]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      attempt.current?.cancel();
      mounted.current = false;
      generation.current += 1;
      onBusyChangeRef.current?.(false);
    };
  }, []);

  const begin = useCallback(() => {
    if (!mounted.current || !visibleRef.current || inFlight.current) return null;
    inFlight.current = true;
    const run = ++generation.current;
    attempt.current = new AuthAttempt(() => mounted.current && visibleRef.current && generation.current === run);
    setError('');
    reportBusy(true);
    return run;
  }, [reportBusy]);

  const isCurrent = useCallback((run: number) => (
    mounted.current && visibleRef.current && generation.current === run
  ), []);

  const finish = useCallback((run: number) => {
    if (!mounted.current || generation.current !== run) return;
    attempt.current?.cancel();
    inFlight.current = false;
    reportBusy(false);
  }, [reportBusy]);

  const fail = useCallback((run: number, failure: unknown) => {
    if (!isCurrent(run)) return;
    setError(userFacingGoogleError(failure));
    finish(run);
  }, [finish, isCurrent]);
  const step = useCallback(<T,>(run: number, name: string, work: () => Promise<T>) => {
    if (!isCurrent(run) || !attempt.current) return Promise.reject(new AuthInterrupted(name));
    return attempt.current.step(name, work);
  }, [isCurrent]);
  return { busy, error, setError, begin, isCurrent, finish, fail, step };
}

function GoogleButtonView({
  primary,
  disabled,
  busy,
  error,
  notice,
  onPress,
  friendlyRetry,
}: {
  primary?: boolean;
  disabled?: boolean;
  busy: boolean;
  error: string;
  notice?: string;
  onPress: () => void;
  friendlyRetry?: boolean;
}) {
  const buttonDisabled = !!disabled || busy;

  return (
    <View style={{ marginTop: 18 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: buttonDisabled, busy }}
        disabled={buttonDisabled}
        onPress={onPress}
        style={({ pressed }) => ({
          minHeight: 54,
          borderRadius: Platform.OS === 'android' ? 28 : 16,
          borderWidth: 1,
          borderColor: C.border,
          backgroundColor: buttonDisabled ? C.greyMist : primary ? C.marigold : Platform.OS === 'android' ? C.white : C.paper,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed || buttonDisabled ? 0.78 : 1,
        })}
      >
        {busy ? (
          <ActivityIndicator size="small" color={C.deepViolet} />
        ) : (
          <View style={{ marginRight: 11 }}>
            <Svg width={20} height={20} viewBox="0 0 48 48">
              <Path fill="#4285F4" d="M43.61 20.08H42V20H24v8h11.3A12 12 0 1 1 32.5 15.5l5.66-5.66A20 20 0 1 0 44 24c0-1.34-.14-2.65-.39-3.92Z" />
              <Path fill="#EA4335" d="m6.31 14.69 6.57 4.82A11.98 11.98 0 0 1 32.5 15.5l5.66-5.66A19.96 19.96 0 0 0 24 4c-7.82 0-14.6 4.42-17.69 10.69Z" />
              <Path fill="#FBBC05" d="M4 24c0 3.87 1.1 7.48 3 10.54l6.19-5.25A11.96 11.96 0 0 1 12 24c0-1.58.31-3.09.88-4.49l-6.57-4.82A19.9 19.9 0 0 0 4 24Z" />
              <Path fill="#34A853" d="M24 44c5.17 0 9.87-1.98 13.42-5.2l-6.19-5.24A11.94 11.94 0 0 1 24 36c-4.84 0-9-2.87-10.81-6.71L7 34.54A19.97 19.97 0 0 0 24 44Z" />
            </Svg>
          </View>
        )}
        <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 15, marginLeft: busy ? 10 : 0 }}>
          {busy ? 'Connecting to Google…' : 'Continue with Google'}
        </Text>
      </Pressable>
      {busy && (
        <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 13, lineHeight: 19, marginTop: 9, textAlign: 'center' }}>
          Complete sign-in in the browser to return to Any Video Translate.
        </Text>
      )}
      {!!error && (friendlyRetry ? (
        <View accessibilityRole="alert" style={{ backgroundColor: C.greyMist, padding: 12, borderRadius: 12, marginTop: 10 }}>
          <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 13, lineHeight: 19 }}>
            We couldn’t complete Google sign-in. Please try again, or sign in with email.
          </Text>
          <Pressable onPress={onPress} disabled={buttonDisabled} accessibilityRole="button" style={{ padding: 10 }}>
            <Text style={{ color: C.ink, fontFamily: F.bold }}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 13, lineHeight: 19, marginTop: 10 }}>
          {error}
        </Text>
      ))}
      {!!notice && (
        <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 13, lineHeight: 19, marginTop: 10 }}>
          {notice}
        </Text>
      )}
    </View>
  );
}

function WebGoogleSignInButton(props: FlowProps) {
  const { signIn, fetchStatus } = useSignIn();
  const flow = useFlowState(props);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!props.visible) setNotice('');
  }, [props.visible]);

  const start = useCallback(async () => {
    if (fetchStatus === 'fetching') {
      flow.setError('Google sign-in is still loading. Please wait a moment and try again.');
      return;
    }
    const run = flow.begin();
    if (run === null) return;
    setNotice('');

    try {
      if (window.self !== window.top) {
        // Start authentication in a top-level app context, not inside Google's
        // blocked iframe context. Open synchronously under the user's click.
        const browserTab = window.open('about:blank', '_blank');
        if (!browserTab) {
          throw new Error('Your browser blocked the sign-in tab. Allow pop-ups for this preview, or open the app in a separate browser tab and try Google sign-in there.');
        }
        // This tab owns its own redirect flow; no opener messaging or tokens
        // are needed, and closing it cannot leave this form fetching forever.
        browserTab.opener = null;
        browserTab.location.replace(new URL('/google-sign-in', window.location.origin).toString());
        flow.finish(run);
        setNotice('Google sign-in opened in a separate browser tab. Continue with Google there and use the app in that tab.');
        return;
      }
      const callbackUrl = new URL('/sso-callback', window.location.origin).toString();
      const homeUrl = new URL('/', window.location.origin).toString();
      const result = await flow.step(run, 'google_redirect', () => signIn.sso({
        strategy: 'oauth_google',
        redirectUrl: homeUrl,
        redirectCallbackUrl: callbackUrl,
      }));
      if (result.error) throw result.error;

      // Clerk normally leaves this page for its full-page OAuth redirect. If it
      // returns here without navigating, do not report success without a session.
      if (flow.isCurrent(run)) {
        flow.fail(run, new Error('Google sign-in did not finish. Please try again.'));
      }
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) {
        if (!requestError.timedOut) return;
        const reference = newAuthReference();
        void recordAuthFailure('browser_open', 'unknown', {code:'network_step_timeout',stepName:requestError.step}, reference);
        Object.assign(requestError, {diagnosticReference:reference});
      }
      flow.fail(run, requestError);
    }
  }, [fetchStatus, flow, signIn]);

  return <GoogleButtonView primary={props.primary} friendlyRetry={props.friendlyRetry} disabled={!props.visible || props.disabled} busy={flow.busy} error={flow.error} notice={notice} onPress={() => { void start(); }} />;
}

function NativeGoogleSignInButton(props: FlowProps) {
  const startSSOFlow = useInstrumentedGoogleSSO();
  const flow = useFlowState(props);

  const start = useCallback(async () => {
    const run = flow.begin();
    if (run === null) return;

    let step: AuthStep = 'browser_open';
    let oauthStatus = 'not_started';
    const fail = (error: unknown) => {
      const reference = newAuthReference();
      void recordAuthFailure(step, oauthStatus, error instanceof AuthInterrupted ? {code:'network_step_timeout',stepName:error.step} : error, reference);
      flow.fail(run, Object.assign(error instanceof AuthInterrupted ? error : new Error('Google sign-in failed.'), { diagnosticReference: reference }));
    };
    try {
      const redirectUrl = Linking.createURL('sso-callback', { scheme: nativeAuthScheme() });
      await flow.step(run, 'sign_out_cleanup', waitForSignOut);
      const result = await startSSOFlow(redirectUrl, (currentStep, status) => { step = currentStep; oauthStatus = status; },
        (name, work) => flow.step(run, name, work));

      const browserResult = result.authSessionResult;
      oauthStatus = browserResult?.type ?? 'not_started';
      if (browserResult) step = 'return_to_app';
      if (!flow.isCurrent(run)) {
        void recordAuthFailure(step, oauthStatus, { code: 'session_owner_unmounted' });
        return;
      }
      if (!browserResult || browserResult.type !== 'success') {
        if (!browserResult) {
          await fail({ code: 'oauth_service_not_ready' });
        } else if (browserResult.type === 'cancel' || browserResult.type === 'dismiss') {
          void recordAuthFailure(step, oauthStatus, { code: 'oauth_user_cancelled' });
          flow.finish(run);
        } else {
          await fail({ code: 'oauth_return_failed' });
        }
        return;
      }

      const signIn = result.signIn;
      const signUp = result.signUp;
      const returnedSessionId = result.createdSessionId;
      const completeSignIn = signIn?.status === 'complete' && signIn.createdSessionId === returnedSessionId;
      const completeSignUp = signUp?.status === 'complete' && signUp.createdSessionId === returnedSessionId;
      // Activate the session returned by this attempt, not a different session
      // left on a resource from an earlier sign-in or signup transfer.
      const completedSessionId = returnedSessionId && (completeSignIn || completeSignUp)
        ? returnedSessionId
        : null;

      if (!completedSessionId || !result.setActive) {
        const statuses = [signIn?.status, signUp?.status].filter(Boolean);
        if (statuses.some((status) => status === 'needs_second_factor' || status === 'needs_client_trust')) {
          await fail({ code: 'session_additional_verification_required' });
        } else if (statuses.some((status) => status === 'missing_requirements' || status === 'needs_identifier')) {
          await fail({ code: 'session_account_information_required' });
        } else {
          await fail({ code: 'session_incomplete' });
        }
        return;
      }

      // useSSO does not activate its result. Activate exactly once, and only
      // while the owning dialog is still visible and this run is still current.
      if (!flow.isCurrent(run)) return;
      step = 'session_activation';
      await flow.step(run, 'google_session_activation', () => result.setActive!({ session: completedSessionId }));
      if (!flow.isCurrent(run)) return;

      flow.finish(run);
      props.onSuccess();
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) {
        if (requestError.timedOut) {
          fail(requestError);
          // Close the timed-out native browser; never accept its late return.
          try { (await import('expo-web-browser')).dismissAuthSession(); } catch {}
        }
        return;
      }
      const details = errorDetails(requestError);
      if (Platform.OS === 'android' && /cancel|dismiss/i.test(`${details.codes.join(' ')} ${details.message}`)) {
        void recordAuthFailure(step, 'cancel', requestError);
        flow.finish(run);
      } else {
        await fail(requestError);
      }
    }
  }, [flow, props, startSSOFlow]);

  return <GoogleButtonView primary={props.primary} friendlyRetry={props.friendlyRetry} disabled={!props.visible || props.disabled} busy={flow.busy} error={flow.error} onPress={() => { void start(); }} />;
}

export function GoogleSignInButton(props: GoogleSignInButtonProps) {
  return Platform.OS === 'web'
    ? <WebGoogleSignInButton {...props} />
    : <NativeGoogleSignInButton {...props} />;
}