import { File, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';
import { capacityMessage } from '@/lib/preparationFlow';
import { normalizeForTracks, selectionKey, type Selection, type StagedTracks } from '@/lib/preparationKey';
import { apiBase, messageFromResponse, type AudioMode, type MediaFile } from '@/lib/translation';
import { fetchTextWithDeadline, withDeadline } from '@/lib/requestDeadline';
import { beginTranslationRequest, finishTranslationRequest, failTranslationRequest } from '@/lib/translationDiagnostics';
import { unavailableError } from './resilientRequest';

export type ServerQuote = {
  preparation_complete?: boolean;
  /** Inconclusive automatic detection: the user must choose the spoken language, then requote. */
  requires_source_confirmation?: boolean;
  /** Ranked likely spoken languages when detection is uncertain. */
  source_candidates?: { code: string; probability: number }[];
  duration_sec: number; detected_language: string | null; source_lang: string; target_lang: string;
  minutes: number; translation_minutes: number; subtitle_minutes: number; subtitles_only: boolean;
  add_subtitles: boolean; multiplier: number; reason: string; available: number | null; unlimited: boolean; can_translate: boolean;
  /** Authoritative content flags from the server; override local probing. */
  has_video?: boolean; has_audio?: boolean;
};
export type Prepared = { previewId: string; quote: ServerQuote; key: string };
export { selectionKey, type Selection };

type Headers = Record<string, string>;
/** A generic or HTML 404 does not authorize another upload or job submission. */
export function isMissingPreparationResponse(status: number, body: string): boolean {
  if (status !== 404 && status !== 410) return false;
  try {
    const detail = JSON.parse(body)?.detail;
    return typeof detail === 'string' && (
      detail.startsWith('Prepared file expired.') ||
      detail.startsWith('This preparation was replaced or expired.')
    );
  } catch { return false; }
}

async function parse<T>(status: number, body: string, endpoint = 'preparation'): Promise<T> {
  if (status < 200 || status >= 300) {
    const detail = messageFromResponse(body, status);
    // Preserve the distinction between a confirmed missing preparation and
    // an unexplained endpoint/edge response; only the former permits recovery.
    const message = detail ?? unavailableError({ status, endpoint }).message;
    throw Object.assign(new Error(capacityMessage(status, message)), {
      status, endpoint, missingPreparation: isMissingPreparationResponse(status, body),
    });
  }
  try { return JSON.parse(body) as T; } catch { throw new Error('The server sent an unreadable response.'); }
}

export { normalizeForTracks, type StagedTracks };
const AUDIO_SUBS = /subtitles aren.t available/i;
const flagsOf = (r: unknown): StagedTracks | null => {
  const o = r as { has_video?: unknown; has_audio?: unknown } | null;
  return o && typeof o.has_video === 'boolean' && typeof o.has_audio === 'boolean' ? { has_video: o.has_video, has_audio: o.has_audio } : null;
};

export type Staged = { previewId: string; tracks: StagedTracks | null };
export type PrepProgress = { phase: 'uploading'; pct: number } | { phase: 'checking' };

/** Uploads the full file with stage_only (no transcription, no charge) and reports byte progress. */
export async function stagePreview(media: MediaFile, target: string, headers: Headers, onCancel: (cancel: () => void) => void,
  onProgress?: (pct: number) => void): Promise<Staged> {
  if (Platform.OS === 'web' ? !media.webFile : !new File(media.uri).exists)
    throw new Error('Please choose the file again');
  const base = apiBase();
  const preparationId = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  const fields: Record<string, string> = { stage_only: 'true', preparation_id: preparationId, target_lang: target || 'en', source_lang: 'auto' };
  const report = (sent: number, total: number) => { if (onProgress && total > 0) onProgress(Math.min(100, Math.round((sent / total) * 100))); };
  let status: number; let body: string;
  const diagnostic = beginTranslationRequest(`${base}/previews`, 'POST');
  const uploadHeaders = { ...headers, ...(diagnostic ? { 'X-AVT-Client-Request-ID': diagnostic.requestId } : {}) };
  try {
  if (Platform.OS === 'web') {
    if (!media.webFile) throw new Error("This browser couldn't access the selected file. Choose it again.");
    const fd = new FormData();
    fd.append('file', media.webFile, media.name);
    Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
    ({ status, body } = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${base}/previews`);
      x.timeout = 300_000;
      Object.entries(uploadHeaders).forEach(([k, v]) => x.setRequestHeader(k, v));
      x.upload.onprogress = (e) => { if (e.lengthComputable) report(e.loaded, e.total); };
      x.onload = () => {
        finishTranslationRequest(diagnostic, x.status, { get: name => x.getResponseHeader(name) }, x.responseText);
        resolve({ status: x.status, body: x.responseText });
      };
      x.onerror = () => reject(new Error('The upload was interrupted. Check your connection and try again.'));
      x.ontimeout = () => {
        deletePreview(preparationId, headers);
        reject(new Error('The upload took too long. Check your connection and try again.'));
      };
      x.onabort = () => reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' }));
      onCancel(() => { x.abort(); deletePreview(preparationId, headers); });
      x.send(fd);
    }));
  } else {
    const task = new File(media.uri).createUploadTask(`${base}/previews`, {
      httpMethod: 'POST', uploadType: UploadType.MULTIPART, fieldName: 'file', mimeType: media.mimeType, headers: uploadHeaders, parameters: fields,
      onProgress: ({ bytesSent, totalBytes }) => report(bytesSent, totalBytes),
    });
    onCancel(() => { void task.cancel(); deletePreview(preparationId, headers); });
    try {
      const r = await withDeadline(task.uploadAsync(), 300_000,
        'The upload took too long. Check your connection and try again.',
        () => { void task.cancel(); deletePreview(preparationId, headers); });
      status = r.status; body = r.body;
      finishTranslationRequest(diagnostic, r.status, r.headers, r.body);
    }
    finally { task.release(); }
  }
  } catch (error) { failTranslationRequest(diagnostic, error); throw error; }
  const staged = await parse<{ preview_id: string; has_video?: boolean; has_audio?: boolean }>(status, body, 'POST /api/translation/previews');
  if (!staged.preview_id) throw new Error('The server did not return a prepared file.');
  const tracks = flagsOf(staged);
  if (tracks && !tracks.has_audio) {
    deletePreview(staged.preview_id, headers);
    throw Object.assign(new Error('This video has no speech to translate'), { tracks });
  }
  return { previewId: staged.preview_id, tracks };
}

/** Starts server preparation (language detection) on a staged copy. Never starts a job. */
export async function preparePreview(staged: Staged, sel: Selection, headers: Headers, onCancel: (cancel: () => void) => void): Promise<Prepared> {
  const controller = new AbortController();
  onCancel(() => { controller.abort(); deletePreview(staged.previewId, headers); });
  let next = normalizeForTracks(sel, staged.tracks);
  const prepare = async (s: Selection) => {
    const r = await fetchTextWithDeadline(`${apiBase()}/previews/${encodeURIComponent(staged.previewId)}/prepare`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(selectionBody(s)),
      signal: controller.signal }, 120_000,
      'Please try again in a moment.', true);
    return parse<ServerQuote & { preview_id?: string }>(r.status, r.body, 'POST /api/translation/previews/:id/prepare');
  };
  let quote: ServerQuote & { preview_id?: string };
  try { quote = await prepare(next); }
  catch (e) {
    // Guard rejection on audio: normalize once and retry prepare only (never a job).
    if ((e as { status?: number }).status === 400 && AUDIO_SUBS.test((e as Error).message) && !next.audioOnly) {
      next = normalizeForTracks(sel, { has_video: false, has_audio: true });
      quote = await prepare(next);
    } else throw e;
  }
  const { preview_id: _ignored, ...rest } = quote;
  const q: ServerQuote = { ...rest, ...(flagsOf(rest) ?? staged.tracks ?? (next.audioOnly ? { has_video: false, has_audio: true } : {})) };
  return { previewId: staged.previewId, quote: q, key: selectionKey(next) };
}

/** Upload then prepare. A lost staged copy (404/410) is recovered once from the local file. */
export async function createPreview(media: MediaFile, sel: Selection, headers: Headers, onCancel: (cancel: () => void) => void,
  recoveryAllowed = true, onProgress?: (p: PrepProgress) => void): Promise<Prepared> {
  const staged = await stagePreview(media, sel.target, headers, onCancel, (pct) => onProgress?.({ phase: 'uploading', pct }));
  onProgress?.({ phase: 'checking' });
  try { return await preparePreview(staged, sel, headers, onCancel); }
  catch (e) {
    deletePreview(staged.previewId, headers);
    if (recoveryAllowed && (e as Error)?.name !== 'AbortError' && (e as { missingPreparation?: boolean }).missingPreparation === true)
      return createPreview(media, sel, headers, onCancel, false, onProgress);
    throw e;
  }
}

const selectionBody = (sel: Selection) => ({ target_lang: sel.target, source_lang: sel.source, audio_mode: sel.audioMode, original_audio_percent: sel.originalAudioPercent ?? 0,
  ...(sel.audioOnly ? {} : { add_subtitles: sel.addSubtitles, subtitles_only: !!sel.subtitlesOnly }) });

export async function requotePreview(id: string, sel: Selection, headers: Headers): Promise<Prepared> {
  const r = await fetchTextWithDeadline(`${apiBase()}/previews/${encodeURIComponent(id)}/quote`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(selectionBody(sel)),
  }, 30_000, 'Please try again in a moment.', true);
  const quote = await parse<ServerQuote & { preview_id?: string }>(r.status, r.body, 'POST /api/translation/previews/:id/quote');
  const { preview_id: _ignored, ...rest } = quote;
  return { previewId: id, quote: rest, key: selectionKey(sel) };
}

export function deletePreview(id: string, headers: Headers): void {
  try { void fetchTextWithDeadline(`${apiBase()}/previews/${encodeURIComponent(id)}`, { method: 'DELETE', headers }).catch(() => {}); } catch { /* best effort */ }
}

export async function heartbeatPreview(id: string, headers: Headers) {
  const r = await fetchTextWithDeadline(`${apiBase()}/previews/${encodeURIComponent(id)}/heartbeat`, {method:'POST',headers});
  return parse<{expires_at:number}>(r.status,r.body);
}

/** Only a confirmed missing preparation permits re-upload. Never replay an ambiguous job start. */
export async function recoverPreview(prior: Prepared, media: MediaFile, sel: Selection, headers: Headers,
  onCancel: (cancel: () => void) => void): Promise<Prepared> {
  if (prior.quote.preparation_complete === false) {
    const controller = new AbortController();
    onCancel(() => { controller.abort(); deletePreview(prior.previewId, headers); });
    const r = await fetchTextWithDeadline(`${apiBase()}/previews/${encodeURIComponent(prior.previewId)}/prepare`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(selectionBody(sel)), signal: controller.signal,
    }, 120_000, 'Please try again in a moment.', true);
    if (isMissingPreparationResponse(r.status, r.body)) return createPreview(media, sel, headers, onCancel);
    const quote = await parse<ServerQuote>(r.status, r.body, 'POST /api/translation/previews/:id/prepare');
    return {previewId: prior.previewId, quote, key: selectionKey(sel)};
  }
  try {return await requotePreview(prior.previewId,sel,headers);}
  catch(error) {
    if ((error as {missingPreparation?:boolean}).missingPreparation !== true) throw error;
    return createPreview(media,sel,headers,onCancel);
  }
}

export type PendingPreparation = {preview_id:string; filename:string};
export async function pendingPreparations(headers: Headers): Promise<PendingPreparation[]> {
  const r = await fetchTextWithDeadline(`${apiBase()}/previews`, {headers});
  return (await parse<{preparations:PendingPreparation[]}>(r.status,r.body)).preparations;
}
export async function cancelPendingPreparations(headers: Headers) {
  const r = await fetchTextWithDeadline(`${apiBase()}/previews`, {method:'DELETE',headers});
  await parse<{cancelled:string[]}>(r.status,r.body);
}
