import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useRef } from 'react';
import type { SharePayload } from 'expo-sharing';

type NativeSharePayload = SharePayload & { displayName?: string };

export type IncomingShare = {
  uri: string;
  mimeType: string;
  name: string;
};

type Props = {
  onIncoming: (share: IncomingShare) => void;
  onNotice: (notice: string | null) => void;
  onReady?: () => void;
};

const MIME_EXTENSIONS: Record<string, string> = {
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
};

const EXTENSION_MIMES: Record<string, string> = {
  aac: 'audio/aac',
  avi: 'video/x-msvideo',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  webm: 'video/webm',
};

function decodedLastPathSegment(uri: string): string {
  const segment = uri.split(/[/?#]/).filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function mediaKind(payload: NativeSharePayload): 'audio' | 'video' | null {
  if (payload.shareType === 'audio' || payload.shareType === 'video') return payload.shareType;
  const mime = payload.mimeType?.toLowerCase() ?? '';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  return null;
}

function mimeForPayload(payload: NativeSharePayload, kind: 'audio' | 'video'): string {
  const suppliedMime = payload.mimeType?.toLowerCase() ?? '';
  if (suppliedMime.startsWith(`${kind}/`) && !suppliedMime.endsWith('/*')) return suppliedMime;
  const candidate = payload.displayName || decodedLastPathSegment(payload.value);
  const extension = candidate.split('.').at(-1)?.toLowerCase();
  const inferred = extension ? EXTENSION_MIMES[extension] : undefined;
  return inferred?.startsWith(`${kind}/`) ? inferred : kind === 'audio' ? 'audio/mp4' : 'video/mp4';
}

function nameFromPayload(payload: NativeSharePayload, kind: 'audio' | 'video', mimeType: string): string {
  const candidate = (payload.displayName || decodedLastPathSegment(payload.value))
    .split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255) ?? '';
  const knownExtension = MIME_EXTENSIONS[mimeType];
  if (candidate && candidate.includes('.') && !candidate.match(/^\d+\.[^.]+$/)) {
    return candidate;
  }
  const mimeExtension = mimeType.split('/')[1]?.replace(/\*.*$/, '');
  const extension = knownExtension ??
    (mimeExtension && mimeExtension !== 'octet-stream' ? mimeExtension : kind === 'audio' ? 'm4a' : 'mp4');
  const base = candidate && !/^\d+$/.test(candidate) ? candidate : `shared-${kind}`;
  return `${base}.${extension}`;
}

function getMediaShare(payloads: NativeSharePayload[]): IncomingShare | { error: string } | null {
  if (payloads.length === 0) return null;
  if (payloads.length !== 1) {
    return { error: 'Only one audio or video file can be translated at a time.' };
  }

  const payload = payloads[0];
  const kind = mediaKind(payload);
  if (!kind || !/^(content|file):\/\//i.test(payload.value)) {
    return { error: 'Unsupported share. Send one audio or video file to Any Video Translate.' };
  }
  const mimeType = mimeForPayload(payload, kind);
  return { uri: payload.value, mimeType, name: nameFromPayload(payload, kind, mimeType) };
}

type Delivery = { id: string; payloads: NativeSharePayload[] };
type Drain = { deliveries: Delivery[]; dropped: number };
type ShareDelivery = {
  drain(): Drain;
  addListener(event: 'shareReceived', listener: () => void): { remove(): void };
};

const deliveryModule = requireOptionalNativeModule<ShareDelivery>('ShareDelivery');

/** Drain each native delivery once; never use the URI as a deduplication key. */
export function IncomingShareController({ onIncoming, onNotice, onReady }: Props) {
  const queue = useRef<Promise<void>>(Promise.resolve());
  const onIncomingRef = useRef(onIncoming);
  const onNoticeRef = useRef(onNotice);
  const onReadyRef = useRef(onReady);
  onIncomingRef.current = onIncoming;
  onNoticeRef.current = onNotice;
  onReadyRef.current = onReady;

  const enqueueDrain = useCallback(() => {
    queue.current = queue.current
      .then(() => {
        if (!deliveryModule) {
          onNoticeRef.current('Share To needs a new Android build with the share delivery module.');
          return;
        }
        const { deliveries, dropped } = deliveryModule.drain();
        for (const { payloads } of deliveries) {
          const incoming = getMediaShare(payloads);
          if (!incoming) {
            onNoticeRef.current('Unsupported share. Send one audio or video file to Any Video Translate.');
          } else if ('error' in incoming) {
            onNoticeRef.current(incoming.error);
          } else {
            onNoticeRef.current(null);
            onIncomingRef.current(incoming);
          }
        }
        if (dropped > 0) {
          onNoticeRef.current(`${dropped} shared file(s) arrived too quickly. Please share them again.`);
        }
      })
      .catch(() => {
        onNoticeRef.current("Couldn't consume the incoming share. Try sharing it again.");
      })
      .finally(() => onReadyRef.current?.());
  }, []);

  useEffect(() => {
    // Subscribe before draining so no arrival can fall between the initial
    // snapshot and registration. Repeated notifications are harmless.
    const subscription = deliveryModule?.addListener('shareReceived', enqueueDrain);
    enqueueDrain();
    return () => subscription?.remove();
  }, [enqueueDrain]);

  return null;
}