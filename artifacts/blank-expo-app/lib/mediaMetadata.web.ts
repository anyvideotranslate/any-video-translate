import type { MediaFile } from '@/lib/translation';
import type { MediaDetails } from './mediaMetadata.types';

/** Read local metadata without uploading, playing, or registering a translation. */
export function readMediaMetadata(media: MediaFile, signal: AbortSignal): Promise<MediaDetails> {
  const sizeBytes = media.webFile?.size || media.sizeBytes || null;
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve({ durationSeconds: null, sizeBytes, error: null });
      return;
    }
    const video = document.createElement('video');
    let objectUrl: string | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (durationSeconds: number | null, error: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve({ durationSeconds, sizeBytes, error });
    };
    const abort = () => finish(null, null);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      const duration = video.duration;
      finish(Number.isFinite(duration) && duration > 0 ? duration : null,
        Number.isFinite(duration) && duration > 0 ? null : 'Length will be checked on upload.');
    };
    video.onerror = () => finish(null, 'Could not read the length here. It will be checked on upload.');
    signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish(null, 'Length will be checked on upload.'), 12000);
    try {
      if (media.webFile) {
        objectUrl = URL.createObjectURL(media.webFile);
        video.src = objectUrl;
      } else if (/^(blob:|data:)/.test(media.uri)) {
        video.src = media.uri;
      } else {
        finish(null, 'Length will be checked on upload.');
      }
    } catch {
      finish(null, 'Could not read the length here. It will be checked on upload.');
    }
  });
}