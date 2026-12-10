import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth, useSignIn, useSignUp } from '@clerk/expo';

import { KeyboardAwareScrollView, TextInput } from '@/components/KeyboardAwareScroll';
import { C, F } from '@/constants/translationStyles';
import { GoogleSignInButton } from '@/components/GoogleSignInButton';
import { authCodes, friendlyAuthError } from '@/lib/authMessages';
import { AuthAttempt, AuthInterrupted, AUTH_TIMEOUT_MESSAGE, boundedAuthResource } from '@/lib/authAttempt';
import { newAuthReference, recordAuthFailure } from '@/lib/authDiagnostics';
import { waitForSignOut } from '@/lib/authSession';

function authenticationErrorMessage(error: unknown, fallback: string): string {
  if (Platform.OS === 'android') return friendlyAuthError(error, fallback);
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; errors?: unknown };
    if (typeof candidate.message === 'string') return candidate.message;
    if (Array.isArray(candidate.errors)) {
      const entry = candidate.errors.find((item) => item && typeof item === 'object') as
        { longMessage?: unknown; message?: unknown } | undefined;
      if (typeof entry?.longMessage === 'string') return entry.longMessage;
      if (typeof entry?.message === 'string') return entry.message;
    }
  }
  return fallback;
}

export function AuthDialog({ visible, onClose, initialMode = 'sign-in' }: { visible: boolean; onClose: () => void; initialMode?: 'sign-in' | 'create-account' }) {
  const android = Platform.OS === 'android';
  const insets = useSafeAreaInsets();
  const requestLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const { isLoaded: authLoaded } = useAuth();
  const { signIn: rawSignIn } = useSignIn();
  const { signUp: rawSignUp } = useSignUp();
  const activeAttempt = useRef<AuthAttempt | null>(null);
  const needsReset = useRef(false);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const signIn = boundedAuthResource(rawSignIn, () => activeAttempt.current, 'email');
  const signUp = boundedAuthResource(rawSignUp, () => activeAttempt.current, 'signup');
  const [isCreatingAccount, setIsCreatingAccount] = useState(false);
  useEffect(() => { if (visible) setIsCreatingAccount(initialMode === 'create-account'); }, [visible, initialMode]);
  const [emailAddress, setEmailAddress] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [verification, setVerification] = useState(false);
  const [recoveryStep, setRecoveryStep] = useState<'email' | 'code' | 'password' | null>(null);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [recoveryPasswordConfirm, setRecoveryPasswordConfirm] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [resendingCode, setResendingCode] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  // Shared SDK fetching can outlive a session. Only this bounded attempt owns the form.
  const busy = submitting || googleBusy || recoveryBusy || resendingCode;
  const runAction = async (action: () => Promise<void>) => {
    if (requestLock.current || busy) return;
    const attempt: AuthAttempt = new AuthAttempt((): boolean => visibleRef.current && activeAttempt.current === attempt);
    activeAttempt.current = attempt;
    requestLock.current = true;
    setSubmitting(true);
    try {
      if (needsReset.current) {
        await attempt.step('sign_out_cleanup', waitForSignOut);
        await signIn.reset(); await signUp.reset();
        needsReset.current = false;
      }
      await action();
    } catch (failure) {
      if (activeAttempt.current !== attempt || !visibleRef.current) return;
      if (failure instanceof AuthInterrupted && !failure.timedOut) return;
      needsReset.current = true;
      const reference = newAuthReference();
      setError(`${failure instanceof AuthInterrupted ? AUTH_TIMEOUT_MESSAGE : authenticationErrorMessage(failure, 'Sign-in could not be completed. Please try again.')} Reference: ${reference}`);
      void recordAuthFailure('session_activation', 'unknown', {
        code: failure instanceof AuthInterrupted ? 'network_step_timeout' : 'sign_in_failed',
        stepName: failure instanceof AuthInterrupted ? failure.step : 'email',
      }, reference);
    } finally {
      attempt.cancel();
      if (activeAttempt.current === attempt) {
        activeAttempt.current = null;
        requestLock.current = false;
        setSubmitting(false); setRecoveryBusy(false); setResendingCode(false);
      }
    }
  };
  useEffect(() => {
    if (visible && authLoaded) {
      void runAction(async () => {
        await activeAttempt.current!.step('sign_out_cleanup', waitForSignOut);
        await signIn.reset(); await signUp.reset();
      });
    }
    if (!visible) {
      activeAttempt.current?.cancel();
      activeAttempt.current = null;
      requestLock.current = false;
      setSubmitting(false); setRecoveryBusy(false); setResendingCode(false); setGoogleBusy(false);
      setVerification(false); setRecoveryStep(null); setCode(''); setPassword('');
      setEmailAddress('');
      setRecoveryCode(''); setRecoveryPassword(''); setRecoveryPasswordConfirm('');
      setError(''); setMessage('');
    }
    return () => { activeAttempt.current?.cancel(); };
    // Only opening/closing the form starts a fresh SDK attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, authLoaded]);
  const openLegal = (page: 'terms' | 'privacy') => {
    void Linking.openURL(`https://anyvideotranslate.com/${page}`).catch(() =>
      setError('Could not open the page. Check your internet connection and try again.'));
  };

  const submit = async () => {
    setError('');
    setMessage('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    if (!authLoaded) {
      setError('The account service has not connected yet. Check your internet connection and try again. If this continues, the published sign-in service needs to be checked.');
      return;
    }
    try {
      if (isCreatingAccount) {
        const result = await signUp.create({ emailAddress: emailAddress.trim(), password });
        if (result.error) throw result.error;
        if (signUp.status === 'complete') {
          const finalized = await signUp.finalize();
          if (finalized.error) throw finalized.error;
          onClose();
        } else {
          const sent = await signUp.verifications.sendEmailCode();
          if (sent.error) throw sent.error;
          setVerification(true);
          setMessage('Check your email for a verification code.');
        }
        return;
      }

      const result = await signIn.password({ emailAddress: emailAddress.trim(), password });
      if (result.error) throw result.error;
      if (signIn.status === 'complete') {
        const finalized = await signIn.finalize();
        if (finalized.error) throw finalized.error;
        onClose();
      } else if (signIn.status === 'needs_client_trust' || signIn.status === 'needs_second_factor') {
        const emailFactor = signIn.supportedSecondFactors?.find((factor) => factor.strategy === 'email_code');
        if (!emailFactor && signIn.status === 'needs_second_factor') {
          throw new Error('This account needs another verification method that is not available in this app yet.');
        }
        const sent = await signIn.mfa.sendEmailCode();
        if (sent.error) throw sent.error;
        setVerification(true);
        setMessage('Check your email for a verification code.');
      } else {
        throw new Error('Sign-in needs an additional step. Please try another sign-in method.');
      }
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      if (android) {
        const codes = authCodes(requestError).join(' ');
        if (isCreatingAccount && /form_identifier_exists|identifier_already_exists|email_address_exists/.test(codes)) {
          setIsCreatingAccount(false);
          setVerification(false);
          setMessage("You already have an account — we'll sign you in. Enter your existing password to continue.");
          return;
        }
        if (!isCreatingAccount && /form_identifier_not_found|identifier_not_found/.test(codes)) {
          setIsCreatingAccount(true);
          setVerification(false);
          setMessage('No account found for this email. Create your account to continue.');
          return;
        }
      }
      setError(authenticationErrorMessage(requestError, 'Authentication could not be completed.'));
    }
  };

  const verify = async () => {
    setError('');
    setMessage('');
    try {
      if (isCreatingAccount) {
        const result = await signUp.verifications.verifyEmailCode({ code: code.trim() });
        if (result.error) throw result.error;
        if (signUp.status === 'complete') {
          const finalized = await signUp.finalize();
          if (finalized.error) throw finalized.error;
          onClose();
        } else {
          throw new Error('Your email is verified, but your account still needs another step.');
        }
      } else {
        const result = await signIn.mfa.verifyEmailCode({ code: code.trim() });
        if (result.error) throw result.error;
        if (signIn.status === 'complete') {
          const finalized = await signIn.finalize();
          if (finalized.error) throw finalized.error;
          onClose();
        } else {
          throw new Error('The verification was not completed. Please check the code and try again.');
        }
      }
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      setError(authenticationErrorMessage(requestError, 'That verification code could not be confirmed.'));
    }
  };

  const reset = async () => {
    setVerification(false);
    setCode('');
    setMessage('');
    setError('');
    if (isCreatingAccount) await signUp.reset();
    else await signIn.reset();
  };

  const resendCode = async () => {
    setError('');
    setResendingCode(true);
    try {
      const result = isCreatingAccount
        ? await signUp.verifications.sendEmailCode()
        : await signIn.mfa.sendEmailCode();
      if (result.error) throw result.error;
      setMessage('A new verification code has been sent.');
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      setError(authenticationErrorMessage(requestError, 'A new code could not be sent.'));
    } finally {
      setResendingCode(false);
    }
  };

  const sendPasswordResetCode = async () => {
    setError('');
    setMessage('');
    if (!emailAddress.trim()) {
      setError('Enter the email address for your account first.');
      return;
    }
    setRecoveryBusy(true);
    try {
      const created = await signIn.create({ identifier: emailAddress.trim() });
      if (created.error) throw created.error;
      const sent = await signIn.resetPasswordEmailCode.sendCode();
      if (sent.error) throw sent.error;
      setRecoveryStep('code');
      setRecoveryCode('');
      setMessage('Check your email for a password reset code.');
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      setError(authenticationErrorMessage(requestError, 'A password reset code could not be sent.'));
    } finally {
      setRecoveryBusy(false);
    }
  };

  const resendPasswordResetCode = async () => {
    setError('');
    setMessage('');
    setRecoveryBusy(true);
    try {
      const sent = await signIn.resetPasswordEmailCode.sendCode();
      if (sent.error) throw sent.error;
      setMessage('A new password reset code has been sent.');
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      setError(authenticationErrorMessage(requestError, 'A new password reset code could not be sent.'));
    } finally {
      setRecoveryBusy(false);
    }
  };

  const verifyPasswordResetCode = async () => {
    setError('');
    setMessage('');
    setRecoveryBusy(true);
    try {
      const verified = await signIn.resetPasswordEmailCode.verifyCode({
        code: recoveryCode.trim(),
      });
      if (verified.error) throw verified.error;
      if (signIn.status !== 'needs_new_password') {
        throw new Error('The code was not accepted for a password reset. Check it and try again.');
      }
      setRecoveryStep('password');
      setMessage('Set a new password for your account.');
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      setError(authenticationErrorMessage(requestError, 'That password reset code could not be confirmed.'));
    } finally {
      setRecoveryBusy(false);
    }
  };

  const submitRecoveredPassword = async () => {
    setError('');
    setMessage('');
    if (recoveryPassword.length < 8) {
      setError('Choose a password with at least 8 characters.');
      return;
    }
    if (recoveryPassword !== recoveryPasswordConfirm) {
      setError('The new passwords do not match.');
      return;
    }
    setRecoveryBusy(true);
    try {
      const submitted = await signIn.resetPasswordEmailCode.submitPassword({
        password: recoveryPassword,
        signOutOfOtherSessions: true,
      });
      if (submitted.error) throw submitted.error;
      if (signIn.status !== 'complete') {
        throw new Error('The password was not reset. Please request a new verification code and try again.');
      }
      const finalized = await signIn.finalize();
      if (finalized.error) throw finalized.error;
      onClose();
    } catch (requestError) {
      if (requestError instanceof AuthInterrupted) throw requestError;
      setError(authenticationErrorMessage(requestError, 'Your password could not be reset.'));
    } finally {
      setRecoveryBusy(false);
    }
  };

  const cancelRecovery = async () => {
    setRecoveryStep(null);
    setRecoveryCode('');
    setRecoveryPassword('');
    setRecoveryPasswordConfirm('');
    setMessage('');
    setError('');
    await signIn.reset();
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle={android ? 'fullScreen' : 'pageSheet'} onRequestClose={() => { if (!android || !busy) onClose(); }}>
      <KeyboardAwareScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 26, paddingTop: android ? insets.top + 16 : 40, paddingBottom: Math.max(36, insets.bottom + 20), backgroundColor: C.paper }}>
        <View testID="auth-dialog-content" style={{ width: '100%', maxWidth: 500, alignSelf: 'center', flex: android ? 1 : undefined }}>
          <Pressable accessibilityRole="button" accessibilityLabel={android ? 'Back to get started' : 'Close sign in'} disabled={android && busy} onPress={onClose} style={{ alignSelf: android ? 'flex-start' : 'flex-end', padding: 12, marginLeft: android ? -12 : 0 }}>
            <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: android ? 27 : 15 }}>{android ? '←' : 'Close'}</Text>
          </Pressable>
          {!android && <Text style={{ color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.5, marginTop: 22 }}>YOUR ACCOUNT</Text>}
          <Text style={{ color: C.ink, fontFamily: F.display, fontSize: android ? 32 : 38, lineHeight: android ? 35 : undefined, marginTop: 12 }}>
            {recoveryStep === 'code' || verification ? 'Check your email' : recoveryStep === 'password' ? 'Choose a new password' : recoveryStep === 'email' ? 'Reset your password' : isCreatingAccount ? android ? 'Create your\naccount' : 'Create your account' : 'Welcome back'}
          </Text>
          <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 15, lineHeight: 24, marginTop: 12, ...(android && isCreatingAccount && !verification && !recoveryStep ? { backgroundColor: C.mist, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, color: C.ink, fontFamily: F.medium } : {}) }}>
            {recoveryStep === 'email' ? 'We will email you a one-time code to verify your account.' : recoveryStep === 'code' ? 'Enter the password reset code we sent to your email address.' : recoveryStep === 'password' ? 'Your code is confirmed. Choose a strong password you have not used before.' : verification ? 'Enter the code we sent to your email address.' : android ? isCreatingAccount ? '5 free minutes, no credit card' : 'Sign in to keep translating.' : 'Sign in to keep your minutes with your account.'}
          </Text>
          {recoveryStep ? (
            recoveryStep === 'email' ? (
              <>
                <Text style={labelStyle}>EMAIL ADDRESS</Text>
                <TextInput
                  accessibilityLabel="Account email address"
                  style={inputStyle}
                  autoCapitalize="none"
                  autoComplete="email"
                  keyboardType="email-address"
                  value={emailAddress}
                  onChangeText={setEmailAddress}
                  placeholder="you@example.com"
                  placeholderTextColor={C.grey}
                  editable={!busy}
                />
              </>
            ) : recoveryStep === 'code' ? (
              <>
                <Text style={labelStyle}>PASSWORD RESET CODE</Text>
                <TextInput
                  accessibilityLabel="Password reset code"
                  style={inputStyle}
                  keyboardType="number-pad"
                  value={recoveryCode}
                  onChangeText={setRecoveryCode}
                  placeholder="Enter code"
                  placeholderTextColor={C.grey}
                  editable={!busy}
                />
              </>
            ) : (
              <>
                <Text style={labelStyle}>NEW PASSWORD</Text>
                <TextInput accessibilityLabel="New password" style={inputStyle} autoCapitalize="none" autoComplete="new-password" secureTextEntry value={recoveryPassword} onChangeText={setRecoveryPassword} editable={!busy} />
                <Text style={labelStyle}>CONFIRM NEW PASSWORD</Text>
                <TextInput accessibilityLabel="Confirm new password" style={inputStyle} autoCapitalize="none" autoComplete="new-password" secureTextEntry value={recoveryPasswordConfirm} onChangeText={setRecoveryPasswordConfirm} editable={!busy} />
              </>
            )
          ) : !verification ? (
            <>
              <GoogleSignInButton
                visible={visible}
                disabled={busy}
                onSuccess={onClose}
                onBusyChange={setGoogleBusy}
              />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 22 }}>
                <View style={{ flex: 1, height: 1, backgroundColor: C.border }} />
                <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 13 }}>{android ? 'or' : 'or use email'}</Text>
                <View style={{ flex: 1, height: 1, backgroundColor: C.border }} />
              </View>
              <Text style={labelStyle}>EMAIL ADDRESS</Text>
              <TextInput
                accessibilityLabel="Email address"
                style={inputStyle}
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                value={emailAddress}
                onChangeText={setEmailAddress}
                placeholder="you@example.com"
                placeholderTextColor={C.grey}
                editable={!busy}
              />
              <Text style={labelStyle}>PASSWORD</Text>
              <TextInput
                accessibilityLabel="Password"
                style={inputStyle}
                autoCapitalize="none"
                autoComplete={isCreatingAccount ? 'new-password' : 'current-password'}
                secureTextEntry
                value={password}
                onChangeText={setPassword}
                placeholder="Enter your password"
                placeholderTextColor={C.grey}
                editable={!busy}
              />
            </>
          ) : (
            <>
              <Text style={labelStyle}>VERIFICATION CODE</Text>
              <TextInput
                accessibilityLabel="Email verification code"
                style={inputStyle}
                keyboardType="number-pad"
                value={code}
                onChangeText={setCode}
                placeholder="Enter code"
                placeholderTextColor={C.grey}
                editable={!busy}
              />
            </>
          )}
          {!!error && <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 14, lineHeight: 21, marginTop: 12 }}>{error}</Text>}
          {!!message && <Text style={{ color: C.deepViolet, fontFamily: F.regular, fontSize: 14, lineHeight: 21, marginTop: 12 }}>{message}</Text>}
          {!recoveryStep && (
            <Pressable
              accessibilityRole="button"
              disabled={busy || (verification ? !code.trim() : !emailAddress.trim() || !password)}
              onPress={() => { void runAction(verification ? verify : submit); }}
              style={({ pressed }) => ({
                minHeight: 56,
                borderRadius: 28,
                backgroundColor: busy ? C.greyMist : android ? C.marigold : C.violet,
                justifyContent: 'center',
                alignItems: 'center',
                marginTop: 24,
                opacity: pressed || busy ? 0.75 : 1,
              })}
            >
              {busy && <ActivityIndicator color={android ? C.ink : C.paper} />}
              <Text style={{ color: android ? C.ink : C.paper, fontFamily: F.bold, fontSize: 16 }}>
                {busy ? 'Please wait…' : verification ? 'Verify email' : isCreatingAccount ? 'Create account' : android ? 'Continue' : 'Sign in'}
              </Text>
            </Pressable>
          )}
          {android && isCreatingAccount && !verification && !recoveryStep && (
            <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 13, lineHeight: 19, textAlign: 'center', marginTop: 14 }}>
              By continuing you agree to our <Text accessibilityRole="link" onPress={() => openLegal('terms')} style={{ textDecorationLine: 'underline' }}>Terms</Text> and <Text accessibilityRole="link" onPress={() => openLegal('privacy')} style={{ textDecorationLine: 'underline' }}>Privacy Policy</Text>.
            </Text>
          )}
          {recoveryStep ? (
            <>
              {recoveryStep === 'email' ? (
                <Text style={{ color: C.body, fontFamily: F.medium, fontSize: 14, marginTop: 18 }}>Reset code will be sent to {emailAddress.trim() || 'your email address'}.</Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                disabled={busy || (recoveryStep === 'email' ? !emailAddress.trim() : recoveryStep === 'code' ? !recoveryCode.trim() : !recoveryPassword || !recoveryPasswordConfirm)}
                onPress={() => {
                  void runAction(recoveryStep === 'email'
                    ? sendPasswordResetCode
                    : recoveryStep === 'code'
                      ? verifyPasswordResetCode
                      : submitRecoveredPassword);
                }}
                style={({ pressed }) => ({
                  minHeight: 56,
                  borderRadius: 28,
                  backgroundColor: busy ? C.greyMist : C.violet,
                  justifyContent: 'center',
                  alignItems: 'center',
                  marginTop: 24,
                  opacity: pressed || busy ? 0.75 : 1,
                })}
              >
                <Text style={{ color: C.paper, fontFamily: F.bold, fontSize: 16 }}>
                  {busy ? 'Please wait…' : recoveryStep === 'email' ? 'Send reset code' : recoveryStep === 'code' ? 'Verify code' : 'Reset password'}
                </Text>
              </Pressable>
              {recoveryStep === 'code' && (
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void runAction(resendPasswordResetCode); }} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 8, opacity: busy ? 0.6 : 1 }}>
                  <Text style={{ color: C.deepViolet, fontFamily: F.medium, fontSize: 14 }}>Resend code</Text>
                </Pressable>
              )}
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void runAction(cancelRecovery); }} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: C.deepViolet, fontFamily: F.medium, fontSize: 14 }}>Back to sign in</Text>
              </Pressable>
            </>
          ) : verification ? (
            <>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void runAction(resendCode); }} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 8, opacity: busy ? 0.6 : 1 }}>
                <Text style={{ color: C.deepViolet, fontFamily: F.medium, fontSize: 14 }}>{resendingCode ? 'Sending…' : 'Resend code'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void runAction(reset); }} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: C.deepViolet, fontFamily: F.medium, fontSize: 14 }}>Back</Text>
              </Pressable>
            </>
          ) : (
            <>
              {!isCreatingAccount && (
                <Pressable accessibilityRole="button" disabled={busy} onPress={() => { void runAction(async () => {
                  await signIn.reset(); setRecoveryStep('email'); setMessage(''); setError('');
                }); }} style={{ minHeight: 46, justifyContent: 'center', alignItems: 'center', marginTop: 8 }}>
                  <Text style={{ color: C.deepViolet, fontFamily: F.medium, fontSize: 14 }}>Forgot password?</Text>
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => {
                  setIsCreatingAccount((current) => !current);
                  setError('');
                  setMessage('');
                }}
                style={{ minHeight: 58, justifyContent: 'center', alignItems: 'center', marginTop: android ? 'auto' : undefined, paddingTop: android ? 30 : undefined }}
              >
                <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 14 }}>
                  {isCreatingAccount ? 'Already have an account? ' : 'New here? '}
                  <Text style={{ color: C.deepViolet, fontFamily: F.bold }}>{isCreatingAccount ? 'Sign in' : android ? 'Create account' : 'Create an account'}</Text>
                </Text>
              </Pressable>
            </>
          )}
          <View nativeID="clerk-captcha" />
        </View>
      </KeyboardAwareScrollView>
    </Modal>
  );
}

const labelStyle = { color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.2, marginTop: 25 } as const;
const inputStyle = {
  minHeight: 54,
  borderRadius: 14,
  borderWidth: 1,
  borderColor: C.border,
  backgroundColor: Platform.OS === 'android' ? C.white : C.paper,
  color: C.ink,
  fontFamily: F.regular,
  fontSize: 16,
  paddingHorizontal: 16,
  marginTop: 9,
} as const;