import AsyncStorage from '@react-native-async-storage/async-storage';
import { sourceLanguageName } from '@workspace/api-client-react/language-groups';
import { purchaseDrafts } from '@/lib/topUpReturn';
const AFRICAN_SOURCE = new Set(['af', 'am', 'mg', 'sw', 'zu', 'yo', 'ha', 'ig']);
import * as DocumentPicker from 'expo-document-picker';
import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppTabBar } from '@/components/AppTabBar';
import { NetworkNotice } from '@/components/NetworkNotice';
import type { AppTab } from '@/components/AppTabBar';
import { TranslateHome, TranslateHomeHeader } from '@/components/TranslateHome';
import { SubtitleStyleSheet } from '@/components/SubtitleStyleSheet';
import { DEFAULT_SUBTITLE_STYLE, loadSubtitleStyle, saveSubtitleStyle, subtitleStyleLabel, type SubtitleStyle } from '@/lib/subtitleStyle';
import { LanguageSheet } from '@/components/LanguageSheet';
import { ConfirmSheet } from '@/components/ConfirmSheet';
import { MePanel } from '@/components/MePanel';
import { useRecentLanguages } from '@/hooks/useRecentLanguages';
import { useConfirmDetails } from '@/hooks/useConfirmDetails';
import { usePreparation } from '@/hooks/usePreparation';
import { readMediaMetadata } from '@/lib/mediaMetadata';
import { localMinutes, needsSourceChoice, progressLabel, quoteReady, topSourceCandidates } from '@/lib/quoteReadiness';
import { useConfirmFlow } from '@/hooks/useConfirmFlow';
import { useAuth, useClerk, useUser, useSignIn, useSignUp } from '@clerk/expo';
import { useQueryClient } from '@tanstack/react-query';

import appColors from '@/constants/colors';
import { C, F, translationStyles as styles } from '@/constants/translationStyles';
import { PrimaryButton, StatusLine } from '@/components/TranslationPanels';
import { AccountPanel } from '@/components/AccountPanel';
import type { AccountSection } from '@/components/AccountPanel';
import { TranslationQueueItem } from '@/components/TranslationQueueItem';
import type { QueueEntry } from '@/components/TranslationQueueItem';
import { LibraryHeader } from '@/components/library/LibraryHeader';
import { LibraryEmptyState } from '@/components/library/LibraryEmptyState';
import { matchesLibraryFilter, type LibraryFilter, type LibraryStatus } from '@/lib/library';
import { InfoPanel } from '@/components/BrandChrome';
import type { InfoPage } from '@/components/BrandChrome';
import { apiBase, AUDIO_MODE_STORAGE_KEY, DEFAULT_AUDIO_MODE, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, MAX_FILE_BYTES, MAX_FILE_MB, mediaTypeFrom } from '@/lib/translation';
import type { AudioMode, MediaFile } from '@/lib/translation';
import { LANGUAGES, AFRICAN_LANGUAGES } from '@/languages';
import { estimateVideoMinutes } from '@/lib/confirmEstimate';
import { intakeFirst } from '@/lib/intake';
import { mergeTracks, probeMediaFile, type Tracks } from '@/lib/mediaTracks';
import { useAfricanLanguages } from '@/hooks/useAfricanLanguages';
import { useServerLibrary } from '@/hooks/useServerLibrary';
import type { Language } from '@/languages';
import { AuthDialog } from '@/components/AuthDialog';
import { AndroidOnboarding } from '@/components/AndroidOnboarding';
import { GuestGiftPopup } from '@/components/GuestGiftPopup';
import { WelcomeBackSheet } from '@/components/WelcomeBackSheet';
import { useAndroidOnboarding } from '@/hooks/useAndroidOnboarding';
import { ensureStarterMinutes, getCredits, notifyMinutesChanged } from '@/lib/credits';
import { AppTopBar } from '@/components/AppTopBar';
import { getGuestToken, prepareGuestEntry, useTranslationTokenGetter } from '@/lib/guestTrial';
import { transferGuestAccount } from '@/lib/guestAccount';
import { flushAuthDiagnostics } from '@/lib/authDiagnostics';
import { newAuthReference, recordAuthFailure } from '@/lib/authDiagnostics';
import { cleanSignOut } from '@/lib/authSession';
import { formatMinuteShortfall } from '@/lib/minuteShortfall';
import { NoMinutesPopup } from '@/components/NoMinutesPopup';
import { bearerHeaders, useStableTokenGetter } from '@/lib/auth';
import { useFocusEffect } from 'expo-router';
import { androidBackTarget } from '@/lib/androidBack';

const isAndroidDevBuild = Platform.OS === 'android' && Constants.executionEnvironment !== 'storeClient';
const LEGACY_QUEUE_STORAGE_KEY = 'any-video-translate.active-queue';
const QUEUE_STORAGE_KEY_PREFIX = 'any-video-translate.active-queue.';

function queueStorageKey(ownerKey: string): string {
  return `${QUEUE_STORAGE_KEY_PREFIX}${ownerKey === 'guest' ? 'guest' : encodeURIComponent(ownerKey)}`;
}

function parseSavedQueue(raw: string): QueueEntry[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('Invalid saved queue');
  return parsed.flatMap((value: unknown) => {
    if (!value || typeof value !== 'object') return [];
    const entry = value as Partial<QueueEntry>;
    const media = entry.media;
    if (!Number.isSafeInteger(entry.id) || (entry.id ?? 0) <= 0 ||
        typeof entry.jobId !== 'string' || !/^[a-f0-9]{32}$/i.test(entry.jobId) ||
        typeof entry.languageCode !== 'string' || !entry.languageCode ||
        (entry.audioMode !== 'overlay' && entry.audioMode !== 'mute') ||
        !media || typeof media.uri !== 'string' || typeof media.name !== 'string' ||
        typeof media.mimeType !== 'string' || !Number.isFinite(media.sizeBytes)) return [];
    return [{
      id: entry.id!,
      jobId: entry.jobId,
      languageCode: entry.languageCode,
      sourceLanguage: typeof entry.sourceLanguage === 'string' ? entry.sourceLanguage : 'auto',
      audioMode: entry.audioMode,
      addSubtitles: entry.addSubtitles === true,
      subtitlesOnly: entry.subtitlesOnly === true,
      originalAudioPercent: typeof entry.originalAudioPercent === 'number' && entry.originalAudioPercent >= 0 && entry.originalAudioPercent <= 50 && entry.originalAudioPercent % 5 === 0 ? entry.originalAudioPercent : 0,
      media: { uri: media.uri, name: media.name, mimeType: media.mimeType, sizeBytes: media.sizeBytes },
    }];
  });
}

function languageFor(code: string): Language {
  return [...LANGUAGES, ...AFRICAN_LANGUAGES].find((language) => language.code === code) ??
    (LANGUAGES.find((language) => language.code === DEFAULT_LANGUAGE) as Language);
}

