import type { SubtitleStyle } from '@/lib/subtitleStyle';
import { useCallback, useEffect, useRef, useState } from 'react';
import { File, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';
import { useAuth } from '@clerk/expo';

import {
  apiBase,
  getProviderFileSize,
  MAX_FILE_BYTES,
  MAX_FILE_MB,
  messageFromResponse,
  POLL_INTERVAL_MS,
  type AudioMode,
  type MediaFile,
  type JobStatus,
  type TranslationScreen,
} from '@/lib/translation';
import { bearerHeaders } from '@/lib/auth';
import { billingPending, friendlyText, retryErrorMessage } from '@/lib/translationFailure';
import { useTranslationTokenGetter } from '@/lib/guestTrial';
import { createPreview, isMissingPreparationResponse, type Prepared } from '@/lib/previews';
import { fetchTextWithDeadline, withDeadline } from '@/lib/requestDeadline';
import { beginTranslationRequest, finishTranslationRequest, failTranslationRequest } from '@/lib/translationDiagnostics';

type HeaderGetter = () => Promise<Record<string, string>>;

function bestEffortDelete(jobId: string, getHeaders: HeaderGetter): void {
  try {
    void getHeaders()
      .then((headers) => fetchTextWithDeadline(`${apiBase()}/jobs/${jobId}`, { method: 'DELETE', headers }))
      .catch(() => {});
  } catch {
    // API configuration errors are surfaced on the next explicit action.
  }
}

async function cancelUploadIntent(base: string, uploadId: string, getHeaders: HeaderGetter): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetchTextWithDeadline(`${base}/upload-intents/${uploadId}`, { method: 'DELETE', headers: await getHeaders() });
      if (response.ok || response.status === 404) return true;
    } catch {
      // A transient connection loss can be repaired before the next retry.
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
  }
  return false;
}

async function cancelServerJob(jobId: string, getHeaders: HeaderGetter): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetchTextWithDeadline(`${apiBase()}/jobs/${jobId}`, { method: 'DELETE', headers: await getHeaders() });
      if (response.ok || response.status === 404) return true;
    } catch {
      // Keep the job pending so the next Cancel retries instead of starting new work.
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
  }
  return false;
}

type PendingCancellation =
  | { kind: 'intent'; base: string; id: string }
  | { kind: 'job'; id: string };

