import { BuildLabel } from '@/components/BuildLabel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { useAuth, useReverification, useSession, useUser } from '@clerk/expo';

import { BrandHeader } from '@/components/BrandChrome';
import { KeyboardAwareScrollView, TextInput } from '@/components/KeyboardAwareScroll';
import { C, F } from '@/constants/translationStyles';
import { useStableTokenGetter } from '@/lib/auth';
import { deleteAccount, getAccount, updateAccountName } from '@/lib/account';

export type AccountSection = 'profile' | 'email' | 'password' | 'delete';
const sectionTitles: Record<AccountSection, string> = {
  profile: 'Edit display name',
  email: 'Change email',
  password: 'Password',
  delete: 'Delete account',
};

type AccountPanelProps = {
  section?: AccountSection;
  onBack: () => void;
  onMenu?: () => void;
  onSignOut: () => void;
  onDeleted: () => Promise<void> | void;
};

function errorMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') return fallback;
  const clerkErrors = (error as { errors?: unknown }).errors;
  if (Array.isArray(clerkErrors)) {
    const entry = clerkErrors.find((item) => item && typeof item === 'object') as
      { code?: unknown; longMessage?: unknown; message?: unknown } | undefined;
    if (typeof entry?.code === 'string' && /reauth|session|verification|auth/i.test(entry.code)) {
      return 'For your security, sign in again or complete the requested verification, then retry this change.';
    }
    if (typeof entry?.longMessage === 'string') return entry.longMessage;
    if (typeof entry?.message === 'string') return entry.message;
  }
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' && message ? message : fallback;
}

function isReverificationCancelled(error: unknown): boolean {
  return !!error && typeof error === 'object' &&
    (error as { code?: unknown }).code === 'reverification_cancelled';
}

type ClerkUser = NonNullable<ReturnType<typeof useUser>['user']>;
type EmailAddress = Awaited<ReturnType<ClerkUser['createEmailAddress']>>;
type EmailOperationContext = { ownerId: string; generation: number; user: ClerkUser };
type ReverificationPrompt = {
  id: number;
  ownerId: string;
  generation: number;
  cancel: () => void;
  complete: () => void;
  level?: 'first_factor' | 'second_factor' | 'multi_factor';
};

function ActionButton({ label, onPress, disabled = false, secondary = false }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 52,
        paddingHorizontal: 20,
        borderRadius: 26,
        backgroundColor: secondary ? C.paper : C.violet,
        borderWidth: secondary ? 1 : 0,
        borderColor: C.border,
        alignSelf: 'flex-start',
        justifyContent: 'center',
        marginTop: 18,
        opacity: disabled || pressed ? 0.65 : 1,
      })}
    >
      <Text style={{ color: secondary ? C.ink : C.paper, fontFamily: F.bold, fontSize: 14 }}>
        {label}
      </Text>
    </Pressable>
  );
}

const labelStyle = { color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.2, marginTop: 22 } as const;
const inputStyle = {
  minHeight: 52,
  borderRadius: 14,
  borderWidth: 1,
  borderColor: C.border,
  backgroundColor: C.paper,
  color: C.ink,
  fontFamily: F.regular,
  fontSize: 16,
  paddingHorizontal: 15,
  marginTop: 8,
} as const;
const cardStyle = { backgroundColor: C.mist, borderRadius: 20, padding: 21, marginTop: 18 } as const;
const sectionTitleStyle = { color: C.ink, fontFamily: F.bold, fontSize: 18 } as const;
const bodyStyle = { color: C.body, fontFamily: F.regular, fontSize: 14, lineHeight: 22, marginTop: 8 } as const;

