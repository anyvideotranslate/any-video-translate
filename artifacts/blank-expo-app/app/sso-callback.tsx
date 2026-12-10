import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth, useClerk } from '@clerk/expo';

import { C, F } from '@/constants/translationStyles';

type CallbackState = 'processing' | 'error';

function callbackErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; code?: unknown; errors?: unknown };
    const codes = typeof candidate.code === 'string' ? [candidate.code] : [];
    const details = Array.isArray(candidate.errors) ? candidate.errors.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const item = entry as { code?: unknown; longMessage?: unknown; message?: unknown };
      if (typeof item.code === 'string') codes.push(item.code);
      return [
        typeof item.longMessage === 'string' ? item.longMessage : '',
        typeof item.message === 'string' ? item.message : '',
      ];
    }) : [];
    const message = [
      typeof candidate.message === 'string' ? candidate.message : '',
      ...details,
    ].filter(Boolean).join(' ');
    const normalized = `${codes.join(' ')} ${message}`.toLowerCase();
    if (normalized.includes('access_denied') || normalized.includes('user_cancelled')) {
      return 'Google sign-in was canceled. Return home and try again whenever you are ready.';
    }
    if (
      normalized.includes('strategy_not_enabled') ||
      normalized.includes('oauth_provider_disabled') ||
      (normalized.includes('google') && /(not enabled|disabled|not available)/.test(normalized))
    ) {
      return 'Google sign-in is not enabled yet. Please contact support.';
    }
    if (message) return message;
  }
  return 'Google sign-in could not be completed. No session was confirmed. Return home and try again.';
}

function stepMessage(step: string | undefined): string | null {
  switch (step) {
    case 'continue-sign-up':
      return 'Google verified your identity, but Clerk requires more account information before creating an account. No password is required for Google sign-in. This app does not collect the extra details yet, so no session was created.';
    case 'second-factor':
      return 'This account requires another verification factor after Google sign-in. This app does not collect that factor in the Google flow, so no session was activated.';
    case 'first-factor':
      return 'Clerk requires another sign-in verification step before continuing. No session was activated. Return home and use a supported sign-in method.';
    case 'reset-password':
      return 'Clerk requires an account recovery step before sign-in can continue. No session was activated. Return home and use the account recovery flow.';
    case 'sign-in':
    case 'sign-up':
      return 'Google authorization completed, but Clerk did not finish sign-in. No session was activated. Return home and try again.';
    default:
      return null;
  }
}

export default function SSOCallbackRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ step?: string }>();
  const step = typeof params.step === 'string' ? params.step : undefined;
  const { isLoaded, isSignedIn } = useAuth();
  const clerk = useClerk();
  const [state, setState] = useState<CallbackState>('processing');
  const [error, setError] = useState('');
  const [callbackFinished, setCallbackFinished] = useState(false);
  const callback = useRef<ReturnType<typeof clerk.handleRedirectCallback> | null>(null);
  const signedInRef = useRef(isSignedIn);
  signedInRef.current = isSignedIn;
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepText = stepMessage(step);

  useEffect(() => {
    if (Platform.OS !== 'web' || step || !isLoaded) return;
    let cancelled = false;

    // Reuse the operation across effect replays: a once-only boolean would
    // leave a replayed effect waiting on a completion handler already canceled.
    callback.current ??= clerk.handleRedirectCallback({
      transferable: true,
      signInFallbackRedirectUrl: '/',
      signUpFallbackRedirectUrl: '/',
      signInUrl: '/sso-callback?step=sign-in',
      signUpUrl: '/sso-callback?step=sign-up',
      continueSignUpUrl: '/sso-callback?step=continue-sign-up',
      firstFactorUrl: '/sso-callback?step=first-factor',
      secondFactorUrl: '/sso-callback?step=second-factor',
      resetPasswordUrl: '/sso-callback?step=reset-password',
    });
    void callback.current.then(() => {
      if (cancelled) return;
      setCallbackFinished(true);
      timeout.current = setTimeout(() => {
        if (cancelled || signedInRef.current) return;
        setState('error');
        setError('Google authorization returned, but Clerk did not confirm a completed session. No sign-in success was reported.');
      }, 2500);
    }).catch((callbackError) => {
      if (cancelled) return;
      setState('error');
      setError(callbackErrorMessage(callbackError));
    });

    return () => {
      cancelled = true;
      if (timeout.current) clearTimeout(timeout.current);
    };
  }, [clerk, isLoaded, step]);

  useEffect(() => {
    if (callbackFinished && isLoaded && isSignedIn) {
      if (timeout.current) clearTimeout(timeout.current);
      router.replace('/');
    }
  }, [callbackFinished, isLoaded, isSignedIn, router]);

  useEffect(() => {
    if (Platform.OS !== 'web' && isLoaded && isSignedIn) {
      router.replace('/');
    }
  }, [isLoaded, isSignedIn, router]);

  const nativeWaiting = Platform.OS !== 'web' && !isSignedIn;
  const message = stepText ?? (
    nativeWaiting
      ? 'Returning to Any Video Translate…'
      : state === 'error'
        ? error
        : 'Finishing Google sign-in…'
  );
  const detail = stepText || state === 'error'
    ? 'No completed session is being reported. You can return home and retry, or use another available sign-in method.'
    : nativeWaiting
      ? 'The native browser session is completing in the app. If you are not returned automatically, use the button below.'
      : 'Please wait while Clerk verifies the callback and activates the completed session.';

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, backgroundColor: C.paper }}>
      <View style={{ width: '100%', maxWidth: 460, alignItems: 'center' }}>
        {state === 'processing' && !stepText && !nativeWaiting && <ActivityIndicator size="large" color={C.violet} />}
        <Text style={{ color: C.ink, fontFamily: F.display, fontSize: 30, textAlign: 'center', marginTop: 16 }}>
          {state === 'error' || stepText ? 'Sign-in needs attention' : nativeWaiting ? 'Finish sign-in' : 'Finishing sign-in'}
        </Text>
        <Text accessibilityRole={state === 'error' || stepText ? 'alert' : undefined} style={{ color: state === 'error' || stepText ? C.alert : C.body, fontFamily: F.regular, fontSize: 15, lineHeight: 23, textAlign: 'center', marginTop: 14 }}>
          {message}
        </Text>
        <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 10 }}>
          {detail}
        </Text>
        {(state === 'error' || stepText || nativeWaiting) && (
          <Pressable accessibilityRole="button" onPress={() => router.replace('/')} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 20, marginTop: 18 }}>
            <Text style={{ color: C.deepViolet, fontFamily: F.bold, fontSize: 15 }}>Return home</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}