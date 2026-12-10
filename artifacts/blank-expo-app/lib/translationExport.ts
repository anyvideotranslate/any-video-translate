import { Directory, File as NativeFile } from 'expo-file-system';
import { fetchWithRetry as fetch } from './resilientRequest';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import type { TokenGetter } from '@/lib/auth';
import { downloadName, downloadTranslation } from '@/lib/downloadTranslation';
import { exportIdentity, type OutputFormat } from '@/lib/outputFormat';
import { mediaStoreSave } from '@/lib/mediaStoreSave';
import { nativeExportDownload } from '@/lib/nativeExportDownload';
import { freshExportAccess, exportHttpError, SERVER_UNREACHABLE } from '@/lib/exportAccess';

type ExportRequest = {
  resultUrl: string;
  sourceName: string;
  languageName?: string;
  format?: OutputFormat;
  jobId: string;
  getToken: TokenGetter;
  shouldContinue: () => boolean;
  webBlob?: Blob;
  onWebBlobReady?: (blob: Blob) => void;
};

function checkOwner(request: ExportRequest) {
  if (!request.shouldContinue()) throw new Error('Your account changed before the file could be exported.');
}

function isCancelled(error: unknown) {
  const e = error as { code?: string; name?: string };
  return e?.name === 'AbortError' || e?.code === 'ERR_PICKER_CANCELLED';
}

async function freshNativeFile(request: ExportRequest): Promise<NativeFile> {
  checkOwner(request);
  return nativeExportDownload(request.resultUrl, request.getToken, request.shouldContinue,
    downloadName(request.sourceName, request.jobId, request.languageName, request.format));
}

export async function saveTranslatedFile(request: ExportRequest): Promise<string> {
  if (Platform.OS === 'web') {
    return downloadTranslation(request.resultUrl, request.sourceName, request.jobId, request.getToken, request.shouldContinue,request.languageName,request.format);
  }
  checkOwner(request);
  if (Platform.OS === 'android') {
    const file = await freshNativeFile(request);
    checkOwner(request);
    const identity = exportIdentity(request.sourceName, request.languageName ?? 'translated', request.format);
    return mediaStoreSave(file.uri, identity.name, identity.mimeType);
  }
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch (error) {
    if (isCancelled(error)) return 'Save cancelled. Your translation is still available until it expires.';
    throw new Error('Could not open a destination folder. Try Save again.');
  }
  checkOwner(request);
  const file = await freshNativeFile(request);
  checkOwner(request);
  try {
    // Copy to the user-selected external folder, not the app-private cache.
    // Never overwrite an existing file.
    await file.copy(folder, { overwrite: false });
  } catch {
    throw new Error('Could not save to that folder. Check access and free space, or choose another folder if the file already exists.');
  }
  return `Saved ${downloadName(request.sourceName, request.jobId,request.languageName,request.format)} to your selected folder.`;
}

export async function shareTranslatedFile(request: ExportRequest): Promise<string> {
  if (Platform.OS === 'web') {
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
      throw new Error('File sharing is not supported in this browser. Use Save to download the file, then share it from your device.');
    }
    const access = await freshExportAccess(request.resultUrl, request.getToken, request.shouldContinue);
    checkOwner(request);
    let blob = request.webBlob;
    if (!blob) {
      let response: Response;
      try {
        response = await fetch(access.url, { headers: access.headers, cache: 'no-store' });
      } catch {
        throw new Error(SERVER_UNREACHABLE);
      }
      if (!response.ok) throw exportHttpError(response.status, await response.text());
      try { blob = await response.blob(); } catch { throw new Error(SERVER_UNREACHABLE); }
    }
    checkOwner(request);
    request.onWebBlobReady?.(blob);
    const identity=exportIdentity(request.sourceName,request.languageName??'translated',request.format);
    const file = new globalThis.File([blob], identity.name, { type: identity.mimeType });
    if (!navigator.canShare({ files: [file] })) {
      throw new Error('File sharing is not supported here. Use Save, then share the downloaded file from your device.');
    }
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (isCancelled(error)) return 'Share cancelled. Your translation is still available until it expires.';
      throw new Error('Could not open sharing. Try Share again, or use Save and share the downloaded file.');
    }
    return 'The file was handed to your selected sharing destination.';
  }
  if (!(await Sharing.isAvailableAsync())) throw new Error('This device cannot open a sharing sheet.');
  checkOwner(request);
  const file = await freshNativeFile(request);
  checkOwner(request);
  try {
    const identity=exportIdentity(request.sourceName,request.languageName??'translated',request.format);
    await Sharing.shareAsync(file.uri, { mimeType: identity.mimeType, UTI: identity.uti, dialogTitle: 'Share translated file' });
  } catch (error) {
    if (isCancelled(error)) return 'Share cancelled. Your translation is still available until it expires.';
    throw new Error('The file downloaded, but sharing could not open. Tap Share to try again.');
  }
  // A closed native sheet is not proof of sending or saving.
  return 'The sharing sheet was opened. Choose an app or recipient to send the file; tap Share again if needed.';
}