export default function Index() {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [tab, setTab] = useState<AppTab>('Translate');
  const [authVisible, setAuthVisible] = useState(false);
  const { user } = useUser();
  const { getToken: clerkGetToken, isLoaded: authLoaded, isSignedIn, userId } = useAuth();
  const onboarding = useAndroidOnboarding(authLoaded, !!isSignedIn);
  // A guest's completed Library is transferred only after server confirmation.
  const [signInShare, setSignInShare] = useState<{ uri: string; mimeType: string; name: string } | null>(null);
  const [guestStarting, setGuestStarting] = useState(false);
  const [guestStartError, setGuestStartError] = useState<string | null>(null);
  const [giftVisible, setGiftVisible] = useState(false);
  const [welcomeBackVisible, setWelcomeBackVisible] = useState(false);
  const [noMinutesVisible, setNoMinutesVisible] = useState(false);
  const [guestRemainingSeconds, setGuestRemainingSeconds] = useState<number | null>(null);
  const [authMode, setAuthMode] = useState<'sign-in' | 'create-account'>('sign-in');
  const pendingPurchase = useRef(false);
  const topUpReturn = useRef(false);
  const topUpDraft = useRef<{entries: ReturnType<typeof purchaseDrafts>; targetOwner: string | null} | null>(null);
  const [refreshPurchaseQuote, setRefreshPurchaseQuote] = useState(false);
  const [shareIntakeReady, setShareIntakeReady] = useState(Platform.OS !== 'android');
  useEffect(() => {
    if (onboarding.error) setMessage('We couldn’t save your preferences. You can keep going and try again.');
  }, [onboarding.error]);
  const getToken = useStableTokenGetter(clerkGetToken);
  const translationGetToken = useTranslationTokenGetter(clerkGetToken, userId);
  const { signOut } = useClerk();
  const { signIn: signInResource } = useSignIn();
  const { signUp: signUpResource } = useSignUp();
  const queryClient = useQueryClient();
  const accountEmail = user?.primaryEmailAddress?.emailAddress ?? null;
  const showAuth = useCallback(() => {
    setAuthMode('sign-in');
    setAuthVisible(true);
  }, []);
  const buyAsGuest = useCallback(() => {
    pendingPurchase.current = true;
    setAuthMode('create-account');
    setAuthVisible(true);
  }, []);
  const startGuest = useCallback(async () => {
    if (guestStarting) return;
    setGuestStarting(true);
    setGuestStartError(null);
    try {
      const { trialTransferred, gift } = await prepareGuestEntry();
      onboarding.finish();
      setInfoPage('Home');
      setTab('Translate');
      setGiftVisible(gift);
      setWelcomeBackVisible(trialTransferred);
    } catch (error) {
      setGuestStartError('We couldn’t check your free minutes. Check your connection and try again.');
    } finally { setGuestStarting(false); }
  }, [guestStarting, onboarding.finish]);
  const doSignOut = useCallback(async () => {
    setAuthVisible(false);
    setWelcomeBackVisible(false);
    pendingPurchase.current = false;
    topUpDraft.current = null;
    topUpReturn.current = false;
    try {
      await cleanSignOut(() => signOut(), async () => {
        await Promise.all([signInResource.reset(), signUpResource.reset()]);
      });
      queryClient.clear();
      notifyMinutesChanged();
    } catch {
      const reference = newAuthReference();
      void recordAuthFailure('session_activation', 'unknown', {code:'session_sign_out_incomplete'}, reference);
      Alert.alert('Sign-out didn’t finish', `Please check your connection and try signing out again. Reference: ${reference}`);
    }
  }, [signOut, signInResource, signUpResource, queryClient]);
  const [infoPage, setInfoPage] = useState<InfoPage>('Home');
  const [accountSection, setAccountSection] = useState<AccountSection>();
  const [pageHistory, setPageHistory] = useState<InfoPage[]>([]);
  const [languageCode, setLanguageCode] = useState(DEFAULT_LANGUAGE);
  const [sourceLanguage, setSourceLanguage] = useState('auto');
  const [choosingSource, setChoosingSource] = useState(false);
  const [audioMode, setAudioMode] = useState<AudioMode>(DEFAULT_AUDIO_MODE);
  const [addSubtitles, setAddSubtitles] = useState(false);
  const [subtitlesOnlyChoice, setSubtitlesOnlyChoice] = useState(false);
  const [originalAudioPercent, setOriginalAudioPercent] = useState(0);
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(DEFAULT_SUBTITLE_STYLE);
  const [styleSheetOpen, setStyleSheetOpen] = useState(false);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [languageChooserVisible, setLanguageChooserVisible] = useState(false);
  const [languageSearch, setLanguageSearch] = useState('');
  const [isPicking, setIsPicking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [starterReady, setStarterReady] = useState(false);
  const [transferRetry, setTransferRetry] = useState(0);
  const [transferBusy, setTransferBusy] = useState(false);
  const queueOwnerKey = !authLoaded
    ? 'guest'
    : isSignedIn
      ? userId ? `user:${userId}` : null
      : 'guest';
  useEffect(() => {
    let alive = true; setSubtitleStyle(DEFAULT_SUBTITLE_STYLE);
    if (queueOwnerKey) void loadSubtitleStyle(queueOwnerKey).then((v) => { if (alive) setSubtitleStyle(v); });
    return () => { alive = false; };
  }, [queueOwnerKey]);
  const queueLoadGeneration = useRef(0);
  const activeQueueOwnerRef = useRef<string | null>(queueOwnerKey);
  if (activeQueueOwnerRef.current !== queueOwnerKey) {
    activeQueueOwnerRef.current = queueOwnerKey;
    queueLoadGeneration.current += 1;
  }
  const [entryOwnerKey, setEntryOwnerKey] = useState<string | null>(null);
  const [loadedQueueOwnerKey, setLoadedQueueOwnerKey] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setStarterReady(false);
    if (!authLoaded || !isSignedIn || !userId) return;
    if (Platform.OS !== 'android') {
      setStarterReady(true);
      return;
    }
    setTransferBusy(true);
    void (async () => {
      try {
        await transferGuestAccount(getToken);
        if (active) {
          setStarterReady(true);
          setMessage(null);
          notifyMinutesChanged();
        }
      } catch (error) {
        if (active) setMessage(error instanceof Error ? error.message : 'Guest transfer could not be checked. Tap Retry guest transfer.');
      } finally {
        if (active) setTransferBusy(false);
      }
    })();
    return () => { active = false; };
  }, [authLoaded, isSignedIn, userId, getToken, transferRetry]);
  const [queueEntries, setQueueEntries] = useState<QueueEntry[]>([]);
  const mergeServerLibrary = useCallback((owner: string, entries: QueueEntry[]) => {
    if (activeQueueOwnerRef.current !== owner) return;
    setQueueEntries(previous => {
      if (activeQueueOwnerRef.current !== owner) return previous;
      const known = new Set(previous.flatMap(entry => entry.jobId ? [entry.jobId] : []));
      const additions = entries.filter(entry => entry.jobId && !known.has(entry.jobId));
      return additions.length ? [...previous, ...additions] : previous;
    });
  }, []);
  const [focusedQueueId, setFocusedQueueId] = useState<number | null>(null);
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');
  const [libraryStatuses, setLibraryStatuses] = useState<{ ownerKey: string; entries: Record<number, LibraryStatus> }>({ ownerKey: '', entries: {} });
  const reportLibraryStatus = useCallback((id: number, status: LibraryStatus, ownerKey: string) => {
    if (activeQueueOwnerRef.current !== ownerKey) return;
    setLibraryStatuses((previous) => {
      if (previous.ownerKey === ownerKey && previous.entries[id] === status) return previous;
      return { ownerKey, entries: { ...(previous.ownerKey === ownerKey ? previous.entries : {}), [id]: status } };
    });
  }, []);
  useEffect(() => { setLibraryFilter('all'); }, [queueOwnerKey]);
  const nextQueueId = useRef(0);
  const queueWrite = useRef<Promise<void>>(Promise.resolve());
  const deletedQueueOwnerKey = useRef<string | null>(null);
  const ownedQueueEntries = queueOwnerKey && entryOwnerKey === queueOwnerKey && loadedQueueOwnerKey === queueOwnerKey
    ? queueEntries
    : [];
  const queueOwnerReady = !!queueOwnerKey && entryOwnerKey === queueOwnerKey && loadedQueueOwnerKey === queueOwnerKey;
  useServerLibrary(queueOwnerKey, authLoaded && queueOwnerReady && (!isSignedIn || starterReady),
    `${tab}:${starterReady}`, translationGetToken, mergeServerLibrary);
  useEffect(() => { void flushAuthDiagnostics(); }, []);
  const stagedEntries = useMemo(() => ownedQueueEntries.filter((entry) => !entry.ready && !entry.jobId), [ownedQueueEntries]);
  const confirmFlow = useConfirmFlow(queueOwnerKey, queueOwnerReady);
  const languageAccess = useAfricanLanguages(userId, getToken);
  const { codes: recentLanguageCodes, error: recentLanguageError, remember: rememberLanguage } = useRecentLanguages(languageAccess.targets);
  useEffect(() => {
    if (!preferencesReady || !languageAccess.ready || !languageAccess.targets.length) return;
    const targetAllowed = languageAccess.targets.some(l => l.code === languageCode);
    const sourceAllowed = sourceLanguage === 'auto' || languageAccess.sources.some(l => l.code === sourceLanguage);
    if (!targetAllowed) setLanguageCode(DEFAULT_LANGUAGE);
    if (!sourceAllowed) setSourceLanguage('auto');
    if (!targetAllowed || !sourceAllowed) setQueueEntries(previous => previous.map(entry =>
      entry.ready || entry.jobId ? entry : { ...entry,
        languageCode: targetAllowed ? entry.languageCode : DEFAULT_LANGUAGE,
        sourceLanguage: sourceAllowed ? entry.sourceLanguage : 'auto' }));
  }, [languageAccess, languageCode, sourceLanguage, preferencesReady]);
  const confirmDetails = useConfirmDetails(stagedEntries, confirmFlow.visible, queueOwnerKey, authLoaded, translationGetToken, isSignedIn && userId ? userId : null);
  const prep = usePreparation(stagedEntries, queueOwnerKey, translationGetToken, tab === 'Translate' && infoPage === 'Home');
  const openTopUp = useCallback(() => {
    topUpReturn.current = true;
    if (!isSignedIn) topUpDraft.current = {entries: purchaseDrafts(stagedEntries), targetOwner: null};
    setTab('Credits');
  }, [isSignedIn, stagedEntries]);
  useEffect(() => {
    const draft = topUpDraft.current;
    if (!draft?.targetOwner || draft.targetOwner !== queueOwnerKey || !queueOwnerReady || !starterReady) return;
    topUpDraft.current = null;
    const entries = draft.entries.map(e => ({...e, id: ++nextQueueId.current}));
    if (entries.length) setQueueEntries(previous => [...previous.filter(e => e.ready || e.jobId), ...entries]);
  }, [queueOwnerKey, queueOwnerReady, starterReady]);
  useEffect(() => {
    if (!refreshPurchaseQuote || !queueOwnerReady || !stagedEntries.length || prep.checking || prep.requoting) return;
    setRefreshPurchaseQuote(false);
    void prep.check(); // refreshed balance/quote only; never submit a job
  }, [refreshPurchaseQuote, queueOwnerReady, stagedEntries, prep.checking, prep.requoting, prep.check]);
  const closeLanguageChooser = useCallback(() => {
    confirmFlow.closeLanguage(() => setLanguageChooserVisible(false));
    Keyboard.dismiss();
  }, [confirmFlow.closeLanguage]);
  const langFor = useCallback((code: string): Language =>
    languageAccess.targets.find((l) => l.code === code) ??
    languageAccess.sources.find((l) => l.code === code) ??
    languageAccess.sources.find((l) => l.code.split('-')[0] === code.split('-')[0]) ??
    languageFor(code), [languageAccess.sources, languageAccess.targets]);
  const selectedLanguage = langFor(languageCode);
  const voiceUnavailable = selectedLanguage.voiceAvailable === false;
  // Voice-less targets force subtitles only without overwriting the user's dub preference.
  const subtitlesOnly = voiceUnavailable || subtitlesOnlyChoice;
  const effectivePercent = subtitlesOnly ? 0 : originalAudioPercent;
  const effectiveAudio: AudioMode = subtitlesOnly ? 'overlay' : effectivePercent > 0 ? 'overlay' : 'mute';
  void audioMode;
  const effectiveSubs = subtitlesOnly ? true : addSubtitles;
  const navigateToPage = useCallback((page: InfoPage) => {
    if (page === 'Settings') {
      setPageHistory([]);
      setInfoPage('Home');
      setTab('Me');
      return;
    }
    if (page === infoPage) return;
    if (page === 'Account') setAccountSection(undefined);
    setPageHistory((previous) => [...previous, infoPage]);
    setInfoPage(page);
  }, [infoPage]);
  const navigateToAccount = useCallback((section: AccountSection) => {
    navigateToPage('Account');
    setAccountSection(section);
  }, [navigateToPage]);
  const goBack = useCallback(() => {
    setInfoPage(pageHistory.at(-1) ?? 'Home');
    setPageHistory((previous) => previous.slice(0, -1));
  }, [pageHistory]);
  const changeTab = useCallback((next: AppTab) => {
    setPageHistory([]);
    setInfoPage('Home');
    setTab(next);
  }, []);
  // Screen focus re-reads every balance display (reads only).
  useFocusEffect(useCallback(() => { notifyMinutesChanged(); }, []));
  // Tabs and information screens share this route, so route focus alone
  // does not fire when navigating between them.
  useEffect(() => { notifyMinutesChanged(); }, [tab, infoPage]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // Native Modals handle their own onRequestClose before this listener.
      const target = androidBackTarget({
        keyboardVisible: Keyboard.isVisible(), infoPage, tab,
      });
      if (target === 'keyboard') Keyboard.dismiss();
      else if (target === 'page') goBack();
      else if (target === 'home') changeTab('Translate');
      else return false;
      return true;
    });
    return () => subscription.remove();
  }, [infoPage, tab, goBack, changeTab]));
  const clearDeletedAccountState = useCallback(async () => {
    deletedQueueOwnerKey.current = userId ? `user:${userId}` : null;
    setQueueEntries([]);
    setEntryOwnerKey(queueOwnerKey);
    setLoadedQueueOwnerKey(queueOwnerKey);
    setFocusedQueueId(null);
    setPageHistory([]);
    setInfoPage('Home');
    setTab('Translate');
    try {
      await queueWrite.current.catch(() => {});
      if (userId) await AsyncStorage.removeItem(queueStorageKey(`user:${userId}`));
    } catch {
      setMessage('Your account was deleted, but local queued-file data could not be cleared. Remove this app’s local data from device Settings.');
    } finally {
      try {
        await signOut();
      } catch {
        setMessage('Your account was deleted. Sign out from this app to finish clearing the local session.');
      }
    }
  }, [queueOwnerKey, signOut, userId]);

  const enqueueMedia = useCallback((media: MediaFile, ownerKey: string) => {
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    const entry = { id: ++nextQueueId.current, media, languageCode, sourceLanguage, audioMode: effectiveAudio, addSubtitles: effectiveSubs, subtitlesOnly, originalAudioPercent: effectivePercent, subtitleStyle, ready: false };
    // One video at a time: a new pick replaces any staged (not yet started) file.
    setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey ? [...previous.filter((e) => e.ready || e.jobId), entry] : previous);
  }, [languageCode, sourceLanguage, effectiveAudio, effectiveSubs, subtitlesOnly, effectivePercent]);
  const startStagedFiles = useCallback(async () => {
    const ownerKey = queueOwnerKey;
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    if (!authLoaded) return;
    if (!isSignedIn) {
      try {
        await getGuestToken();
        if (activeQueueOwnerRef.current !== ownerKey) return;
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'The free trial could not be prepared.');
        return;
      }
    } else if (!starterReady && Platform.OS === 'android') {
      try {
        const deviceId = Application.getAndroidId();
        if (!deviceId) throw new Error('Could not verify this device for welcome minutes.');
        await transferGuestAccount(getToken);
        if (activeQueueOwnerRef.current !== ownerKey) return;
        setStarterReady(true);
        setMessage(null);
        notifyMinutesChanged();
      } catch (error) {
        if (activeQueueOwnerRef.current === ownerKey) {
          setMessage(error instanceof Error ? error.message : 'Welcome minutes could not be checked. Please try again.');
        }
        return;
      }
    }
    if (activeQueueOwnerRef.current !== ownerKey) return;
    const first = ownedQueueEntries.find((entry) => !entry.ready && !entry.jobId);
    if (!first) return;
    // Translation only starts from a server-prepared file with an exact server quote.
    if (!prep.allPrepared) { setMessage('Check language and cost first.'); return; }
    const verified = await prep.verify();
    if (activeQueueOwnerRef.current !== ownerKey) return;
    if (!verified) return;
    if (!stagedEntries.every(entry => quoteReady(verified.prepared[entry.id]?.quote, entry.languageCode, entry.sourceLanguage ?? 'auto'))) return;
    const handoff = new Map(stagedEntries.map((entry) => [entry.id, verified.prepared[entry.id]] as const));
    setFocusedQueueId((current) => activeQueueOwnerRef.current === ownerKey ? first.id : current);
    setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey
      ? previous.map((entry) => !entry.ready && !entry.jobId ? { ...entry, ready: true, previewId: handoff.get(entry.id)?.previewId, confirmedMinutes: handoff.get(entry.id)?.quote.minutes, confirmedMultiplier: handoff.get(entry.id)?.quote.multiplier } : entry)
      : previous);
    stagedEntries.forEach((entry) => prep.consume(entry.id));
  }, [ownedQueueEntries, queueOwnerKey, stagedEntries, prep, authLoaded, isSignedIn, userId, starterReady, getToken, confirmFlow]);
  const removeQueueEntry = useCallback((id: number, ownerKey: string) => {
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    setFocusedQueueId((current) => activeQueueOwnerRef.current === ownerKey && current === id ? null : current);
    setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey
      ? previous.filter((entry) => entry.id !== id)
      : previous);
  }, []);
  const acceptQueueEntry = useCallback((id: number, jobId: string, ownerKey: string) => {
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey
      ? previous.map((entry) => entry.id === id && entry.jobId !== jobId ? { ...entry, jobId } : entry)
      : previous);
  }, []);

  useEffect(() => {
    let active = true;
    void AsyncStorage.removeItem(LEGACY_QUEUE_STORAGE_KEY).catch(() => {
      if (active) setMessage('An older shared queue could not be cleared from this device.');
    });
    AsyncStorage.multiGet([LANGUAGE_STORAGE_KEY])
      .then((entries) => {
        if (!active) return;
        const saved = Object.fromEntries(entries);
        // The live catalog's canonical codes can differ from the bundled
        // fallback list (for example ta versus ta-IN). Check syntax here;
        // validate access only after a non-empty live catalog has loaded.
        if (/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(saved[LANGUAGE_STORAGE_KEY] ?? '')) {
          setLanguageCode(saved[LANGUAGE_STORAGE_KEY]!);
        }
      })
      .catch(() => {
        if (active) setMessage('Your saved settings could not be loaded. Default language and audio settings are selected for this session.');
      })
      .finally(() => {
        if (active) setPreferencesReady(true);
      });
    return () => {
      active = false;
    };
  }, [setMessage]);

  useEffect(() => {
    let active = true;
    if (pendingPurchase.current && topUpDraft.current) return;
    setAudioMode(DEFAULT_AUDIO_MODE);
    if (!queueOwnerKey) return;
    AsyncStorage.getItem(`${AUDIO_MODE_STORAGE_KEY}.${queueOwnerKey}`).then((v) => {
      if (active && (v === 'mute' || v === 'overlay')) setAudioMode(v);
    }).catch(() => {});
    return () => { active = false; };
  }, [queueOwnerKey]);

  useEffect(() => {
    const ownerKey = queueOwnerKey;
    const generation = ++queueLoadGeneration.current;
    setQueueEntries([]);
    setEntryOwnerKey(null);
    setLoadedQueueOwnerKey(null);
    setFocusedQueueId(null);
    setPendingShares([]);
    setIsPicking(false);
    setLanguageChooserVisible(false);
    setMessage(null);
    if (!ownerKey) return;

    let active = true;
    const storageRead = AsyncStorage.getItem(queueStorageKey(ownerKey));
    void storageRead.then((raw) => {
      if (!active || activeQueueOwnerRef.current !== ownerKey || queueLoadGeneration.current !== generation) return;
      let restored: QueueEntry[] = [];
      if (raw && deletedQueueOwnerKey.current !== ownerKey) {
        try {
          restored = parseSavedQueue(raw);
        } catch {
          setMessage('Your saved queue could not be read. Previously submitted files may need to be selected again.');
        }
      }
      nextQueueId.current = Math.max(nextQueueId.current, ...restored.map((entry) => entry.id));
      setQueueEntries(() => activeQueueOwnerRef.current === ownerKey && queueLoadGeneration.current === generation ? restored : []);
      setEntryOwnerKey((current) => activeQueueOwnerRef.current === ownerKey && queueLoadGeneration.current === generation ? ownerKey : current);
      setLoadedQueueOwnerKey((current) => activeQueueOwnerRef.current === ownerKey && queueLoadGeneration.current === generation ? ownerKey : current);
    }).catch(() => {
      if (!active || activeQueueOwnerRef.current !== ownerKey || queueLoadGeneration.current !== generation) return;
      setMessage('Your saved queue could not be loaded. Previously submitted files may need to be selected again.');
      setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey && queueLoadGeneration.current === generation ? [] : previous);
      setEntryOwnerKey((current) => activeQueueOwnerRef.current === ownerKey && queueLoadGeneration.current === generation ? ownerKey : current);
      setLoadedQueueOwnerKey((current) => activeQueueOwnerRef.current === ownerKey && queueLoadGeneration.current === generation ? ownerKey : current);
    });
    return () => {
      active = false;
    };
  }, [queueOwnerKey]);

  useEffect(() => {
    const ownerKey = queueOwnerKey;
    if (!preferencesReady || !ownerKey || loadedQueueOwnerKey !== ownerKey || entryOwnerKey !== ownerKey) return;
    if (deletedQueueOwnerKey.current === ownerKey) {
      queueWrite.current = queueWrite.current.catch(() => {}).then(() =>
        AsyncStorage.removeItem(queueStorageKey(ownerKey))
      ).catch(() => {
        setMessage('Your account was deleted, but local queued-file data could not be cleared. Remove this app’s local data from device Settings.');
      });
      return;
    }
    // Only accepted server jobs can be resumed; an interrupted local upload
    // cannot be replayed safely after its source URI or browser Blob is gone.
    const accepted = queueEntries.filter((entry) => entry.jobId).map((entry) => ({
      id: entry.id, jobId: entry.jobId, languageCode: entry.languageCode,
      audioMode: entry.audioMode, addSubtitles: entry.addSubtitles === true,
      sourceLanguage: entry.sourceLanguage, subtitlesOnly: entry.subtitlesOnly === true,
      originalAudioPercent: entry.originalAudioPercent ?? 0,
      media: { uri: '', name: entry.media.name, mimeType: entry.media.mimeType, sizeBytes: entry.media.sizeBytes },
    }));
    queueWrite.current = queueWrite.current.catch(() => {}).then(() =>
      AsyncStorage.setItem(queueStorageKey(ownerKey), JSON.stringify(accepted))
    ).catch(() => {
      setMessage('Could not save your active queue. Keep the app open until your files finish.');
    });
  }, [queueEntries, preferencesReady, queueOwnerKey, loadedQueueOwnerKey, entryOwnerKey]);

  // Manual source choice: updates unstarted entries so preparation requotes. Never starts a job.
  const applySource = (code: string) => {
    setSourceLanguage(code);
    setQueueEntries(previous => previous.map(entry => !entry.ready && !entry.jobId
      ? { ...entry, sourceLanguage: code } : entry));
  };
  const applySourceRef = useRef(applySource);
  applySourceRef.current = applySource;
  const chooseLanguage = useCallback((language: Language) => {
    const ownerKey = queueOwnerKey;
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    if (choosingSource) {
      applySourceRef.current(language.code);
      closeLanguageChooser();
      setLanguageSearch('');
      setChoosingSource(false);
      return;
    }
    setLanguageCode(language.code);
    rememberLanguage(language.code);
    setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey
      ? previous.map((entry) => !entry.ready && !entry.jobId ? (() => { const so = !entry.audioOnly && (language.voiceAvailable === false || subtitlesOnlyChoice); return { ...entry, languageCode: language.code, subtitlesOnly: so, originalAudioPercent: so ? 0 : originalAudioPercent, audioMode: (so || originalAudioPercent > 0 ? 'overlay' : 'mute') as AudioMode, addSubtitles: entry.audioOnly ? false : so ? true : addSubtitles }; })() : entry)
      : previous);
    closeLanguageChooser();
    setLanguageSearch('');
    setMessage(null);
    void AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, language.code).catch(() => {
      setMessage('Could not save this language. It will be selected for this session only.');
    });
  }, [queueOwnerKey, choosingSource, setMessage, rememberLanguage, closeLanguageChooser, addSubtitles, subtitlesOnlyChoice, originalAudioPercent]);

  const chooseAudioMode = useCallback((mode: AudioMode) => {
    const ownerKey = queueOwnerKey;
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    setAudioMode(mode);
    setQueueEntries((previous) => activeQueueOwnerRef.current === ownerKey
      ? previous.map((entry) => !entry.ready && !entry.jobId ? { ...entry, audioMode: langFor(entry.languageCode).voiceAvailable === false ? 'overlay' : mode } : entry)
      : previous);
    setMessage(null);
    void AsyncStorage.setItem(`${AUDIO_MODE_STORAGE_KEY}.${ownerKey}`, mode).catch(() => {
      setMessage('Could not save your audio setting. It will apply to this session only.');
    });
  }, [queueOwnerKey, setMessage, langFor]);

  const chooseSubtitles = useCallback((on: boolean) => {
    setAddSubtitles(on);
    setQueueEntries((previous) => previous.map((entry) => !entry.ready && !entry.jobId && langFor(entry.languageCode).voiceAvailable !== false ? { ...entry, addSubtitles: on } : entry));
  }, [langFor]);

  const applyOptions = useCallback((so: boolean, pct: number, subs: boolean) => {
    setQueueEntries((previous) => previous.map((entry) => {
      if (entry.ready || entry.jobId) return entry;
      const forced = langFor(entry.languageCode).voiceAvailable === false;
      const eso = !entry.audioOnly && (forced || so); const ep = eso ? 0 : pct;
      return { ...entry, subtitlesOnly: eso, originalAudioPercent: ep, audioMode: eso || ep > 0 ? 'overlay' : 'mute', addSubtitles: entry.audioOnly ? false : eso ? true : subs };
    }));
  }, [langFor]);
  const chooseSubtitlesOnly = useCallback((on: boolean) => { setSubtitlesOnlyChoice(on); applyOptions(on, originalAudioPercent, addSubtitles); }, [applyOptions, originalAudioPercent, addSubtitles]);
  const chooseOriginalPercent = useCallback((n: number) => { setOriginalAudioPercent(n); applyOptions(subtitlesOnlyChoice, n, addSubtitles); }, [applyOptions, subtitlesOnlyChoice, addSubtitles]);
  const chooseAlsoSubtitles = useCallback((on: boolean) => { setAddSubtitles(on); applyOptions(subtitlesOnlyChoice, originalAudioPercent, on); }, [applyOptions, subtitlesOnlyChoice, originalAudioPercent]);

  const pickMedia = useCallback(async () => {
    const ownerKey = queueOwnerKey;
    if (!ownerKey || !queueOwnerReady || activeQueueOwnerRef.current !== ownerKey) return;
    setMessage(null);
    setIsPicking(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['audio/*', 'video/*'],
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      if (activeQueueOwnerRef.current !== ownerKey) return;
      let firstError: string | null = null;
      const multi = intakeFirst(result.assets);
      for (const asset of multi.items) {
        const name = asset.name || 'selected-media';
        const mimeType = asset.mimeType ?? '';
        if (!mediaTypeFrom(mimeType, name)) {
          firstError ??= `${name} was not queued. Choose an audio or video file.`;
          continue;
        }
        if ((asset.size ?? 0) > MAX_FILE_BYTES) {
          firstError ??= `${name} is ${Math.ceil((asset.size ?? 0) / (1024 * 1024))} MB. Choose a file under ${MAX_FILE_MB} MB.`;
          continue;
        }
        enqueueMedia({
          uri: asset.uri,
          name,
          mimeType: mimeType || (mediaTypeFrom('', name) === 'audio' ? 'audio/*' : 'video/*'),
          sizeBytes: asset.size ?? 0,
          webFile: Platform.OS === 'web' ? asset.file : undefined,
        }, ownerKey);
      }
      if (firstError) setMessage(firstError);
      else if (multi.notice) setMessage(multi.notice);
    } catch (error) {
      if (activeQueueOwnerRef.current === ownerKey) {
        setMessage(error instanceof Error ? error.message : "Couldn't open your files. Check the app's permissions in Settings.");
      }
    } finally {
      if (activeQueueOwnerRef.current === ownerKey) setIsPicking(false);
    }
  }, [enqueueMedia, queueOwnerKey, queueOwnerReady]);

  const onIncomingShare = useCallback((share: { uri: string; mimeType: string; name: string }) => {
    if (Platform.OS === 'android' && !authLoaded) {
      if (!mediaTypeFrom(share.mimeType, share.name)) {
        setMessage('Unsupported share. Send one audio or video file to Any Video Translate.');
        return;
      }
      setSignInShare(previous => previous ?? share);
      onboarding.finish();
      return;
    }
    if (Platform.OS === 'android' && !isSignedIn) {
      onboarding.finish();
      setInfoPage('Home');
      setTab('Translate');
      void prepareGuestEntry().then(({ gift }) => {
        if (activeQueueOwnerRef.current === 'guest') setGiftVisible(gift);
      }).catch(() => setMessage('We couldn’t check your minutes. Your shared file is safe. Try again.'));
    }
    const ownerKey = queueOwnerKey;
    if (!ownerKey || activeQueueOwnerRef.current !== ownerKey) return;
    if (!preferencesReady || !queueOwnerReady) {
      setMessage('A shared file is ready. Loading your saved language before you translate.');
      setPendingShares((previous) => [...previous, { ...share, ownerKey }]);
      return;
    }
    if (!mediaTypeFrom(share.mimeType, share.name)) {
      setMessage('Unsupported share. Send one audio or video file to Any Video Translate.');
      return;
    }
    setMessage('File ready. Choose a target language, then tap Check cost.');
    enqueueMedia({ ...share, sizeBytes: 0 }, ownerKey);
  }, [enqueueMedia, preferencesReady, queueOwnerKey, queueOwnerReady, authLoaded, isSignedIn, onboarding.finish]);

  useEffect(() => {
    if (!authLoaded) return;
    if (isSignedIn && (Platform.OS === 'android' || pendingPurchase.current)) {
      if (pendingPurchase.current && topUpDraft.current && userId)
        topUpDraft.current.targetOwner = `user:${userId}`;
      setAuthVisible(false);
      setWelcomeBackVisible(false);
      setGiftVisible(false);
      setPageHistory([]);
      setInfoPage('Home');
      setTab(pendingPurchase.current ? 'Credits' : 'Translate');
      pendingPurchase.current = false;
    }
  }, [authLoaded, isSignedIn, userId, signInShare]);
  useEffect(() => {
    if (!signInShare || !authLoaded || !queueOwnerReady || !preferencesReady) return;
    const share = signInShare;
    setSignInShare(null);
    onIncomingShare(share);
  }, [signInShare, authLoaded, isSignedIn, queueOwnerReady, preferencesReady, onIncomingShare]);

  const [pendingShares, setPendingShares] = useState<{ uri: string; mimeType: string; name: string; ownerKey: string }[]>([]);
  useEffect(() => {
    if (preferencesReady && queueOwnerReady && pendingShares.length) {
      const multi = intakeFirst(pendingShares.filter((share) => share.ownerKey === queueOwnerKey));
      setPendingShares((previous) => previous.filter((share) => share.ownerKey !== queueOwnerKey));
      multi.items.forEach(({ ownerKey: _ownerKey, ...share }) => onIncomingShare(share));
      if (multi.notice) setMessage(multi.notice);
    }
  }, [onIncomingShare, pendingShares, preferencesReady, queueOwnerKey, queueOwnerReady]);

  const hasStaged = stagedEntries.length > 0;
  const homeQuote = stagedEntries.map((e) => prep.prepared[e.id]?.quote).find(Boolean) ?? null;
  // Content probe per staged entry (by tracks, not extension). Server flags on the prepared quote win.
  const [localTracks, setLocalTracks] = useState<Record<number, Tracks | null>>({});
  const stagedIds = stagedEntries.map((e) => e.id).join(',');
  // Each probe lives until it resolves; results for entries no longer staged are simply dropped.
  const probing = useRef(new Set<number>());
  const liveIds = useRef(new Set<number>());
  useEffect(() => {
    const live = new Set(stagedEntries.map((e) => e.id)); liveIds.current = live;
    setLocalTracks((m) => { const keys = Object.keys(m).map(Number).filter((id) => !live.has(id)); if (!keys.length) return m; const n = { ...m }; keys.forEach((id) => delete n[id]); return n; });
    for (const e of stagedEntries) {
      if (probing.current.has(e.id) || e.id in localTracks) continue;
      probing.current.add(e.id);
      void probeMediaFile(e.media).catch(() => null).then((t) => {
        probing.current.delete(e.id);
        if (liveIds.current.has(e.id)) setLocalTracks((m) => ({ ...m, [e.id]: t }));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagedIds]);
  const tracksFor = (id: number) => mergeTracks(localTracks[id] ?? null, prep.prepared[id]?.quote ?? null);
  const firstStaged = stagedEntries[0];
  const homeTracks = firstStaged ? tracksFor(firstStaged.id) : null;
  const audioOnly = !!homeTracks && !homeTracks.hasVideo && homeTracks.hasAudio;
  const noSpeech = !!homeTracks && !homeTracks.hasAudio;
  const audioKey = stagedEntries.map((e) => { const t = tracksFor(e.id); return `${e.id}:${!!t && !t.hasVideo && t.hasAudio}`; }).join(',');
  useEffect(() => {
    // Audio content: force dub and strip subtitle flags. Other files keep the user's choices.
    const flags = Object.fromEntries(audioKey.split(',').filter(Boolean).map((p) => { const [id, a] = p.split(':'); return [Number(id), a === 'true']; }));
    setQueueEntries((prev) => {
      let changed = false;
      const next = prev.map((e) => {
        if (e.ready || e.jobId || !(e.id in flags)) return e;
        const a = flags[e.id];
        if (!a) {
          if (!e.audioOnly) return e;
          changed = true;
          const so = langFor(e.languageCode).voiceAvailable === false || subtitlesOnlyChoice; const ep = so ? 0 : originalAudioPercent;
          return { ...e, audioOnly: false, subtitlesOnly: so, addSubtitles: so ? true : addSubtitles, originalAudioPercent: ep, audioMode: (so || ep > 0 ? 'overlay' : 'mute') as AudioMode };
        }
        const ep = e.originalAudioPercent ?? 0;
        if (e.audioOnly && !e.subtitlesOnly && !e.addSubtitles) return e;
        changed = true;
        return { ...e, audioOnly: true, subtitlesOnly: false, addSubtitles: false, audioMode: (ep > 0 ? 'overlay' : 'mute') as AudioMode };
      });
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioKey, queueEntries]);
  // Instant local price from on-device metadata (duration only; no audio is sampled on the device).
  const [localDur, setLocalDur] = useState<Record<number, number | null>>({});
  const durReading = useRef(new Set<number>());
  useEffect(() => {
    const controller = new AbortController();
    for (const e of stagedEntries) {
      if (durReading.current.has(e.id) || e.id in localDur) continue;
      durReading.current.add(e.id);
      void readMediaMetadata(e.media, controller.signal).then((d) => d.durationSeconds).catch(() => null).then((d) => {
        durReading.current.delete(e.id);
        setLocalDur((m) => ({ ...m, [e.id]: typeof d === 'number' && d > 0 ? d : null }));
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stagedIds]);
  const homePrice = (() => {
    const dur = typeof homeQuote?.duration_sec === 'number' ? homeQuote.duration_sec : firstStaged ? localDur[firstStaged.id] ?? null : null;
    if (dur === null) return null;
    const detected = homeQuote && homeQuote.requires_source_confirmation !== true ? homeQuote.detected_language ?? '' : '';
    const srcBase = (sourceLanguage === 'auto' ? detected : sourceLanguage).split('-')[0];
    const catalogBase = selectedLanguage.voiceProvider === 'spitch' ? 4 : AFRICAN_SOURCE.has(srcBase) ? 2 : 1;
    const qBase = homeQuote && !homeQuote.subtitles_only && homeQuote.multiplier > 0 && homeQuote.target_lang === languageCode && (sourceLanguage === "auto" || homeQuote.source_lang === sourceLanguage) ? homeQuote.multiplier : null;
    const base = qBase ?? catalogBase;
    const rateFor = (b: number) => audioOnly ? b : subtitlesOnly ? 0.5 : b + (effectiveSubs ? 0.25 : 0);
    const local = localMinutes(dur, rateFor(base));
    const exact = !!homeQuote && !prep.requoting && !prep.checking && prep.allPrepared;
    const cost = exact ? homeQuote!.minutes : local;
    const fmt = (n: number) => `${Math.floor(n / 60)}:${String(Math.round(n) % 60).padStart(2, '0')}`;
    const have = homeQuote?.unlimited ? 'unlimited minutes' : typeof homeQuote?.available === 'number' ? fmt(homeQuote.available) : '…';
    const notes: string[] = [];
    if ((audioOnly || !subtitlesOnly) && base !== 1) notes.push(`${selectedLanguage.name} voice uses ${base}× minutes`);
    if (audioOnly) { /* dub only */ }
    else if (subtitlesOnly) notes.push('Subtitles only use half the time');
    else if (effectiveSubs) notes.push(`Includes ${selectedLanguage.name} subtitles (+¼)`);
    const missingMinutesLabel = homeQuote ? formatMinuteShortfall(cost, homeQuote.available) : null;
    return { line: `This video costs ${fmt(cost)} · You have ${have}`, notes, missingMinutesLabel };
  })();
  const needsSource = stagedEntries.some((entry) => needsSourceChoice(prep.prepared[entry.id]?.quote, sourceLanguage));
  const costReady = prep.allPrepared && !prep.requoting && !prep.checking &&
    stagedEntries.every((entry) => quoteReady(prep.prepared[entry.id]?.quote, languageCode, sourceLanguage));
  const needsTopUp = prep.allPrepared && !prep.checking && !prep.requoting && !prep.error &&
    stagedEntries.some(entry => {const q = prep.prepared[entry.id]?.quote; return q && !needsSourceChoice(q, sourceLanguage) && !q.unlimited && !q.can_translate;});
  // Back to step 1: removing staged entries lets usePreparation delete their prepared previews.
  const resetStaged = () => {
    if (!queueOwnerKey) return;
    prep.cancelCheck();
    stagedEntries.forEach((entry) => removeQueueEntry(entry.id, queueOwnerKey));
    setMessage(null);
  };
  const onHome = tab === 'Translate' || tab === 'Library';
  const showPanel = tab === 'Credits' || (tab === 'Me' && infoPage !== 'Home');
  const panelPage = (tab === 'Credits' ? 'Credits' : infoPage) as Exclude<InfoPage, 'Home'>;
  const panelBack = tab === 'Credits' ? () => changeTab('Translate') : goBack;
  const topPad = Math.max(insets.top, 10);
  const visibleLibraryCount = ownedQueueEntries.filter((entry) => matchesLibraryFilter(
    libraryFilter,
    (libraryStatuses.ownerKey === queueOwnerKey ? libraryStatuses.entries[entry.id] : undefined)
      ?? (entry.ready || entry.jobId ? 'in-progress' : 'other'),
  )).length;

  return (
    <View testID="app-safe-area" style={[styles.screen, { paddingTop: topPad }]}>
      <StatusBar barStyle="dark-content" backgroundColor={appColors.light.background} />
      <NetworkNotice />
      {Platform.OS === 'android' && authLoaded && isSignedIn && !starterReady && (
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 10, backgroundColor: C.paper }}>
          <Text accessibilityRole="alert" style={{ fontFamily: F.regular, color: C.ink }}>
            {transferBusy ? 'Checking your guest minutes and videos…' : message ?? 'Your guest transfer needs to be retried. Your guest funds and files are retained.'}
          </Text>
          {!transferBusy && <Pressable accessibilityRole="button" testID="retry-guest-transfer"
            onPress={() => setTransferRetry(value => value + 1)} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ fontFamily: F.bold, color: C.deepViolet }}>Retry guest transfer</Text>
          </Pressable>}
        </View>
      )}
      {tab === 'Translate' ? (
        <TranslateHomeHeader
          onOpenCredits={() => changeTab('Credits')}
          onOpenAccount={() => changeTab('Me')}
          onSignIn={showAuth}
          creditsRefreshKey={`${queueOwnerKey}:${tab}:${ownedQueueEntries.filter(e => e.jobId).length}:${ownedQueueEntries.filter(e => e.ready).length}`}
        />
      ) : (
        <AppTopBar
          topPad={0}
          onOpenMinutes={() => changeTab('Credits')}
          onOpenAccount={() => changeTab('Me')}
          onSignIn={showAuth}
          accountActive={tab === 'Me'}
          refreshKey={`${queueOwnerKey}:${tab}:${ownedQueueEntries.filter((e) => e.jobId).length}:${ownedQueueEntries.filter((e) => e.ready).length}`}
        />
      )}
      <View style={{ flex: 1, paddingTop: 0, display: onHome ? 'flex' : showPanel || tab === 'Me' ? 'flex' : 'none' }}>
        {showPanel && (
          panelPage === 'Account' && isSignedIn ? (
            <AccountPanel
              section={accountSection}
              onBack={goBack}
              onSignOut={doSignOut}
              onDeleted={clearDeletedAccountState}
            />
          ) : (
            <InfoPanel
              page={panelPage}
              onBack={panelBack}
              audioMode={audioMode}
              onAudioModeChange={chooseAudioMode}
              accountEmail={isSignedIn && user?.id === userId ? accountEmail : null}
              onSignIn={panelPage === 'Credits' && !isSignedIn ? buyAsGuest : showAuth}
              onPurchased={() => {
                if (!topUpReturn.current) return;
                topUpReturn.current = false;
                setRefreshPurchaseQuote(true);
                changeTab('Translate');
              }}
              onSignOut={doSignOut}
            />
          )
        )}
        {tab === 'Me' && !showPanel && (
          <MePanel
            accountEmail={isSignedIn && user?.id === userId ? accountEmail : null}
            displayName={isSignedIn && user?.id === userId ? user.fullName ?? undefined : undefined}
            signedIn={!!isSignedIn}
            passwordEnabled={isSignedIn && user?.id === userId ? user.passwordEnabled : undefined}
            onAccountAction={navigateToAccount}
            version={Constants.expoConfig?.version}
            onSignIn={showAuth}
            onSignOut={doSignOut}
            onNavigate={navigateToPage}
          />
        )}
        <ScrollView style={{ flex: 1, display: onHome ? 'flex' : 'none' }} contentContainerStyle={{ flexGrow: 1, alignItems: 'center', paddingBottom: 24 }} alwaysBounceVertical={false}>
          <View style={{ width: '100%', maxWidth: 520, flexGrow: 1 }}>
            <View style={{ display: tab === 'Translate' ? 'flex' : 'none', flexGrow: 1 }}>
              <SubtitleStyleSheet visible={styleSheetOpen} initial={subtitleStyle} getToken={translationGetToken} languageCode={languageCode}
                frameUrl={(() => { const entry = stagedEntries[0]; const pid = entry ? prep.prepared[entry.id]?.previewId : null; return pid ? `${apiBase()}/previews/${encodeURIComponent(pid)}/frame` : null; })()}
                onCancel={() => setStyleSheetOpen(false)}
                onApply={(st) => {
                  setStyleSheetOpen(false); setSubtitleStyle(st);
                  if (queueOwnerKey) void saveSubtitleStyle(queueOwnerKey, st);
                  setQueueEntries((prev) => prev.map((e) => !e.jobId ? { ...e, subtitleStyle: st } : e));
                }} />
              <TranslateHome
                language={selectedLanguage}
                onPickLanguage={() => { setChoosingSource(false); setLanguageChooserVisible(true); }}
                onPickMedia={pickMedia}
                picking={isPicking}
                pickDisabled={isPicking || !preferencesReady || !queueOwnerReady}
                hasStaged={hasStaged}
                costReady={costReady}
                needsTopUp={needsTopUp}
                missingMinutesLabel={homePrice?.missingMinutesLabel}
                onTopUp={openTopUp}
                onChangeSelection={resetStaged}
                audioOnly={audioOnly}
                noSpeech={noSpeech}
                options={{ subtitlesOnly: audioOnly ? false : subtitlesOnly, addSubtitles: audioOnly ? false : effectiveSubs, originalAudioPercent: audioOnly ? originalAudioPercent : effectivePercent, voiceAvailable: !voiceUnavailable,
                  onSubtitlesOnly: chooseSubtitlesOnly, onAddSubtitles: chooseAlsoSubtitles, onOriginalAudioPercent: chooseOriginalPercent,
                  subtitleStyleText: subtitleStyleLabel(subtitleStyle), onOpenSubtitleStyle: () => setStyleSheetOpen(true) }}
                priceLine={homePrice?.line ?? null}
                detectedName={(() => { const d = homeQuote?.detected_language; return d ? sourceLanguageName(d, languageAccess.sources) : null; })()}
                priceNotes={homePrice?.notes}
                preparing={prep.checking || prep.requoting}
                progressText={progressLabel(prep.progress) ?? (prep.requoting ? 'Checking language…' : null)}
                needsSource={needsSource && !prep.checking && !prep.requoting}
                sourceChoices={needsSource ? topSourceCandidates(stagedEntries.map((e) => prep.prepared[e.id]?.quote.source_candidates).find((c) => Array.isArray(c) && c.length), languageAccess.sources.map((l) => l.code)).map((code) => ({ code, label: sourceLanguageName(code, languageAccess.sources) })) : []}
                onChooseSource={(code) => applySourceRef.current(code)}
                sourceLabel={sourceLanguage === 'auto' ? (() => { const d = homeQuote?.detected_language; return d ? `${sourceLanguageName(d, languageAccess.sources)} (detected)` : 'Detect automatically'; })() : sourceLanguageName(sourceLanguage, languageAccess.sources)}
                onPickSource={() => { setChoosingSource(true); setLanguageChooserVisible(true); }}
                prepError={prep.error ?? (prep.stopped ? 'Stopped. Nothing was charged.' : null)}
                onChooseAgain={() => { resetStaged(); void pickMedia(); }}
                stagedEntries={stagedEntries}
                onRemoveStaged={(id) => {
                  if (queueOwnerKey) removeQueueEntry(id, queueOwnerKey);
                }}
                onStart={() => {
                  // Cost already shown: Translate starts directly through the existing prepared-quote guard.
                  if (costReady) { return startStagedFiles(); }
                  if (!prep.checking && !prep.requoting) { if (prep.error) prep.retry(); void prep.check(); }
                }}
                onOpenCredits={() => changeTab('Credits')}
                onOpenAccount={() => changeTab('Me')}
                onSignIn={showAuth}
                creditsRefreshKey={`${queueOwnerKey}:${tab}:${ownedQueueEntries.filter((e) => e.jobId).length}`}
              />
              {message && <View style={{ paddingHorizontal: 20 }}><StatusLine error>{message}</StatusLine></View>}
              {!preferencesReady && <ActivityIndicator color={appColors.light.foreground} style={styles.loading} />}
            </View>
            {tab === 'Library' && (
              <LibraryHeader filter={libraryFilter} onFilterChange={setLibraryFilter} showListTitle={visibleLibraryCount > 0} />
            )}
            {/* Hide queue presentation outside Library, but keep each job controller mounted once. */}
            <View style={{ paddingHorizontal: tab === 'Library' ? 16 : 0, paddingTop: tab === 'Library' ? 14 : 0 }} testID="translation-queue">
              {ownedQueueEntries.map((entry) => (
                <TranslationQueueItem
                  key={entry.id}
                  entry={entry}
                  ownerKey={queueOwnerKey!}
                  onOpenCredits={() => changeTab('Credits')}
                  libraryFilter={libraryFilter}
                  showInLibrary={tab === 'Library'}
                  onLibraryStatus={reportLibraryStatus}
                  onRemove={(id) => removeQueueEntry(id, queueOwnerKey!)}
                  onAccepted={(id, jobId) => {
                    const entry = ownedQueueEntries.find(e => e.id === id);
                    if (entry && !entry.jobId) {
                      setLanguageCode(entry.languageCode);
                      rememberLanguage(entry.languageCode);
                      void AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, entry.languageCode).catch(() => {
                        setMessage('Could not remember this language on your device.');
                      });
                    }
                    acceptQueueEntry(id, jobId, queueOwnerKey!);
                  }}
                  onReprepare={(id,p)=>{
                    if(activeQueueOwnerRef.current!==queueOwnerKey)return;
                    prep.restore(id,p);
                    setQueueEntries(previous=>previous.map(e=>e.id===id?{...e,ready:false,previewId:undefined}:e));
                    setTab('Translate');
                  }}
                  focused={focusedQueueId === entry.id}
                  onFocus={() => {
                    if (queueOwnerKey && activeQueueOwnerRef.current === queueOwnerKey) {
                      setFocusedQueueId((current) => activeQueueOwnerRef.current === queueOwnerKey ? entry.id : current);
                    }
                  }}
                  onBack={() => {
                    if (queueOwnerKey && activeQueueOwnerRef.current === queueOwnerKey) {
                      setFocusedQueueId((current) => activeQueueOwnerRef.current === queueOwnerKey ? null : current);
                    }
                  }}
                  onTranslateAnother={() => {
                    if (queueOwnerKey && activeQueueOwnerRef.current === queueOwnerKey) {
                      setFocusedQueueId(null);
                      changeTab('Translate');
                    }
                  }}
                />
              ))}
              {tab === 'Library' && visibleLibraryCount === 0 && (
                <LibraryEmptyState hasFiles={ownedQueueEntries.length > 0} filter={libraryFilter} onTranslate={() => changeTab('Translate')} onShowAll={() => setLibraryFilter('all')} />
              )}
            </View>
          </View>
        </ScrollView>
      </View>
      <AppTabBar active={tab} onChange={changeTab} />
      <AndroidOnboarding
        visible={onboarding.visible && shareIntakeReady && !authVisible && !welcomeBackVisible}
        onViewed={onboarding.onViewed}
        onStart={() => { void startGuest(); }}
        starting={guestStarting}
        error={guestStartError ?? (onboarding.error ? 'We couldn’t save your preferences. Please try again.' : null)}
      />
      <WelcomeBackSheet visible={welcomeBackVisible && !isSignedIn}
        onContinueGuest={() => {
          if (guestStarting) return;
          setGuestStarting(true); setGuestRemainingSeconds(null);
          void getCredits(() => getGuestToken()).then(balance => {
            if (!balance.financialReady || balance.unlimited) throw new Error('Guest balance unavailable.');
            setGuestRemainingSeconds(balance.available);
            setWelcomeBackVisible(false); setGiftVisible(false); setNoMinutesVisible(true);
          }).catch(() => {
            setWelcomeBackVisible(false); setInfoPage('Home'); setTab('Translate');
            setMessage('We couldn’t check your free minutes. Please try again.');
          })
            .finally(() => setGuestStarting(false));
        }}
        onEmail={() => { setWelcomeBackVisible(false); showAuth(); }}
        onSignedIn={() => { setWelcomeBackVisible(false); setGiftVisible(false); }} />
      <NoMinutesPopup visible={noMinutesVisible && !isSignedIn}
        remainingSeconds={guestRemainingSeconds}
        onSignIn={() => { setNoMinutesVisible(false); setWelcomeBackVisible(false); setGiftVisible(false); showAuth(); }}
        onClose={() => {
          setNoMinutesVisible(false); setAuthVisible(false); setGiftVisible(false);
          setInfoPage('Home'); setTab('Translate'); notifyMinutesChanged();
        }} />
      <GuestGiftPopup visible={giftVisible && !isSignedIn}
        onClose={() => setGiftVisible(false)}
        onSignIn={() => { setGiftVisible(false); showAuth(); }} />
      <AuthDialog visible={authVisible && (Platform.OS !== 'android' || (authLoaded && !isSignedIn))}
        initialMode={authMode}
        onClose={() => setAuthVisible(false)} />
      <ConfirmSheet
        visible={confirmFlow.visible && queueOwnerReady && hasStaged}
        entries={stagedEntries}
        details={confirmDetails.details}
        metadataLoading={confirmDetails.metadataLoading}
        language={selectedLanguage}
        sourceCode={sourceLanguage}
        sourceLanguage={sourceLanguage === 'auto' ? 'Detect automatically' : langFor(sourceLanguage).name}
        prepared={stagedEntries.map((entry) => prep.prepared[entry.id])}
        checking={prep.checking}
        pendingPreparations={prep.pending}
        onCancelPending={() => {void prep.cancelPending();}}
        requoting={prep.requoting}
        prepError={prep.error}
        allPrepared={prep.allPrepared}
        onCheck={() => { void prep.check(); }}
        onCancelCheck={prep.cancelCheck}
        onRetryQuote={prep.retry}
        audioMode={audioMode}
        onAudioModeChange={chooseAudioMode}
        subtitlesOnly={subtitlesOnly}
        hideOptions
        addSubtitles={effectiveSubs}
        onAddSubtitlesChange={chooseSubtitles}
        detectedLanguageName={(() => { const d = stagedEntries.map((e) => prep.prepared[e.id]?.quote.detected_language).find(Boolean); return d ? sourceLanguageName(d, languageAccess.sources) : null; })()}
        onPickSource={() => { setChoosingSource(true); confirmFlow.openLanguage(() => setLanguageChooserVisible(true)); }}
        availableMinutes={confirmDetails.availableMinutes}
        unlimited={confirmDetails.unlimited}
        balanceLoading={confirmDetails.balanceLoading}
        balanceError={confirmDetails.balanceError}
        signedIn={authLoaded}
        onClose={confirmFlow.close}
        onDismiss={confirmFlow.confirmDismissed}
        onPickLanguage={() => { setChoosingSource(false); confirmFlow.openLanguage(() => setLanguageChooserVisible(true)); }}
        onConfirm={() => confirmFlow.closeThen(() => { void startStagedFiles(); })}
        onOpenCredits={() => confirmFlow.closeThen(() => changeTab('Credits'))}
        onRetryBalance={confirmDetails.retryBalance}
        onChangeSelection={() => confirmFlow.closeThen(resetStaged)}
      />
      <LanguageSheet
        title={choosingSource ? 'Spoken language' : 'Translate into'}
        showSubtitlesOnly={!choosingSource}
        visible={languageChooserVisible}
        selectedCode={choosingSource ? sourceLanguage : languageCode}
        languages={choosingSource ? [{ code: 'auto', name: 'Auto detect', native: 'Automatic' }, ...languageAccess.sources] : languageAccess.targets}
        recentLanguages={recentLanguageCodes.map(langFor).filter(l => (choosingSource ? languageAccess.sources : languageAccess.targets).some(a => a.code === l.code))}
        recentError={recentLanguageError}
        onDismiss={confirmFlow.languageDismissed}
        search={languageSearch}
        onSearchChange={setLanguageSearch}
        onChoose={chooseLanguage}
        onClose={() => { setChoosingSource(false); closeLanguageChooser(); }}
      />
      {isAndroidDevBuild && (() => {
        const { IncomingShareController } = require('@/components/IncomingShareController') as typeof import('@/components/IncomingShareController');
        return <IncomingShareController onIncoming={onIncomingShare} onNotice={setMessage} onReady={() => setShareIntakeReady(true)} />;
      })()}
    </View>
  );
}