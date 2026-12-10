import * as Sharing from 'expo-sharing';
import { fetchWithRetry as fetch } from './resilientRequest';
import { Platform } from 'react-native';

import type { TokenGetter } from '@/lib/auth';
import { captionExportFile, type CaptionKind } from '@/lib/captions';
import { apiBase } from '@/lib/translation';
import { mediaStoreSave } from '@/lib/mediaStoreSave';
import { nativeExportDownload } from '@/lib/nativeExportDownload';
import { File, Directory, Paths } from 'expo-file-system';
import { freshExportAccess, exportHttpError, SERVER_UNREACHABLE } from '@/lib/exportAccess';
import { isTextUnavailable, translatedText, type TranscriptRow } from '@/lib/translatedText';

const ACCOUNT_CHANGED = 'Your account changed before the file could be exported.';
/** Re-resolves owned, completed, unexpired metadata (same checks as every export) and builds UTF-8 text. */
export async function transcriptTextFallback(textUrl: string, getToken: TokenGetter, shouldContinue: () => boolean): Promise<string> {
  const access = await freshExportAccess(textUrl, getToken, shouldContinue);
  if (!shouldContinue()) throw new Error(ACCOUNT_CHANGED);
  const text = translatedText((access.transcript ?? []) as TranscriptRow[]);
  if (!text.trim()) throw new Error('No translated text is available for this translation.');
  return text;
}

/** MP4, SRT or UTF-8 text. A dismissed sheet is never reported as saved. */
async function exportCaptionFileOnce(kind: CaptionKind, jobId: string, sourceName: string, getToken: TokenGetter, shouldContinue: () => boolean): Promise<string> {
  const f = captionExportFile(sourceName, jobId, kind);
  const url = `${apiBase()}/jobs/${encodeURIComponent(jobId)}/${f.path}`;
  if (!shouldContinue()) throw new Error('Your account changed before the file could be exported.');
  if (Platform.OS === 'web') {
    const access = await freshExportAccess(url, getToken, shouldContinue);
    const r = await fetch(access.url, { headers: access.headers, cache: 'no-store' }).catch(() => { throw new Error(SERVER_UNREACHABLE); });
    let bytes: Blob;
    if (!r.ok) {
      const err = exportHttpError(r.status, await r.text());
      if (kind !== 'text' || !isTextUnavailable(err)) throw err;
      bytes = new Blob([await transcriptTextFallback(url, getToken, shouldContinue)], { type: f.mime });
    } else {
      try { bytes = await r.blob(); } catch { throw new Error(SERVER_UNREACHABLE); }
    }
    if (!shouldContinue()) throw new Error('Your account changed before the file could be exported.');
    const blob = new Blob([bytes], { type: f.mime });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
    return 'Your browser download has started.';
  }
  if (Platform.OS !== 'android' && !(await Sharing.isAvailableAsync())) throw new Error('This device cannot open a save dialog for this file.');
  let dest: File;
  try {
    dest = await nativeExportDownload(url, getToken, shouldContinue, f.name);
  } catch (error) {
    if (kind !== 'text' || !isTextUnavailable(error)) throw error;
    const text = await transcriptTextFallback(url, getToken, shouldContinue);
    const folder = new Directory(Paths.cache, `translation-${jobId}`, `text-${Date.now()}`);
    folder.create({ idempotent: true, intermediates: true });
    dest = new File(folder, f.name.replace(/[\u0000-\u001f\u007f/\\<>:"|?*]/g, '_'));
    try { dest.create({ overwrite: true }); dest.write(text); } catch { throw new Error('Could not write the text file. Check device storage and try again.'); }
  }
  if (!shouldContinue()) { if (dest.exists) dest.delete(); throw new Error('Your account changed before the file could be exported.'); }
  if (Platform.OS === 'android') return mediaStoreSave(dest.uri, f.name, f.mime);
   try { await Sharing.shareAsync(dest.uri, { mimeType: f.mime, UTI: f.uti, dialogTitle: kind === 'download' ? 'Save video with subtitles' : kind === 'text' ? 'Save translated text' : 'Save subtitles' }); }
  catch { throw new Error('The file downloaded, but the save dialog could not open. Try again.'); }
  return 'Choose a destination in the save/share sheet to keep a copy. Nothing is kept unless you pick one.';
}

export async function exportCaptionFile(kind: CaptionKind, jobId: string, sourceName: string, getToken: TokenGetter, shouldContinue: () => boolean): Promise<string> {
  try {
    return await exportCaptionFileOnce(kind, jobId, sourceName, getToken, shouldContinue);
  } catch (error) {
    const action = kind === 'text' ? 'text file' : kind === 'subtitles' ? 'subtitle file' : 'video with subtitles';
    const message = error instanceof Error ? error.message : 'Please try again.';
    throw new Error(`Couldn't download the ${action}. ${message}`);
  }
}
