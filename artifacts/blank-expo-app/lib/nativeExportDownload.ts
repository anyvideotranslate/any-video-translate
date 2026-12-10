import { Directory, File, Paths } from 'expo-file-system';
import { createDownloadResumable } from 'expo-file-system/legacy';
import type { TokenGetter } from '@/lib/auth';
import { freshExportAccess, exportHttpError, SERVER_UNREACHABLE } from '@/lib/exportAccess';
import { withDeadline } from '@/lib/requestDeadline';
import { beginTranslationRequest, finishTranslationRequest, failTranslationRequest } from '@/lib/translationDiagnostics';
import { retryRequest } from '@/lib/resilientRequest';

/** Stream to a unique ASCII temporary name; the display filename is applied at external save.
 * Avoid the opaque static downloadFileAsync failure and retain status/headers for diagnostics.
 */
async function nativeExportDownloadOnce(url: string, getToken: TokenGetter, shouldContinue: () => boolean, displayName = 'translation.mp4') {
  const access = await freshExportAccess(url, getToken, shouldContinue);
  const unique = `export-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const folder = new Directory(Paths.cache, `translation-${access.jobId}`, unique);
  folder.create({ idempotent: true, intermediates: true });
  const file = new File(folder, 'download.part');
  const diagnostic = beginTranslationRequest(access.url, 'GET');
  const headers = { ...access.headers, ...(diagnostic ? { 'X-AVT-Client-Request-ID': diagnostic.requestId } : {}) };
  const task = createDownloadResumable(access.url, file.uri, { headers });
  let received = false;
  try {
    const response = await withDeadline(task.downloadAsync(), 300_000, SERVER_UNREACHABLE, () => { void task.cancelAsync().catch(() => {}); });
    if (!response) throw new Error(SERVER_UNREACHABLE);
    finishTranslationRequest(diagnostic, response.status, response.headers);
    received = response.status >= 200 && response.status < 300;
    if (!received) {
      let body = '';
      try { if (file.exists && file.size < 8192) body = await file.text(); } catch { /* No raw error body is retained. */ }
      throw exportHttpError(response.status, body);
    }
    const contentType = Object.entries(response.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    if (/text\/html|application\/json/i.test(contentType)) throw new Error(SERVER_UNREACHABLE);
    if (!file.exists || !file.size) throw new Error('Could not write the downloaded file. Check device storage and try again.');
    if (!shouldContinue()) throw new Error('Your account changed before the file could be exported.');
    const extension = displayName.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? '.mp4';
    const stem = displayName.slice(0, -extension.length).replace(/[\u0000-\u001f\u007f/\\<>:"|?*]/g, '_');
    let name = '', bytes = 0;
    for (const character of stem) {
      const code = character.codePointAt(0)!;
      const size = code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
      if (bytes + size > 220) break;
      name += character; bytes += size;
    }
    file.move(new File(folder, `${name.replace(/[ .]+$/, '') || 'translation'}${extension}`));
    return file;
  } catch (error) {
    failTranslationRequest(diagnostic, error, received ? 'device_write' : 'native_download');
    if (file.exists) { try { file.delete(); } catch { /* Never reuse a partial file. */ } }
    const message = error instanceof Error ? error.message : '';
    if (error && typeof error === 'object' && 'retryable' in error) throw error;
    if ([SERVER_UNREACHABLE, 'Sign in again to download your file.'].includes(message) ||
        message.startsWith('This file') || message.startsWith('Your account') || message.startsWith('Could not write'))
      throw error;
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (/SPACE|DISK|FILE|DIRECTORY|PERMISSION|ACCESS|DESTINATION/i.test(code))
      throw new Error('Could not write the downloaded file. Check device storage and try again.');
    throw new Error(SERVER_UNREACHABLE);
  }
}

export async function nativeExportDownload(url: string, getToken: TokenGetter, shouldContinue: () => boolean, displayName = 'translation.mp4') {
  const result = await retryRequest(async () => {
    try {
      return { status: 200, file: await nativeExportDownloadOnce(url, getToken, shouldContinue, displayName) };
    } catch (error) {
      // Retry transport failures only; never retry account changes or device writes.
      if (error && typeof error === 'object' && 'retryable' in error) throw error;
      if (!(error instanceof Error) || error.message !== SERVER_UNREACHABLE)
        throw Object.assign(error instanceof Error ? error : new Error('Could not save the file.'), { retryable: false });
      throw error;
    }
  });
  return result.file;
}
