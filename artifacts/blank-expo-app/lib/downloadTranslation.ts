import * as Sharing from 'expo-sharing';
import { fetchWithRetry as fetch } from './resilientRequest';
import { Platform } from 'react-native';

import type { TokenGetter } from '@/lib/auth';
import { exportIdentity, type OutputFormat } from '@/lib/outputFormat';
import { mediaStoreSave } from '@/lib/mediaStoreSave';
import { nativeExportDownload } from '@/lib/nativeExportDownload';
import { freshExportAccess, exportHttpError, SERVER_UNREACHABLE } from '@/lib/exportAccess';

export function downloadName(sourceName: string, _jobId: string, language='translated', format:OutputFormat={}): string {
  return exportIdentity(sourceName,language,format).name;
}

export async function downloadTranslation(
  resultUrl: string,
  sourceName: string,
  jobId: string,
  getToken: TokenGetter,
  shouldContinue: () => boolean = () => true,
  languageName='translated',
  format:OutputFormat={},
): Promise<string> {
  const identity=exportIdentity(sourceName,languageName,format);
  const filename = identity.name;
  if (!shouldContinue()) throw new Error('Your account changed before the download could open.');

  if (Platform.OS === 'web') {
    const access = await freshExportAccess(resultUrl, getToken, shouldContinue);
    let response: Response;
    try {
      response = await fetch(access.url, { headers: access.headers, cache: 'no-store' });
    } catch {
      throw new Error(SERVER_UNREACHABLE);
    }
    if (!response.ok) {
      throw exportHttpError(response.status, await response.text());
    }
    let blob: Blob;
    try { blob = await response.blob(); } catch { throw new Error(SERVER_UNREACHABLE); }
    if (!shouldContinue()) throw new Error('Your account changed before the download could open.');
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    return 'Your browser download has started.';
  }

  if (Platform.OS !== 'android' && !(await Sharing.isAvailableAsync())) {
    throw new Error('This device cannot open a save dialog for the translated file.');
  }
  // This is a temporary local copy for the system save/share sheet; the user
  // chooses a lasting destination outside the app.
  const destination = await nativeExportDownload(resultUrl, getToken, shouldContinue, filename);
  if (!shouldContinue()) {
    if (destination.exists) destination.delete();
    throw new Error('Your account changed before the download could open.');
  }
  if (Platform.OS === 'android') return mediaStoreSave(destination.uri, filename, identity.mimeType);
  try {
    await Sharing.shareAsync(destination.uri, {
      mimeType: identity.mimeType,
      UTI: identity.uti,
      dialogTitle: 'Save translated file',
    });
  } catch {
    throw new Error('The file downloaded, but the save dialog could not open. Tap Download to try again.');
  }
  return 'Choose a destination in the save/share sheet to keep a copy. Tap Download again if you need to reopen it.';
}