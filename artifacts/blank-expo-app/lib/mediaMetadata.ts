import { File } from 'expo-file-system';
import { createVideoPlayer } from 'expo-video';
import type { MediaFile } from '@/lib/translation';
import type { MediaDetails } from './mediaMetadata.types';

/** Local, muted metadata reader. It never plays media or contacts translation services. */
export function readMediaMetadata(media: MediaFile, signal: AbortSignal): Promise<MediaDetails> {
  let sizeBytes: number | null = media.sizeBytes || null;
  if (!/^(file:|content:)/.test(media.uri)) {
    return Promise.resolve({ durationSeconds: null, sizeBytes, error: 'Length will be checked on upload.' });
  }
  if (!sizeBytes) {
    try {
      const size = new File(media.uri).size;
      if (typeof size === 'number' && size > 0) sizeBytes = size;
    } catch {
      // Some content providers cannot report their size before upload.
    }
  }
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve({ durationSeconds: null, sizeBytes, error: null });
      return;
    }
    let player: ReturnType<typeof createVideoPlayer> | undefined;
    let sourceSubscription: { remove: () => void } | undefined;
    let statusSubscription: { remove: () => void } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (durationSeconds: number | null, error: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      sourceSubscription?.remove();
      statusSubscription?.remove();
      try { player?.release(); } catch { /* Already released by the native runtime. */ }
      resolve({ durationSeconds, sizeBytes, error });
    };
    const abort = () => finish(null, null);
    const loaded = (duration: number) => {
      if (Number.isFinite(duration) && duration > 0) finish(duration, null);
    };
    try {
      player = createVideoPlayer(null);
      player.muted = true;
      player.volume = 0;
      sourceSubscription = player.addListener('sourceLoad', ({ duration }) => loaded(duration));
      statusSubscription = player.addListener('statusChange', ({ status }) => {
        if (status === 'error') finish(null, 'Could not read the length here. It will be checked on upload.');
        else if (status === 'readyToPlay' && player) loaded(player.duration);
      });
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => finish(null, 'Length will be checked on upload.'), 12000);
      void player.replaceAsync({ uri: media.uri }).catch(() =>
        finish(null, 'Could not read the length here. It will be checked on upload.'));
    } catch {
      finish(null, 'Could not read the length here. It will be checked on upload.');
    }
  });
}