export function useTranslationJob(languageCode: string, audioMode: AudioMode, preferencesReady: boolean, initialJobId?: string, sourceLanguage = 'auto', addSubtitles = false, confirmedMinutes?: number, previewId?: string, confirmedMultiplier?: number, subtitlesOnly = false, originalAudioPercent = 0, onPreparationChanged?: (p:Prepared)=>void, audioOnly = false, subtitleStyle?: SubtitleStyle) {
  const styleRef = useRef(subtitleStyle); styleRef.current = subtitleStyle;
  const styleFields = (): Record<string, string> => { const st = styleRef.current; return !audioOnly && (addSubtitles || subtitlesOnly) && st ? { subtitle_position: st.position, subtitle_size: st.size } : {}; };
  const changedRef=useRef(onPreparationChanged);changedRef.current=onPreparationChanged;
  const { getToken: clerkGetToken, userId } = useAuth();
  const getToken = useTranslationTokenGetter(clerkGetToken, userId);
  const getHeaders = useCallback(() => bearerHeaders(getToken), [getToken, userId]);
  const [screen, setScreen] = useState<TranslationScreen>({ step: 'home' });
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const [message, setMessage] = useState<string | null>(null);
  const [uploadFraction, setUploadFraction] = useState(0);
  const uploadRef = useRef<{ cancel: () => void } | null>(null);
  const uploadIntentRef = useRef<{ id: string; base: string } | null>(null);
  const currentJobRef = useRef<string | null>(initialJobId ?? null);
  const runRef = useRef(0);
  const pendingCancellationRef = useRef<PendingCancellation[]>([]);
  const cancellationQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const activeOwnerRef = useRef<string | null>(userId ?? null);
  const mountedRef = useRef(true);
  const resetOwnerStateRef = useRef(false);

  if (activeOwnerRef.current !== (userId ?? null)) {
    activeOwnerRef.current = userId ?? null;
    resetOwnerStateRef.current = true;
    runRef.current += 1;
    uploadRef.current?.cancel();
    uploadRef.current = null;
    uploadIntentRef.current = null;
    currentJobRef.current = null;
    pendingCancellationRef.current = [];
    cancellationQueueRef.current = Promise.resolve(true);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runRef.current += 1;
      uploadRef.current?.cancel();
      uploadRef.current = null;
      // Owner changes and unmounts discard only local tracking. Do not send
      // DELETE for accepted jobs: signing out must not cancel server work.
      uploadIntentRef.current = null;
      currentJobRef.current = null;
      pendingCancellationRef.current = [];
      cancellationQueueRef.current = Promise.resolve(true);
    };
  }, []);

  useEffect(() => {
    if (!resetOwnerStateRef.current) return;
    resetOwnerStateRef.current = false;
    setScreen({ step: 'home' });
    setMessage(null);
    setUploadFraction(0);
  }, [userId]);

  const headersForOwner = useCallback(async (ownerId: string | null) => {
    if (!mountedRef.current || activeOwnerRef.current !== ownerId) throw new Error('Account changed.');
    const headers = await getHeaders();
    if (!mountedRef.current || activeOwnerRef.current !== ownerId) throw new Error('Account changed.');
    return headers;
  }, [getHeaders]);

  const stopCurrentRun = useCallback(() => {
    const cancellationOwner = userId ?? null;
    const ownerScopedHeaders = () => headersForOwner(cancellationOwner);
    runRef.current += 1;
    uploadRef.current?.cancel();
    uploadRef.current = null;
    const intent = uploadIntentRef.current;
    uploadIntentRef.current = null;
    if (intent) pendingCancellationRef.current.push({ kind: 'intent', base: intent.base, id: intent.id });
    const jobId = currentJobRef.current;
    currentJobRef.current = null;
    if (jobId) pendingCancellationRef.current.push({ kind: 'job', id: jobId });

    // Serialize retries: an incoming share may arrive while a previous DELETE
    // is still in flight. Never start its upload until every old job is gone.
    const cancellation = cancellationQueueRef.current.then(async () => {
      for (const item of [...pendingCancellationRef.current]) {
        const confirmed = item.kind === 'intent'
          ? await cancelUploadIntent(item.base, item.id, ownerScopedHeaders)
          : await cancelServerJob(item.id, ownerScopedHeaders);
        if (confirmed) {
          pendingCancellationRef.current = pendingCancellationRef.current.filter((pending) => pending !== item);
        }
      }
      return pendingCancellationRef.current.length === 0;
    });
    cancellationQueueRef.current = cancellation.catch(() => false);
    return withDeadline(cancellation, 60_000,
      'Could not confirm cancellation. Check your connection and try again.').catch(() => false);
  }, [headersForOwner, userId]);

  const pollJob = useCallback(async (media: MediaFile, jobId: string, base: string, runId: number, ownerId: string | null) => {
    let networkMisses = 0;
    let failedShown = false;
    while (runId === runRef.current) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      if (runId !== runRef.current) return;
      let statusResponse: Awaited<ReturnType<typeof fetchTextWithDeadline>>;
      try {
        statusResponse = await fetchTextWithDeadline(`${base}/jobs/${jobId}`, { headers: await headersForOwner(ownerId) });
        if (runId !== runRef.current) return;
        if (!statusResponse.ok) {
          const body = await statusResponse.text();
          if (statusResponse.status === 404) {
            // A route/edge 404 is not proof that the owned job or its media expired.
            let apiDetail = false;
            try { apiDetail = typeof JSON.parse(body)?.detail === 'string'; } catch { /* Not a JSON API response. */ }
            throw Object.assign(new Error(apiDetail
              ? 'This translation is unavailable on this server. Refresh Library and try again.'
              : 'The translation status service could not be reached (404). Please try again.'),
            { name: 'TranslationLookupError' });
          }
          if (statusResponse.status === 401 || statusResponse.status === 403) {
            const authError = new Error('Sign in again to continue checking this translation.');
            authError.name = 'AuthenticationError';
            throw authError;
          }
          throw new Error(messageFromResponse(body, statusResponse.status) ?? `Status check failed (${statusResponse.status}).`);
        }
        networkMisses = 0;
      } catch (error) {
        // The failure panel is already showing; a lost billing check must not cancel or replace it.
        if (failedShown) { if (++networkMisses >= 3) return; continue; }
        if (error instanceof Error &&
          (error.name === 'TranslationLookupError' ||
            error.message.startsWith('Sign in ') ||
            error.name === 'AuthenticationError')) throw error;
        networkMisses += 1;
        if (networkMisses >= 3) throw new Error('Lost connection to the server. Check your internet and try again.');
        continue;
      }
      const status = (await statusResponse.json()) as JobStatus;
      if (runId !== runRef.current) return;
      setScreen({ step: 'progress', media, jobId, status });
      if (status.stage === 'done') {
        setScreen({ step: 'result', media, jobId, expiresAt: status.expires_at ?? null, status });
        return;
      }
      if (status.stage === 'failed') {
        // Terminal: show the friendly failure panel. Never surface status.error.
        setScreen({ step: 'failed', media, jobId, status });
        // billing_checked === false: the balance release is still settling. Keep reading
        // status (GET only, never restart) so the panel can confirm no charge.
        failedShown = true;
        if (billingPending(status)) continue;
        return;
      }
    }
  }, [headersForOwner]);

  const beginTranslation = useCallback(async (media: MediaFile) => {
    const ownerId = userId ?? null;
    if (activeOwnerRef.current !== ownerId) return;
    if (!preferencesReady) {
      setMessage('Loading your saved language. Please try again in a moment.');
      return;
    }
    const cancellation = stopCurrentRun();
    const runId = ++runRef.current;
    setMessage(null);
    setUploadFraction(0);
    setScreen({ step: 'stopping', media });

    const stopped = await cancellation;
    if (runId !== runRef.current) return;
    if (!stopped) {
      setScreen({ step: 'stopping', media, failed: true });
      setMessage('Could not confirm the previous translation stopped. Check your connection and retry cancellation before starting another file.');
      return;
    }
    setScreen({ step: 'uploading', media });

    try {
      const base = apiBase();
      if (!previewId && Platform.OS === 'web' && !media.webFile) {
        throw new Error("This browser couldn't access the selected file. Choose it again.");
      }
      // expo-file-system's File.size uses Android ContentProviderFile, which
      // queries OpenableColumns.SIZE for content:// URIs before any upload.
      // If the provider cannot give a usable size, fail closed; never copy the
      // source into cache as a fallback.
      const isContentUri = /^content:/i.test(media.uri);
      const sourceSize = isContentUri
        ? getProviderFileSize(media.uri)
        : media.sizeBytes || media.webFile?.size || getProviderFileSize(media.uri);
      if (!previewId && (!Number.isFinite(sourceSize) || sourceSize <= 0)) {
        throw new Error("Couldn't verify this file's size. Choose a file with available size details.");
      }
      if (!previewId && sourceSize > MAX_FILE_BYTES) {
        throw new Error(`This file is ${Math.ceil(sourceSize / (1024 * 1024))} MB. Choose one under ${MAX_FILE_MB} MB.`);
      }
      if (runId !== runRef.current) return;

      const requestHeaders = await headersForOwner(ownerId);
      const intentResponse = await fetchTextWithDeadline(`${base}/upload-intents`, { method: 'POST', headers: requestHeaders });
      if (!intentResponse.ok) {
        throw new Error(messageFromResponse(await intentResponse.text(), intentResponse.status) ?? `Could not prepare upload (${intentResponse.status}).`);
      }
      const intent = (await intentResponse.json()) as { upload_id?: string };
      if (!intent.upload_id) throw new Error('The server did not provide an upload ID.');
      let uploadId: string = intent.upload_id;
      if (runId !== runRef.current) {
        if (mountedRef.current && activeOwnerRef.current === ownerId) {
          void cancelUploadIntent(base, uploadId, () => headersForOwner(ownerId));
        }
        return;
      }
      uploadIntentRef.current = { id: uploadId, base };

      let status: number;
      let responseBody: string;
      let denialSource = '';
      if (previewId) {
        // Prepared on the server already: no second upload of the file.
        const controller = new AbortController();
        uploadRef.current = { cancel: () => controller.abort() };
        const form = new FormData();
        form.append('preview_id', previewId);
        form.append('target_lang', languageCode);
        form.append('source_lang', sourceLanguage);
        if (!audioOnly) form.append('add_subtitles', String(addSubtitles));
        for (const [k, v] of Object.entries(styleFields())) form.append(k, v);
        form.append('audio_mode', audioMode);
        if (!audioOnly) form.append('subtitles_only', String(subtitlesOnly));
        form.append('original_audio_percent', String(originalAudioPercent));
        form.append('confirmed_multiplier', String(confirmedMultiplier ?? 1));
        form.append('confirmed_minutes', String(confirmedMinutes ?? 0));
        form.append('upload_id', uploadId);
        const response = await fetchTextWithDeadline(`${base}/jobs`, { method: 'POST', headers: requestHeaders, body: form, signal: controller.signal },
          60_000, 'The server did not confirm this translation in time. Check Library before trying again.');
        status = response.status;
        responseBody = await response.text();
        if (isMissingPreparationResponse(status, responseBody) || (status === 409 && /cost has changed|African-language credit rate/i.test(responseBody))) {
          setScreen({step:'uploading',media});
          const fresh=await createPreview(media,{target:languageCode,source:sourceLanguage,addSubtitles,audioMode,subtitlesOnly,originalAudioPercent,audioOnly},
            requestHeaders,cancel=>{uploadRef.current={cancel};});
          if (confirmedMinutes === undefined || !fresh.quote.can_translate || fresh.quote.requires_source_confirmation) {
            if(changedRef.current){setScreen({step:'home'});changedRef.current(fresh);return;}
            throw new Error('Check language and cost before translating.');
          }
          if (runId!==runRef.current) return;
          form.set('preview_id',fresh.previewId);
          form.set('confirmed_minutes',String(fresh.quote.minutes));
          form.set('confirmed_multiplier',String(fresh.quote.multiplier));
          if (status === 409) {
            // A definitive price rejection may already consume the old intent.
            // Never do this for an ambiguous transport failure.
            const renewed = await fetchTextWithDeadline(`${base}/upload-intents`, {method:'POST',headers:requestHeaders});
            if (!renewed.ok) throw new Error('Could not confirm the updated cost. Please try again.');
            const data = await renewed.json() as {upload_id?:string};
            if (!data.upload_id) throw new Error('Could not prepare the updated translation.');
            uploadId=data.upload_id;
            uploadIntentRef.current={id:uploadId,base};
            form.set('upload_id',uploadId);
          }
          const retry=await fetchTextWithDeadline(`${base}/jobs`,{method:'POST',headers:requestHeaders,body:form,signal:controller.signal},
            60_000, 'The server did not confirm this translation in time. Check Library before trying again.');
          status=retry.status;responseBody=await retry.text();
        }
      } else if (Platform.OS === 'web') {
        const request = new XMLHttpRequest();
        uploadRef.current = { cancel: () => request.abort() };
        ({ status, body: responseBody } = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          request.open('POST', `${base}/jobs`);
          for (const [name, value] of Object.entries(requestHeaders)) {
            request.setRequestHeader(name, value);
          }
          request.timeout = 300_000;
          request.upload.onprogress = (event) => {
            if (runId === runRef.current && event.lengthComputable && event.total > 0) {
              setUploadFraction(event.loaded / event.total);
            }
          };
          request.onload = () => resolve({ status: request.status, body: request.responseText });
          request.onerror = () => reject(new Error('Upload stopped. Check your connection and try again.'));
          request.ontimeout = () => reject(new Error('The upload took too long. Check your connection and try again.'));
          request.onabort = () => reject(new Error('Upload cancelled.'));
          const form = new FormData();
          // Browser FormData requires a real Blob/File; a URI descriptor would
          // be serialized as the literal "[object Object]".
          form.append('file', media.webFile!, media.name);
          form.append('target_lang', languageCode);
           form.append('source_lang', sourceLanguage);
           form.append('confirmed_multiplier', String(['yo','ha','ig','am'].includes(languageCode.split('-')[0]) ? 4 : ['yo','ha','ig','am'].includes(sourceLanguage.split('-')[0]) ? 2 : 1));
           form.append('audio_mode', audioMode);
           if (!audioOnly) form.append('subtitles_only', String(subtitlesOnly));
           form.append('original_audio_percent', String(originalAudioPercent));
           if (!audioOnly) form.append('add_subtitles', String(addSubtitles));
           for (const [k, v] of Object.entries(styleFields())) form.append(k, v);
           if (confirmedMinutes !== undefined) form.append('confirmed_minutes', String(confirmedMinutes));
          form.append('upload_id', uploadId);
          request.send(form);
        }));
      } else {
        // Expo's native multipart uploader resolves the provider's actual file
        // length instead of relying on InputStream.available() as RN XHR does.
        // It streams content:// directly and exposes progress and cancellation.
        const diagnostic = beginTranslationRequest(`${base}/jobs`, 'POST');
        const task = new File(media.uri).createUploadTask(`${base}/jobs`, {
          uploadType: UploadType.MULTIPART,
          fieldName: 'file',
          mimeType: media.mimeType,
           headers: { ...requestHeaders, ...(diagnostic ? { 'X-AVT-Client-Request-ID': diagnostic.requestId } : {}) },
           parameters: { target_lang: languageCode, source_lang: sourceLanguage, audio_mode: audioMode, ...(audioOnly ? {} : { add_subtitles: String(addSubtitles), subtitles_only:String(subtitlesOnly) }), original_audio_percent:String(originalAudioPercent), upload_id: uploadId, ...styleFields(),
             ...(confirmedMinutes !== undefined ? { confirmed_minutes: String(confirmedMinutes) } : {}),
             confirmed_multiplier: String(['yo','ha','ig','am'].includes(languageCode.split('-')[0]) ? 4 : ['yo','ha','ig','am'].includes(sourceLanguage.split('-')[0]) ? 2 : 1) },
          onProgress: ({ bytesSent, totalBytes }) => {
            if (runId === runRef.current && totalBytes > 0) {
              setUploadFraction(Math.min(1, bytesSent / totalBytes));
            }
          },
        });
        uploadRef.current = task;
        try {
          const response = await withDeadline(task.uploadAsync(), 300_000,
            'The upload took too long. Check your connection and try again.', () => { void task.cancel(); });
          status = response.status;
          responseBody = response.body;
          finishTranslationRequest(diagnostic, status, response.headers, responseBody);
          if (status === 403) {
            const headers = Object.fromEntries(
              Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]),
            );
            const server = headers.server;
            const type = headers['content-type']?.split(';')[0];
            // Only display controlled header values; never expose the response
            // body, provider URI, file name, or a possible redirect URL.
            const safe = (value: string | undefined) =>
              value && /^[a-zA-Z0-9._/+ -]{1,40}$/.test(value) ? value : 'unknown';
            denialSource = ` (server: ${safe(server)}; type: ${safe(type)}; bytes: ${responseBody.length})`;
          }
        } catch (error) { failTranslationRequest(diagnostic, error); throw error; }
        finally {
          task.release();
        }
      }
      if (status < 200 || status >= 300) {
        throw new Error(messageFromResponse(responseBody, status) ?? `Upload failed (${status})${denialSource}.`);
      }
      let job: { job_id: string };
      try {
        job = JSON.parse(responseBody) as { job_id: string };
        if (!job.job_id) throw new Error('Missing job ID');
      } catch {
        throw new Error('The server sent an unreadable response.');
      }
      if (runId !== runRef.current) {
        if (mountedRef.current && activeOwnerRef.current === ownerId) {
          void cancelUploadIntent(base, uploadId, () => headersForOwner(ownerId));
          bestEffortDelete(job.job_id, () => headersForOwner(ownerId));
        }
        return;
      }
      uploadRef.current = null;
      currentJobRef.current = job.job_id;
      setUploadFraction(1);
      setScreen({ step: 'progress', media, jobId: job.job_id, status: null });
      await pollJob(media, job.job_id, base, runId, ownerId);
    } catch (error) {
      if (runId === runRef.current) {
        const cancellation = stopCurrentRun();
        const cleanupRun = runRef.current;
        setScreen({ step: 'stopping', media });
        const confirmed = await cancellation;
        if (cleanupRun !== runRef.current) return;
        const detail = friendlyText(error instanceof Error ? error.message : null, 'Translation could not be started. Please try again.');
        setMessage(detail.includes('127.0.0.1:8787')
          ? 'USB relay connection lost. On your PC, restore adb reverse tcp:8787 tcp:8787, then tap ↻ to retry.'
          : detail);
        if (confirmed) setScreen({ step: 'home' });
        else {
          setScreen({ step: 'stopping', media, failed: true });
          setMessage('Could not confirm cancellation with the server. Check your connection and retry cancellation.');
        }
      }
    }
  }, [languageCode, audioMode, sourceLanguage, addSubtitles, confirmedMinutes, previewId, confirmedMultiplier, preferencesReady, stopCurrentRun, pollJob, headersForOwner, userId, subtitlesOnly, originalAudioPercent, audioOnly]);

  const resumeTranslation = useCallback(async (media: MediaFile, jobId: string) => {
    const ownerId = userId ?? null;
    if (activeOwnerRef.current !== ownerId) return;
    const runId = ++runRef.current;
    currentJobRef.current = jobId;
    setScreen({ step: 'progress', media, jobId, status: null });
    try {
      await pollJob(media, jobId, apiBase(), runId, ownerId);
    } catch (error) {
      if (runId !== runRef.current) return;
      const cancellation = stopCurrentRun();
      const cleanupRun = runRef.current;
      setScreen({ step: 'stopping', media });
      const confirmed = await cancellation;
      if (cleanupRun !== runRef.current) return;
      setMessage(friendlyText(error instanceof Error ? error.message : null, 'Could not restore this translation.'));
      setScreen(confirmed ? { step: 'home' } : { step: 'stopping', media, failed: true });
    }
  }, [pollJob, stopCurrentRun, userId]);

  const [retrying, setRetrying] = useState(false);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const retryInFlightRef = useRef(false);
  /** User-triggered only. Reuses the stored file and settings server-side; never re-uploads or auto-repeats. */
  const retryFailedJob = useCallback(async () => {
    const ownerId = userId ?? null;
    if (retryInFlightRef.current || activeOwnerRef.current !== ownerId) return;
    const current = screenRef.current;
    if (current.step !== 'failed') return;
    const { media, jobId } = current;
    if (current.status.media_available === false) return;
    retryInFlightRef.current = true;
    setRetrying(true);
    setRetryNotice(null);
    const runId = ++runRef.current;
    let base: string;
    try {
      base = apiBase();
      const response = await fetchTextWithDeadline(`${base}/jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST', headers: await headersForOwner(ownerId) });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        // retryErrorMessage filters this through friendlyText; technical text never reaches the UI.
        throw Object.assign(new Error(messageFromResponse(body) ?? ''), { status: response.status });
      }
      const next = (await response.json().catch(() => null)) as JobStatus | null;
      if (!next || typeof next.job_id !== 'string' || !next.job_id) throw Object.assign(new Error(''), { status: 502 });
      if (runId !== runRef.current || !mountedRef.current) return;
      currentJobRef.current = next.job_id;
      setScreen({ step: 'progress', media, jobId: next.job_id, status: next });
      retryInFlightRef.current = false;
      setRetrying(false);
      try {
        await pollJob(media, next.job_id, base, runId, ownerId);
      } catch (error) {
        if (runId !== runRef.current) return;
        setMessage(friendlyText(error instanceof Error ? error.message : null, 'Lost connection to the server. Check your internet and retry.'));
        setScreen({ step: 'home' });
      }
      return;
    } catch (error) {
      if (runId === runRef.current && mountedRef.current) setRetryNotice(retryErrorMessage(error).message);
    } finally {
      if (retryInFlightRef.current) {
        retryInFlightRef.current = false;
        if (mountedRef.current) setRetrying(false);
      }
    }
  }, [headersForOwner, pollJob, userId]);

  const cancelTranslation = useCallback(async (fallbackMedia?: MediaFile) => {
    const cancellation = stopCurrentRun();
    const cancelledRun = runRef.current;
    setScreen((current) => 'media' in current
      ? { step: 'stopping', media: current.media }
      : fallbackMedia ? { step: 'stopping', media: fallbackMedia } : current);
    setMessage(null);
    const confirmed = await cancellation;
    if (cancelledRun !== runRef.current) return;
    if (confirmed) setScreen({ step: 'home' });
    else {
      setScreen((current) => 'media' in current
        ? { step: 'stopping', media: current.media, failed: true }
        : fallbackMedia ? { step: 'stopping', media: fallbackMedia, failed: true } : current);
      setMessage('Could not confirm cancellation with the server. Check your connection and retry cancellation.');
    }
  }, [stopCurrentRun]);

  const finishResult = useCallback((jobId: string) => {
    const ownerId = userId ?? null;
    if (!mountedRef.current || activeOwnerRef.current !== ownerId) return;
    // Detach synchronously before starting the best-effort DELETE. A later
    // share may now create a different job without this completion callback
    // clearing its state when an older network request finishes.
    if (currentJobRef.current !== jobId) return;
    currentJobRef.current = null;
    uploadIntentRef.current = null;
    setScreen({ step: 'home' });
    setMessage(null);
    bestEffortDelete(jobId, () => headersForOwner(ownerId));
  }, [headersForOwner, userId]);

  return {
    screen,
    message,
    uploadFraction,
    setMessage,
    beginTranslation,
    resumeTranslation,
    cancelTranslation,
    finishResult,
    retryFailedJob,
    retrying,
    retryNotice,
  };
}