export function AccountPanel({
  section,
  onBack,
  onMenu,
  onSignOut,
  onDeleted,
}: AccountPanelProps) {
  const { user, isLoaded: userLoaded } = useUser();
  const { session } = useSession();
  const { getToken: clerkGetToken, isLoaded: authLoaded, isSignedIn, userId } = useAuth();
  const getToken = useStableTokenGetter(clerkGetToken);
  const activeOwnerId = authLoaded && isSignedIn && userId ? userId : null;
  const authOwnerRef = useRef({ ownerId: activeOwnerId, generation: 0 });
  if (authOwnerRef.current.ownerId !== activeOwnerId) {
    authOwnerRef.current = { ownerId: activeOwnerId, generation: authOwnerRef.current.generation + 1 };
  }
  const isCurrentOwner = useCallback((ownerId: string, generation: number) =>
    authOwnerRef.current.ownerId === ownerId && authOwnerRef.current.generation === generation, []);
  const [profileError, setProfileError] = useState('');
  const [profileBusy, setProfileBusy] = useState(true);
  const [profileReady, setProfileReady] = useState(false);
  const [profileRefresh, setProfileRefresh] = useState(0);
  const [accountStatus, setAccountStatus] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState('');
  const [nameMessage, setNameMessage] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [pendingEmail, setPendingEmail] = useState<EmailAddress | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [emailMessage, setEmailMessage] = useState('');
  const [reverificationPrompt, setReverificationPrompt] = useState<ReverificationPrompt | null>(null);
  const [reverificationMethod, setReverificationMethod] = useState<'password' | 'email_code' | null>(null);
  const [reverificationReady, setReverificationReady] = useState(false);
  const [reverificationBusy, setReverificationBusy] = useState(false);
  const [reverificationPassword, setReverificationPassword] = useState('');
  const [reverificationCode, setReverificationCode] = useState('');
  const [reverificationError, setReverificationError] = useState('');
  const [reverificationEmail, setReverificationEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordMessage, setPasswordMessage] = useState('');
  const [deleteVisible, setDeleteVisible] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [deleteAcknowledged, setDeleteAcknowledged] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const emailOperationContextRef = useRef<EmailOperationContext | null>(null);
  const reverificationPromptRef = useRef<ReverificationPrompt | null>(null);
  const reverificationIdRef = useRef(0);

  const setActiveReverificationPrompt = useCallback((prompt: ReverificationPrompt | null) => {
    reverificationPromptRef.current = prompt;
    setReverificationPrompt(prompt);
  }, []);

  const handleNeedsReverification = useCallback(({
    cancel,
    complete,
    level,
  }: {
    cancel: () => void;
    complete: () => void;
    level?: ReverificationPrompt['level'];
  }) => {
    const context = emailOperationContextRef.current;
    if (!context || context.user.id !== context.ownerId || !isCurrentOwner(context.ownerId, context.generation)) {
      cancel();
      return;
    }
    setActiveReverificationPrompt({
      id: ++reverificationIdRef.current,
      ownerId: context.ownerId,
      generation: context.generation,
      cancel,
      complete,
      level,
    });
    setReverificationMethod(null);
    setReverificationReady(false);
    setReverificationPassword('');
    setReverificationCode('');
    setReverificationError('');
  }, [isCurrentOwner, setActiveReverificationPrompt]);

  const createEmailAddressWithReverification = useReverification(
    (ownerId: string, generation: number, requestUser: ClerkUser, email: string) => {
      if (!isCurrentOwner(ownerId, generation) || requestUser.id !== ownerId) {
        throw new Error('Your account changed before the email request completed. Retry from the current account.');
      }
      return requestUser.createEmailAddress({ email });
    },
    { onNeedsReverification: handleNeedsReverification },
  );
  const prepareEmailVerificationWithReverification = useReverification(
    (ownerId: string, generation: number, requestUser: ClerkUser, emailAddress: EmailAddress) => {
      if (!isCurrentOwner(ownerId, generation) || requestUser.id !== ownerId) {
        throw new Error('Your account changed before the email request completed. Retry from the current account.');
      }
      return emailAddress.prepareVerification({ strategy: 'email_code' });
    },
    { onNeedsReverification: handleNeedsReverification },
  );
  const attemptEmailVerificationWithReverification = useReverification(
    (ownerId: string, generation: number, requestUser: ClerkUser, emailAddress: EmailAddress, code: string) => {
      if (!isCurrentOwner(ownerId, generation) || requestUser.id !== ownerId) {
        throw new Error('Your account changed before the email request completed. Retry from the current account.');
      }
      return emailAddress.attemptVerification({ code });
    },
    { onNeedsReverification: handleNeedsReverification },
  );
  const promoteEmailWithReverification = useReverification(
    (ownerId: string, generation: number, requestUser: ClerkUser, emailAddressId: string) => {
      if (!isCurrentOwner(ownerId, generation) || requestUser.id !== ownerId) {
        throw new Error('Your account changed before the email request completed. Retry from the current account.');
      }
      return requestUser.update({ primaryEmailAddressId: emailAddressId });
    },
    { onNeedsReverification: handleNeedsReverification },
  );
  const removeEmailWithReverification = useReverification(
    (ownerId: string, generation: number, requestUser: ClerkUser, emailAddress: NonNullable<ClerkUser['primaryEmailAddress']>) => {
      if (!isCurrentOwner(ownerId, generation) || requestUser.id !== ownerId) {
        throw new Error('Your account changed before the email request completed. Retry from the current account.');
      }
      return emailAddress.destroy();
    },
    { onNeedsReverification: handleNeedsReverification },
  );

  const captureEmailOperationContext = (): EmailOperationContext | null => {
    const ownerId = activeOwnerId;
    const generation = authOwnerRef.current.generation;
    if (!ownerId || !user || user.id !== ownerId || !isCurrentOwner(ownerId, generation)) return null;
    const context = { ownerId, generation, user };
    emailOperationContextRef.current = context;
    return context;
  };

  const clearReverificationState = () => {
    setActiveReverificationPrompt(null);
    setReverificationMethod(null);
    setReverificationReady(false);
    setReverificationBusy(false);
    setReverificationPassword('');
    setReverificationCode('');
    setReverificationError('');
    setReverificationEmail('');
  };

  const cancelReverification = () => {
    const prompt = reverificationPrompt;
    clearReverificationState();
    prompt?.cancel();
  };

  const completeReverification = (prompt: ReverificationPrompt) => {
    if (!isCurrentOwner(prompt.ownerId, prompt.generation)) {
      prompt.cancel();
      clearReverificationState();
      return;
    }
    clearReverificationState();
    prompt.complete();
  };

  useEffect(() => {
    const prompt = reverificationPrompt;
    if (!prompt) return;
    let active = true;
    const requestSession = session;
    const requestUser = user;
    const isCurrentRequest = () => active &&
      reverificationPromptRef.current?.id === prompt.id &&
      isCurrentOwner(prompt.ownerId, prompt.generation) &&
      requestUser?.id === prompt.ownerId &&
      requestSession?.user?.id === prompt.ownerId;
    setReverificationBusy(true);
    setReverificationReady(false);
    setReverificationError('');
    if (!isCurrentRequest() || !requestSession || !requestUser) {
      setReverificationError('Your session changed. Reopen the email change and try again.');
      setReverificationBusy(false);
      return () => { active = false; };
    }
    void (async () => {
      try {
        const verification = await requestSession.startVerification({
          level: prompt.level ?? 'first_factor',
        });
        if (!isCurrentRequest()) return;
        if (verification.status === 'complete') {
          completeReverification(prompt);
          return;
        }
        if (verification.status !== 'needs_first_factor') {
          throw new Error('This action requires a different verification factor. Sign in again and retry.');
        }
        if (requestUser.passwordEnabled) {
          const hasPassword = verification.supportedFirstFactors?.some((factor) => factor.strategy === 'password');
          if (!hasPassword) throw new Error('Password verification is unavailable for this session. Sign in again and retry.');
          setReverificationMethod('password');
          setReverificationReady(true);
          return;
        }
        const primaryEmailId = requestUser.primaryEmailAddressId;
        const emailFactor = verification.supportedFirstFactors?.find((factor) =>
          factor.strategy === 'email_code' &&
          factor.emailAddressId === primaryEmailId &&
          factor.primary !== false,
        );
        if (!primaryEmailId || !emailFactor || emailFactor.strategy !== 'email_code' ||
            requestUser.primaryEmailAddress?.verification.status !== 'verified') {
          throw new Error('A verified primary email code is unavailable. Verify your primary email, then retry this change.');
        }
        await requestSession.prepareFirstFactorVerification({
          strategy: 'email_code',
          emailAddressId: primaryEmailId,
        });
        if (!isCurrentRequest()) return;
        setReverificationEmail(emailFactor.safeIdentifier);
        setReverificationMethod('email_code');
        setReverificationReady(true);
      } catch (error) {
        if (isCurrentRequest()) {
          setReverificationError(errorMessage(error, 'Your session could not be reverified.'));
        }
      } finally {
        if (isCurrentRequest()) setReverificationBusy(false);
      }
    })();
    return () => { active = false; };
  }, [reverificationPrompt?.id, session?.id, user?.id]);

  const verifyForReverification = async () => {
    const prompt = reverificationPrompt;
    const requestSession = session;
    if (!prompt || !requestSession || reverificationBusy || !reverificationReady ||
        !isCurrentOwner(prompt.ownerId, prompt.generation) || requestSession.user?.id !== prompt.ownerId) return;
    setReverificationBusy(true);
    setReverificationError('');
    try {
      const verification = reverificationMethod === 'password'
        ? await requestSession.attemptFirstFactorVerification({
            strategy: 'password',
            password: reverificationPassword,
          })
        : await requestSession.attemptFirstFactorVerification({
            strategy: 'email_code',
            code: reverificationCode.trim(),
          });
      if (!isCurrentOwner(prompt.ownerId, prompt.generation) ||
          reverificationPromptRef.current?.id !== prompt.id) return;
      if (verification.status !== 'complete') {
        throw new Error('That verification was not completed. Check your credentials and try again.');
      }
      completeReverification(prompt);
    } catch (error) {
      if (isCurrentOwner(prompt.ownerId, prompt.generation)) {
        setReverificationError(errorMessage(error, 'Your session could not be reverified.'));
      }
    } finally {
      if (isCurrentOwner(prompt.ownerId, prompt.generation)) setReverificationBusy(false);
    }
  };

  useEffect(() => {
    if (!user) {
      return;
    }
    setFirstName(user.firstName ?? '');
    setLastName(user.lastName ?? '');
  }, [activeOwnerId, user?.id]);

  useEffect(() => {
    setNameBusy(false);
    setNameError('');
    setNameMessage('');
  }, [activeOwnerId]);

  useEffect(() => {
    const prompt = reverificationPrompt;
    if (prompt && !isCurrentOwner(prompt.ownerId, prompt.generation)) {
      prompt.cancel();
      clearReverificationState();
    }
    emailOperationContextRef.current = null;
    setPendingEmail(null);
    setEmailCode('');
    setEmailBusy(false);
    setEmailError('');
    setEmailMessage('');
  }, [activeOwnerId]);

  useEffect(() => {
    let active = true;
    if (!userLoaded || !user) {
      setProfileBusy(!userLoaded);
      return;
    }
    setProfileBusy(true);
    setProfileReady(false);
    setProfileError('');
    setAccountStatus('');
    void getAccount(getToken).then((profile) => {
      if (!active) return;
      setAccountStatus(profile.status);
      setProfileReady(true);
    }).catch((error: unknown) => {
      if (!active) return;
      setAccountStatus('');
      setProfileReady(false);
      setProfileError(errorMessage(error, 'Your account details could not be loaded.'));
    }).finally(() => {
      if (active) setProfileBusy(false);
    });
    return () => { active = false; };
  }, [getToken, profileRefresh, user?.id, userLoaded]);

  const saveName = async () => {
    const ownerId = activeOwnerId;
    const generation = authOwnerRef.current.generation;
    const requestUser = user;
    if (!ownerId || !requestUser || requestUser.id !== ownerId || nameBusy) return;
    const nextFirstName = firstName.trim();
    const nextLastName = lastName.trim();
    setNameBusy(true);
    setNameError('');
    setNameMessage('');
    try {
      const token = await getToken();
      if (!token) throw new Error('Sign in to continue. Your account settings are linked to your account.');
      if (!isCurrentOwner(ownerId, generation)) return;
      await updateAccountName(async () => token, nextFirstName, nextLastName);
      if (!isCurrentOwner(ownerId, generation)) return;
      await requestUser.reload();
      if (!isCurrentOwner(ownerId, generation)) return;
      setFirstName(nextFirstName);
      setLastName(nextLastName);
      setNameMessage('Your display name has been updated.');
    } catch (error) {
      if (isCurrentOwner(ownerId, generation)) {
        setNameError(errorMessage(error, 'Your display name could not be updated.'));
      }
    } finally {
      if (isCurrentOwner(ownerId, generation)) setNameBusy(false);
    }
  };

  const addEmail = async () => {
    if (emailBusy) return;
    const normalized = newEmail.trim();
    if (!normalized) {
      setEmailError('Enter the new email address first.');
      return;
    }
    const context = captureEmailOperationContext();
    if (!context) return;
    setEmailBusy(true);
    setEmailError('');
    setEmailMessage('');
    try {
      const added = await createEmailAddressWithReverification(
        context.ownerId, context.generation, context.user, normalized,
      );
      if (!isCurrentOwner(context.ownerId, context.generation)) return;
      await prepareEmailVerificationWithReverification(
        context.ownerId, context.generation, context.user, added,
      );
      if (!isCurrentOwner(context.ownerId, context.generation)) return;
      setPendingEmail(added);
      setEmailCode('');
      setEmailMessage(`A verification code was sent to ${normalized}.`);
    } catch (error) {
      if (isCurrentOwner(context.ownerId, context.generation) && !isReverificationCancelled(error)) {
        setEmailError(errorMessage(error, 'The verification email could not be sent.'));
      }
    } finally {
      if (isCurrentOwner(context.ownerId, context.generation)) {
        setEmailBusy(false);
        emailOperationContextRef.current = null;
      }
    }
  };

  const resendEmailCode = async () => {
    if (!pendingEmail || emailBusy) return;
    const context = captureEmailOperationContext();
    if (!context) return;
    setEmailBusy(true);
    setEmailError('');
    setEmailMessage('');
    try {
      await prepareEmailVerificationWithReverification(
        context.ownerId, context.generation, context.user, pendingEmail,
      );
      if (!isCurrentOwner(context.ownerId, context.generation)) return;
      setEmailMessage('A new verification code has been sent.');
    } catch (error) {
      if (isCurrentOwner(context.ownerId, context.generation) && !isReverificationCancelled(error)) {
        setEmailError(errorMessage(error, 'A new verification code could not be sent.'));
      }
    } finally {
      if (isCurrentOwner(context.ownerId, context.generation)) {
        setEmailBusy(false);
        emailOperationContextRef.current = null;
      }
    }
  };

  const verifyAndPromoteEmail = async () => {
    if (!pendingEmail || emailBusy) return;
    const context = captureEmailOperationContext();
    if (!context) return;
    setEmailBusy(true);
    setEmailError('');
    setEmailMessage('');
    try {
      const verifiedAddress = await attemptEmailVerificationWithReverification(
        context.ownerId, context.generation, context.user, pendingEmail, emailCode.trim(),
      );
      if (!isCurrentOwner(context.ownerId, context.generation)) return;
      if (verifiedAddress.verification.status !== 'verified') {
        throw new Error('That code could not be confirmed. Check it and try again.');
      }
      const oldPrimary = context.user.primaryEmailAddress;
      const updatedUser = await promoteEmailWithReverification(
        context.ownerId, context.generation, context.user, verifiedAddress.id,
      );
      if (!isCurrentOwner(context.ownerId, context.generation)) return;
      if (updatedUser.primaryEmailAddressId !== verifiedAddress.id) {
        throw new Error('Your new email is verified, but could not be set as primary. Your existing email remains in place; retry the change.');
      }
      if (oldPrimary && oldPrimary.id !== verifiedAddress.id) {
        try {
          await removeEmailWithReverification(
            context.ownerId, context.generation, context.user, oldPrimary,
          );
          if (!isCurrentOwner(context.ownerId, context.generation)) return;
        } catch {
          if (!isCurrentOwner(context.ownerId, context.generation)) return;
          setEmailMessage('Your new email is primary. The old email could not be removed; it is still attached to your account.');
          setPendingEmail(null);
          setNewEmail('');
          setEmailCode('');
          return;
        }
      }
      setEmailMessage('Your new email is verified and is now primary.');
      setPendingEmail(null);
      setNewEmail('');
      setEmailCode('');
    } catch (error) {
      if (isCurrentOwner(context.ownerId, context.generation) && !isReverificationCancelled(error)) {
        setEmailError(errorMessage(error, 'The new email could not be verified.'));
      }
    } finally {
      if (isCurrentOwner(context.ownerId, context.generation)) {
        setEmailBusy(false);
        emailOperationContextRef.current = null;
      }
    }
  };

  const changePassword = async () => {
    if (!user || passwordBusy) return;
    setPasswordError('');
    setPasswordMessage('');
    if (newPassword.length < 8) {
      setPasswordError('Choose a password with at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('The new passwords do not match.');
      return;
    }
    if (user.passwordEnabled && !currentPassword) {
      setPasswordError('Enter your current password to confirm this change.');
      return;
    }
    setPasswordBusy(true);
    try {
      await user.updatePassword({
        newPassword,
        ...(user.passwordEnabled ? { currentPassword } : {}),
        signOutOfOtherSessions: true,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMessage('Your password was changed. Other active sessions have been signed out.');
    } catch (error) {
      setPasswordError(errorMessage(error, 'Your password could not be changed.'));
    } finally {
      setPasswordBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteAcknowledged || deleteText.trim() !== 'DELETE' || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await deleteAccount(getToken);
      setDeleteVisible(false);
      await onDeleted();
    } catch (error) {
      if (error && typeof error === 'object' && (error as { status?: unknown }).status === 503) {
        setAccountStatus('deleting');
      }
      setDeleteError(errorMessage(error, 'Your account could not be deleted. No account data was removed.'));
    } finally {
      setDeleteBusy(false);
    }
  };

  const primaryVerified = user?.primaryEmailAddress?.verification.status === 'verified';
  const reverificationVisible = !!reverificationPrompt &&
    isCurrentOwner(reverificationPrompt.ownerId, reverificationPrompt.generation);
  const accountDeleting = accountStatus === 'deleting' || accountStatus === 'deleted';
  const mutationBlocked = profileBusy || !profileReady || accountDeleting;

  return (
    <>
      <KeyboardAwareScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 27, paddingBottom: 38, width: '100%', maxWidth: 520, alignSelf: 'center' }}
        keyboardShouldPersistTaps="handled"
      >
        <BrandHeader onBack={onBack} />
        <View style={{ paddingTop: section ? 18 : 46 }}>
          <Text style={{ color: C.deepViolet, fontFamily: F.mono, fontSize: 11, letterSpacing: 1.5 }}>{section ? 'MANAGE ACCOUNT' : 'ACCOUNT'}</Text>
          <Text accessibilityRole="header" style={{ color: C.ink, fontFamily: F.display, fontSize: section ? 30 : 40, lineHeight: section ? 38 : 49, marginTop: 14 }}>
            {section === 'password' ? (user?.passwordEnabled ? 'Change password' : 'Set password') : section ? sectionTitles[section] : 'Your account'}
          </Text>
          {!!profileError && (
            <>
              <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 14, lineHeight: 21, marginTop: 16 }}>{profileError}</Text>
              <ActionButton label="Retry account details" onPress={() => setProfileRefresh((value) => value + 1)} disabled={profileBusy} secondary />
            </>
          )}
          {accountDeleting && (
            <View accessibilityRole="alert" style={[cardStyle, { borderWidth: 1, borderColor: C.alert }]}>
              <Text style={{ color: C.alert, fontFamily: F.bold, fontSize: 16 }}>Account deletion is still being processed</Text>
              <Text style={bodyStyle}>Your profile, email, and password changes are paused. Retry deletion below to complete the request.</Text>
            </View>
          )}
          {(!section || section === 'profile') && <View style={cardStyle}>
            <Text style={sectionTitleStyle}>Profile</Text>
            <Text style={bodyStyle}>{user?.primaryEmailAddress?.emailAddress ?? 'Loading account…'}</Text>
            <Text style={{ color: primaryVerified ? C.deepViolet : C.alert, fontFamily: F.medium, fontSize: 13, marginTop: 8 }}>
              {primaryVerified ? 'Email verified' : 'Email not verified'}
            </Text>
            <Text style={labelStyle}>FIRST NAME</Text>
            <TextInput accessibilityLabel="First name" style={inputStyle} value={firstName} onChangeText={setFirstName} editable={!nameBusy && !mutationBlocked} autoComplete="given-name" />
            <Text style={labelStyle}>LAST NAME</Text>
            <TextInput accessibilityLabel="Last name" style={inputStyle} value={lastName} onChangeText={setLastName} editable={!nameBusy && !mutationBlocked} autoComplete="family-name" />
            {!!nameError && <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>{nameError}</Text>}
            {!!nameMessage && <Text style={{ color: C.deepViolet, fontFamily: F.regular, fontSize: 13, marginTop: 10 }}>{nameMessage}</Text>}
            <ActionButton label={nameBusy ? 'Saving…' : 'Save display name'} onPress={() => { void saveName(); }} disabled={nameBusy || !user || mutationBlocked} />
          </View>}

          {(!section || section === 'email') && <View style={cardStyle}>
            <Text style={sectionTitleStyle}>Email address</Text>
            <Text style={bodyStyle}>Add and verify a new address before making it primary. Your current address stays on the account until the new one is confirmed.</Text>
            {!pendingEmail ? (
              <>
                <Text style={labelStyle}>NEW EMAIL ADDRESS</Text>
                <TextInput
                  accessibilityLabel="New email address"
                  style={inputStyle}
                  value={newEmail}
                  onChangeText={setNewEmail}
                  placeholder="you@example.com"
                  placeholderTextColor={C.grey}
                  autoCapitalize="none"
                  autoComplete="email"
                  keyboardType="email-address"
                  editable={!emailBusy && !mutationBlocked}
                />
              </>
            ) : (
              <>
                <Text style={labelStyle}>VERIFICATION CODE</Text>
                <TextInput
                  accessibilityLabel="New email verification code"
                  style={inputStyle}
                  value={emailCode}
                  onChangeText={setEmailCode}
                  placeholder="Enter the code"
                  placeholderTextColor={C.grey}
                  keyboardType="number-pad"
                  editable={!emailBusy && !mutationBlocked}
                />
              </>
            )}
            {!!emailError && <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>{emailError}</Text>}
            {!!emailMessage && <Text style={{ color: C.deepViolet, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>{emailMessage}</Text>}
            {pendingEmail ? (
              <>
                <ActionButton label={emailBusy ? 'Please wait…' : 'Verify and make primary'} onPress={() => { void verifyAndPromoteEmail(); }} disabled={emailBusy || !emailCode.trim() || mutationBlocked} />
                <ActionButton label={emailBusy ? 'Please wait…' : 'Resend code'} onPress={() => { void resendEmailCode(); }} disabled={emailBusy || mutationBlocked} secondary />
                <Pressable accessibilityRole="button" onPress={() => { setPendingEmail(null); setEmailCode(''); setEmailError(''); setEmailMessage(''); }} style={{ minHeight: 46, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 4 }}>
                  <Text style={{ color: C.deepViolet, fontFamily: F.medium, fontSize: 14 }}>Cancel email change</Text>
                </Pressable>
              </>
            ) : (
              <ActionButton label={emailBusy ? 'Sending code…' : 'Send verification code'} onPress={() => { void addEmail(); }} disabled={emailBusy || !newEmail.trim() || mutationBlocked} />
            )}
          </View>}

          {(!section || section === 'password') && <View style={cardStyle}>
            <Text style={sectionTitleStyle}>Password</Text>
            <Text style={bodyStyle}>Choose a new password. Other active sessions will be signed out after the change.</Text>
            {user?.passwordEnabled && (
              <>
                <Text style={labelStyle}>CURRENT PASSWORD</Text>
                <TextInput accessibilityLabel="Current password" style={inputStyle} value={currentPassword} onChangeText={setCurrentPassword} secureTextEntry autoComplete="current-password" editable={!passwordBusy && !mutationBlocked} />
              </>
            )}
            <Text style={labelStyle}>NEW PASSWORD</Text>
            <TextInput accessibilityLabel="New password" style={inputStyle} value={newPassword} onChangeText={setNewPassword} secureTextEntry autoComplete="new-password" editable={!passwordBusy && !mutationBlocked} />
            <Text style={labelStyle}>CONFIRM NEW PASSWORD</Text>
            <TextInput accessibilityLabel="Confirm new password" style={inputStyle} value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry autoComplete="new-password" editable={!passwordBusy && !mutationBlocked} />
            {!!passwordError && <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>{passwordError}</Text>}
            {!!passwordMessage && <Text style={{ color: C.deepViolet, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>{passwordMessage}</Text>}
            <ActionButton label={passwordBusy ? 'Updating…' : 'Update password'} onPress={() => { void changePassword(); }} disabled={passwordBusy || !newPassword || !confirmPassword || mutationBlocked} />
          </View>}


          {(!section || section === 'delete' || accountDeleting) && <View style={[cardStyle, { borderWidth: 1, borderColor: C.alert }]}>
            <Text style={{ color: C.alert, fontFamily: F.bold, fontSize: 18 }}>Delete account</Text>
            <Text style={bodyStyle}>Deleting your account permanently removes your minutes, account data, and associated media. This cannot be undone. Any welcome-minutes eligibility is retained and cannot be reclaimed.</Text>
            <ActionButton label={accountDeleting ? 'Retry account deletion' : 'Delete my account'} onPress={() => { setDeleteText(''); setDeleteAcknowledged(false); setDeleteError(''); setDeleteVisible(true); }} secondary />
          </View>}
          {!section && <ActionButton label="Sign out" onPress={onSignOut} secondary />}
        </View>
        <BuildLabel />
      </KeyboardAwareScrollView>
      <Modal visible={deleteVisible} animationType="fade" transparent onRequestClose={() => { if (!deleteBusy) setDeleteVisible(false); }}>
        <KeyboardAwareScrollView style={{ flex: 1, backgroundColor: 'rgba(20, 15, 31, 0.48)' }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}>
          <View style={{ width: '100%', maxWidth: 460, alignSelf: 'center', backgroundColor: C.paper, borderRadius: 22, padding: 24 }}>
            <Text style={{ color: C.alert, fontFamily: F.display, fontSize: 28 }}>Permanently delete?</Text>
            <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 15, lineHeight: 24, marginTop: 12 }}>
              This removes your account, remaining credits, and associated media. This cannot be undone. Any welcome-minutes eligibility is retained and cannot be reclaimed.
            </Text>
            <Text style={labelStyle}>TYPE DELETE TO CONTINUE</Text>
            <TextInput accessibilityLabel="Type DELETE to confirm account deletion" style={inputStyle} value={deleteText} onChangeText={setDeleteText} autoCapitalize="characters" editable={!deleteBusy} />
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: deleteAcknowledged }} onPress={() => setDeleteAcknowledged((checked) => !checked)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginTop: 12 }}>
              <View style={{ width: 23, height: 23, borderWidth: 1.5, borderColor: deleteAcknowledged ? C.violet : C.grey, borderRadius: 5, backgroundColor: deleteAcknowledged ? C.violet : C.paper, alignItems: 'center', justifyContent: 'center' }}>
                {deleteAcknowledged && <Text style={{ color: C.paper, fontFamily: F.bold }}>✓</Text>}
              </View>
              <Text style={{ color: C.body, fontFamily: F.regular, fontSize: 14, lineHeight: 20, flex: 1 }}>I understand this permanently deletes my minutes, account, and media.</Text>
            </Pressable>
            {!!deleteError && <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>{deleteError}</Text>}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
              <ActionButton label="Keep my account" onPress={() => setDeleteVisible(false)} disabled={deleteBusy} secondary />
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: deleteBusy || deleteText.trim() !== 'DELETE' || !deleteAcknowledged }}
                disabled={deleteBusy || deleteText.trim() !== 'DELETE' || !deleteAcknowledged}
                onPress={() => { void confirmDelete(); }}
                style={{ minHeight: 52, paddingHorizontal: 20, borderRadius: 26, backgroundColor: C.alert, justifyContent: 'center', marginTop: 18, opacity: deleteBusy || deleteText.trim() !== 'DELETE' || !deleteAcknowledged ? 0.55 : 1 }}
              >
                <Text style={{ color: C.paper, fontFamily: F.bold, fontSize: 14 }}>{deleteBusy ? 'Deleting…' : 'Permanently delete'}</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAwareScrollView>
      </Modal>
      <Modal visible={reverificationVisible} animationType="fade" transparent onRequestClose={cancelReverification}>
        <KeyboardAwareScrollView style={{ flex: 1, backgroundColor: 'rgba(20, 15, 31, 0.48)' }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}>
          <View style={{ width: '100%', maxWidth: 460, alignSelf: 'center', backgroundColor: C.paper, borderRadius: 22, padding: 24 }}>
            <Text style={{ color: C.ink, fontFamily: F.display, fontSize: 28 }}>Confirm it’s you</Text>
            <Text style={bodyStyle}>
              {reverificationMethod === 'email_code'
                ? `Enter the verification code sent to your primary email${reverificationEmail ? ` (${reverificationEmail})` : ''}.`
                : reverificationMethod === 'password'
                  ? 'For your security, re-enter your current password before continuing this email change.'
                  : 'Verify your current Clerk session to continue this email change.'}
            </Text>
            {reverificationBusy && !reverificationReady ? (
              <Text style={{ color: C.grey, fontFamily: F.regular, fontSize: 14, marginTop: 18 }}>Preparing secure verification…</Text>
            ) : reverificationMethod === 'password' ? (
              <>
                <Text style={labelStyle}>CURRENT PASSWORD</Text>
                <TextInput
                  accessibilityLabel="Current password to verify this session"
                  style={inputStyle}
                  value={reverificationPassword}
                  onChangeText={setReverificationPassword}
                  secureTextEntry
                  autoComplete="current-password"
                  editable={!reverificationBusy}
                />
              </>
            ) : reverificationMethod === 'email_code' ? (
              <>
                <Text style={labelStyle}>PRIMARY EMAIL CODE</Text>
                <TextInput
                  accessibilityLabel="Primary email reverification code"
                  style={inputStyle}
                  value={reverificationCode}
                  onChangeText={setReverificationCode}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  editable={!reverificationBusy}
                />
              </>
            ) : null}
            {!!reverificationError && (
              <Text accessibilityRole="alert" style={{ color: C.alert, fontFamily: F.regular, fontSize: 13, lineHeight: 20, marginTop: 10 }}>
                {reverificationError}
              </Text>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 }}>
              <ActionButton label="Cancel" onPress={cancelReverification} secondary />
              <ActionButton
                label={reverificationBusy ? 'Verifying…' : 'Verify and continue'}
                onPress={() => { void verifyForReverification(); }}
                disabled={!reverificationReady || reverificationBusy ||
                  (reverificationMethod === 'password' && !reverificationPassword) ||
                  (reverificationMethod === 'email_code' && !reverificationCode.trim())}
              />
            </View>
          </View>
        </KeyboardAwareScrollView>
      </Modal>
    </>
  );
}