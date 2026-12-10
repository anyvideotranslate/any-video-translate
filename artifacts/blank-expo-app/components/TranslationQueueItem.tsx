import type { SubtitleStyle } from '@/lib/subtitleStyle';
import { useEffect, useRef, useState } from 'react';
import { fetchWithRetry as fetch } from '@/lib/resilientRequest';
import { Alert, Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { useAuth } from '@clerk/expo';

import { C, F } from '@/constants/translationStyles';
import { TranslationFailurePanel } from '@/components/TranslationFailurePanel';
import { failureMessage, supportReference } from '@/lib/translationFailure';
import { chargeLine, failureLabel } from '@/lib/libraryCharge';
import { PrimaryButton, ProgressPanel, ResultPanel, StoppingPanel, progressStage } from '@/components/TranslationPanels';
import { useTranslationJob } from '@/hooks/useTranslationJob';
import { LANGUAGES, AFRICAN_LANGUAGES } from '@/languages';
import { apiBase, type AudioMode, type MediaFile, type JobStatus } from '@/lib/translation';
import { bearerHeaders } from '@/lib/auth';
import { downloadTranslation } from '@/lib/downloadTranslation';
import { shareTranslatedFile } from '@/lib/translationExport';
import { useTranslationTokenGetter } from '@/lib/guestTrial';
import { useRatingFeedback } from '@/lib/useRatingFeedback';
import { LibraryQueueCard } from '@/components/library/LibraryQueueCard';
import { notifyMinutesChanged } from '@/lib/credits';
import type { Prepared } from '@/lib/previews';
import { isTrialLimitMessage } from '@/lib/trialLimit';
import { libraryStatusFor, matchesLibraryFilter, readyTimeLabel, type LibraryFilter, type LibraryStatus } from '@/lib/library';

export type QueueEntry = {
  id: number;
  media: MediaFile;
  languageCode: string;
  sourceLanguage?: string;
  audioMode: AudioMode;
  addSubtitles?: boolean;
  /** Burned-in subtitle style chosen before translating; sent as subtitle_position/subtitle_size. */
  subtitleStyle?: SubtitleStyle;
  subtitlesOnly?: boolean;
  /** Content has audio but no video track: always dub, subtitle flags are never sent. */
  audioOnly?: boolean;
  originalAudioPercent?: number;
  confirmedMinutes?: number;
  confirmedMultiplier?: number;
  previewId?: string;
  ready?: boolean;
  jobId?: string;
};

export function TranslationQueueItem({ entry, ownerKey, onRemove, onAccepted, onReprepare, focused, onFocus, onBack, onTranslateAnother, libraryFilter, onLibraryStatus, showInLibrary, onOpenCredits }: {
  onReprepare?: (id:number,p:Prepared)=>void;
  onOpenCredits?: () => void;
  showInLibrary: boolean;
  libraryFilter: LibraryFilter;
  onLibraryStatus: (id: number, status: LibraryStatus, ownerKey: string) => void;
  ownerKey: string;
  entry: QueueEntry;
  onRemove: (id: number) => void;
  onAccepted: (id: number, jobId: string) => void;
  focused: boolean;
  onFocus: () => void;
  onBack: () => void;
  onTranslateAnother: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { getToken: clerkGetToken, userId, isLoaded } = useAuth();
  const getToken = useTranslationTokenGetter(clerkGetToken, userId);
  const currentOwnerKeyRef = useRef<string | null>(null);
  currentOwnerKeyRef.current = isLoaded ? userId ? `user:${userId}` : 'guest' : null;
  const { screen, message, uploadFraction, beginTranslation, resumeTranslation, cancelTranslation, retryFailedJob, retrying, retryNotice } =
    useTranslationJob(entry.languageCode, entry.audioMode, true, entry.jobId, entry.sourceLanguage, !!entry.addSubtitles, entry.confirmedMinutes, entry.previewId, entry.confirmedMultiplier, !!entry.subtitlesOnly, entry.originalAudioPercent ?? 0, p=>onReprepare?.(entry.id,p), !!entry.audioOnly, entry.subtitleStyle);
  const feedback = useRatingFeedback(ownerKey, screen.step === 'result' ? screen.jobId : null, getToken, currentOwnerKeyRef);
  const started = useRef(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [sharing, setSharing] = useState(false);
  const exportInFlight = useRef(false);
  const shareBlob = useRef<{ ownerKey: string; jobId: string; blob: Blob } | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  useEffect(() => {
    if(!entry.ready&&!entry.jobId){started.current=false;return;}
    if (started.current || ownerKey !== currentOwnerKeyRef.current || (!entry.ready && !entry.jobId)) return;
    started.current = true;
    if (entry.jobId) void resumeTranslation(entry.media, entry.jobId);
    else void beginTranslation(entry.media);
  }, [beginTranslation, resumeTranslation, entry.media, entry.jobId, entry.ready, ownerKey, isLoaded, userId]);

  const acceptedJobId = screen.step === 'progress' || screen.step === 'result' ? screen.jobId : null;
  useEffect(() => {
    if (acceptedJobId && entry.jobId !== acceptedJobId) onAccepted(entry.id, acceptedJobId);
  }, [acceptedJobId, entry.id, entry.jobId, onAccepted]);

  useEffect(() => {
    if (cancelRequested && screen.step === 'home') onRemove(entry.id);
  }, [cancelRequested, entry.id, onRemove, screen.step]);

  const language = [...LANGUAGES, ...AFRICAN_LANGUAGES].find((item) => item.code === entry.languageCode);
  const result = screen.step === 'result' ? screen : null;
  const expiresAt = result?.expiresAt;
  useEffect(() => {
    shareBlob.current = null;
    return () => { shareBlob.current = null; };
  }, [ownerKey, userId, result?.jobId]);
  useEffect(() => {
    if (!expiresAt) return;
    const delay = Math.max(0, expiresAt * 1000 - Date.now());
    const timer = setTimeout(() => onRemove(entry.id), delay);
    return () => clearTimeout(timer);
  }, [entry.id, expiresAt, onRemove]);
  const progress = screen.step === 'progress' ? screen : null;
  const uploading = screen.step === 'uploading';
  const stopping = screen.step === 'stopping';
  const jobFailed = screen.step === 'failed' ? screen : null;
  const failed = !!jobFailed || (screen.step === 'home' && !!message && started.current) || (stopping && !!screen.failed);
  const staged = !started.current && !entry.jobId;
  const libraryStatus = libraryStatusFor(screen.step, failed, staged);
  useEffect(() => {
    onLibraryStatus(entry.id, libraryStatus, ownerKey);
  }, [entry.id, libraryStatus, ownerKey, onLibraryStatus]);
  // A translation that finishes or fails changes the balance; refresh every minutes display.
  const settled = libraryStatus === 'ready' || failed;
  useEffect(() => { if (settled && entry.jobId) notifyMinutesChanged(); }, [settled, entry.jobId]);
  // A late-confirmed billing release returns minutes; refresh the balance once it is checked.
  const billingChecked = jobFailed?.status.billing_checked === true;
  useEffect(() => { if (billingChecked) notifyMinutesChanged(); }, [billingChecked]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  const position = progress?.status?.queue_position;
  const waiting = progress?.status?.stage === 'queued';
  const percent = uploading
    ? Math.round(uploadFraction * 20)
    : progress ? Math.min(100, Math.round(20 + Math.max(0, progress.status?.progress ?? 0) * 80)) : 0;
  const label = stopping
    ? screen.failed ? 'Could not confirm cancellation. Restore connection, then tap ↻.' : 'Cancelling with the server…'
    : jobFailed ? failureMessage({ ...jobFailed.status, job_id: jobFailed.jobId })
    : result ? 'Done · kept for 24 hours'
    : progress?.status?.queue_notice ? progress.status.queue_notice
    : waiting ? `Waiting in queue${position ? ` · #${position}` : ''}`
    : progress ? progressStage(progress.status)
    : uploading ? 'Uploading your file'
    : staged ? 'Ready · choose language, then Translate'
    : message ?? 'Preparing your upload…';

  const cancel = () => {
    setCancelRequested(true);
    onBack();
    void cancelTranslation(entry.media);
  };
  const confirmDelete = () => {
    Alert.alert('Delete this translation?', 'The translated video will be removed from our servers for good.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: cancel },
    ]);
  };
  // Server terminal fields (ledger charge, confirmed rate) override the saved quote whenever present.
  const serverStatus = jobFailed?.status ?? result?.status ?? null;
  const chargeText = (jobFailed || result) ? chargeLine({
    ...(serverStatus ?? {}),
    minutes: serverStatus?.minutes ?? entry.confirmedMinutes ?? NaN,
    stage: jobFailed ? 'failed' : 'done',
    confirmed_multiplier: serverStatus?.confirmed_multiplier ?? entry.confirmedMultiplier ?? null,
  }, language?.name ?? entry.languageCode) : null;
  const startNew = () => {
    onRemove(entry.id);
    onTranslateAnother();
  };
  const trialBlocked = !jobFailed && isTrialLimitMessage(message);
  const verifiedExportFormat=async()=>{
    if(!result)throw new Error('This result is not ready to export.');
    if(result.status)return result.status;
    const response=await fetch(`${apiBase()}/jobs/${result.jobId}`,{headers:await bearerHeaders(getToken)});
    if(!response.ok)throw new Error('Could not verify the audio or video format. Please try again.');
    return await response.json() as JobStatus;
  };
  const retry = () => {
    if (jobFailed) { void retryFailedJob(); return; }
    if (!failed || !entry.media.uri) return;
    setDownloadNotice(null);
    onFocus();
    void beginTranslation(entry.media);
  };
  const download = async () => {
    if (!result || exportInFlight.current || ownerKey !== currentOwnerKeyRef.current) return;
    exportInFlight.current = true;
    setDownloading(true);
    setDownloadNotice(null);
    try {
      const format=await verifiedExportFormat();
      const notice = await downloadTranslation(
        `${apiBase()}/jobs/${result.jobId}/result`,
        entry.media.name,
        result.jobId,
        getToken,
        () => ownerKey === currentOwnerKeyRef.current,
        language?.name??entry.languageCode,
        format,
      );
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice(notice);
    } catch (error) {
      if (ownerKey === currentOwnerKeyRef.current) {
        setDownloadNotice(error instanceof Error ? error.message : 'Could not download the translated file.');
      }
    } finally {
      exportInFlight.current = false;
      if (ownerKey === currentOwnerKeyRef.current) setDownloading(false);
    }
  };
  const share = async () => {
    if (!result || exportInFlight.current || ownerKey !== currentOwnerKeyRef.current) return;
    exportInFlight.current = true;
    setSharing(true);
    setDownloadNotice(null);
    try {
      const format=await verifiedExportFormat();
      const prepared = shareBlob.current;
      const notice = await shareTranslatedFile({
        resultUrl: `${apiBase()}/jobs/${result.jobId}/result`,
        sourceName: entry.media.name,
        languageName:language?.name??entry.languageCode,
        format,
        jobId: result.jobId,
        getToken,
        shouldContinue: () => ownerKey === currentOwnerKeyRef.current,
        webBlob: prepared?.ownerKey === ownerKey && prepared.jobId === result.jobId ? prepared.blob : undefined,
        onWebBlobReady: (blob) => {
          if (ownerKey === currentOwnerKeyRef.current) shareBlob.current = { ownerKey, jobId: result.jobId, blob };
        },
      });
      if (ownerKey === currentOwnerKeyRef.current) setDownloadNotice(notice);
    } catch (error) {
      if (ownerKey === currentOwnerKeyRef.current) {
        setDownloadNotice(error instanceof Error ? error.message : 'Could not share the translated file.');
      }
    } finally {
      exportInFlight.current = false;
      if (ownerKey === currentOwnerKeyRef.current) setSharing(false);
    }
  };

  return (
    <View>
      {/* Filtering hides presentation only; the single job controller stays mounted. */}
      {showInLibrary && matchesLibraryFilter(libraryFilter, libraryStatus) && (
      <View>
        <LibraryQueueCard
          id={entry.id}
          fileName={entry.media.name}
          languageName={language?.name ?? entry.languageCode}
          kind={entry.media.mimeType.startsWith('audio/') ? 'audio' : 'video'}
          statusLabel={label}
          percent={percent}
          showProgress={!!(uploading || (progress && !waiting))}
          isResult={!!result}
          readyBadgeText={readyTimeLabel(expiresAt, now)}
          isFailed={!!failed}
          chargeText={chargeText}
          failureText={jobFailed ? failureLabel(jobFailed.status) : null}
          supportRef={jobFailed ? supportReference({ ...jobFailed.status, job_id: jobFailed.jobId }) : null}
          isStaged={staged}
          isStopping={stopping}
          canRetry={!!jobFailed ? !retrying && jobFailed.status.media_available !== false : !!(failed && entry.media.uri && !trialBlocked)}
          cancelDisabled={stopping && !screen.failed}
          downloading={downloading}
          sharing={sharing}
          downloadNotice={downloadNotice}
          failedNotice={jobFailed ? retryNotice ?? undefined : failed && !entry.media.uri ? 'Select this file again to retry after reopening the app.' : undefined}
          onWatch={onFocus}
          onRetry={retry}
          onCancel={cancel}
          onDownload={() => { void download(); }}
          onShare={() => { void share(); }}
        />
      </View>
      )}
      {focused && (
        <Modal visible animationType="slide" onRequestClose={onBack}>
          <View style={{ flex: 1, backgroundColor: C.paper, paddingTop: Math.max(insets.top, 8), paddingBottom: insets.bottom }}>
            {result ? (
              <ResultPanel
                ownerKey={ownerKey}
                jobId={result.jobId}
                language={language ?? LANGUAGES[0]}
                mediaName={entry.media.name}
                resultUrl={`${apiBase()}/jobs/${result.jobId}/result`}
                onBack={onBack}
                expiresAt={expiresAt}
                feedback={feedback}
                onDelete={confirmDelete}
                onTranslateAnother={onTranslateAnother}
                onCorrected={(newJobId) => {
                  // Same hook/controller lifetime and owner auth: resume polls the replacement job; acceptedJobId then updates the queue entry.
                  if (ownerKey !== currentOwnerKeyRef.current) return;
                  void resumeTranslation(entry.media, newJobId);
                }}
              />
            ) : jobFailed ? (
              <TranslationFailurePanel jobId={jobFailed.jobId} status={jobFailed.status} retrying={retrying} notice={retryNotice} onRetry={() => { void retryFailedJob(); }} onStartNew={startNew} onBack={onBack} />
            ) : failed && screen.step === 'home' ? (
              <View style={{ flex: 1, padding: 27, paddingTop: 60 }}>
                <Pressable accessibilityRole="button" accessibilityLabel="Back to Home" onPress={onBack} style={{ width: 44, height: 48, justifyContent: 'center' }}>
                  <Svg width={24} height={24} viewBox="0 0 24 24"><Path d="M19 12H5m7-7-7 7 7 7" fill="none" stroke={C.ink} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></Svg>
                </Pressable>
                <Text style={{ color: C.ink, fontFamily: F.bold, fontSize: 25, marginTop: 20 }}>We couldn't finish this translation</Text>
                <Text style={{ color: C.alert, fontFamily: F.regular, fontSize: 14, marginVertical: 20 }}>{message}</Text>
                {trialBlocked ? (onOpenCredits && <PrimaryButton label="Buy minutes" onPress={() => { onBack(); onOpenCredits(); }} />) : entry.media.uri && <PrimaryButton label="Retry" onPress={retry} />}
              </View>
            ) : screen.step === 'stopping' ? (
              <StoppingPanel media={entry.media} failed={!!screen.failed} onRetry={() => { void cancelTranslation(entry.media); }} onBack={onBack} />
            ) : (
              <ProgressPanel media={entry.media} language={language ?? LANGUAGES[0]} percent={percent} stage={label} status={progress?.status} onCancel={cancel} onBack={onBack} onTranslateAnother={onTranslateAnother} currentStage={uploading ? 'uploading' : progress?.status?.stage} />
            )}
          </View>
        </Modal>
      )}
    </View>
  );
}
