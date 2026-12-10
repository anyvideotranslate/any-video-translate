import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import type { ProgressSnapshot } from '@workspace/api-client-react/translation-progress';

// Same safety ceiling as the website; the server enforces duration by identity.
export const MAX_FILE_BYTES = 500 * 1024 * 1024;
export const MAX_FILE_MB = 500;
export const POLL_INTERVAL_MS = 2000;
export const LANGUAGE_STORAGE_KEY = 'any-video-translate.target-language';
export const AUDIO_MODE_STORAGE_KEY = 'any-video-translate.original-audio';
export const DEFAULT_LANGUAGE = 'en-IN';
export type AudioMode = 'overlay' | 'mute';
export const DEFAULT_AUDIO_MODE: AudioMode = 'mute';

export type MediaFile = {
  uri: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  webFile?: Blob;
};

export type JobStatus = ProgressSnapshot & {
  audio_only?: boolean;
  output_extension?: string;
  output_mime?: string;
  download_name?: string;
  queue_notice?: string | null;
  job_id: string;
  // Returned by GET /api/translation/jobs/:id (same payload the website reads); proxied unchanged.
  transcript: { start: number; end?: number; text: string; original?: string }[];
  stage: string;
  progress: number;
  queue_position?: number | null;
  expires_at?: number | null;
  error?: string | null;
  billing_released?: boolean | null;
  billing_checked?: boolean | null;
  billing_refunded?: boolean | null;
  confirmed_multiplier?: number | null;
  media_available?: boolean | null;
  consumed_minutes?: number | null;
  partial?: boolean;
  stop_requested?: boolean;
  minutes?: number;
  duration_sec?: number;
  support_reference?: string | null;
  voice_provider?: string | null;
  add_subtitles?: boolean;
  subtitles_only?: boolean;
  subtitle_language?: string | null;
  detected_language?: string | null;
  correction_used?: boolean;
  source_lang?: string | null;
  subtitle_position?: 'bottom' | 'middle' | null;
  subtitle_size?: 'small' | 'medium' | 'large' | null;
};

export type TranslationScreen =
  | { step: 'home' }
  | { step: 'stopping'; media: MediaFile; failed?: boolean }
  | { step: 'uploading'; media: MediaFile }
  | { step: 'progress'; media: MediaFile; jobId: string; status: JobStatus | null }
  | { step: 'failed'; media: MediaFile; jobId: string; status: JobStatus }
  | { step: 'result'; media: MediaFile; jobId: string; expiresAt: number | null; status?: JobStatus | null };

export function apiBase(): string {
  // USB-only test build: adb reverse connects Android loopback to the host PC.
  // Never enable this in normal builds; the PC relay is intentionally local.
  if (Platform.OS === 'android' && process.env.EXPO_PUBLIC_LOCAL_API_TEST === '1') {
    return 'http://127.0.0.1:8787/api/translation';
  }
  const override = process.env.EXPO_PUBLIC_TRANSLATION_API_BASE?.trim();
  if (override) return override.replace(/\/+$/, '');
  // Replit routes the API at this path on the Expo web preview's own origin.
  // A cross-origin upload from the Expo preview host can fail after preflight
  // even when the same endpoint is reachable from native devices.
  if (Platform.OS === 'web') return '/api/translation';
  if (__DEV__) {
    const domain = process.env.EXPO_PUBLIC_DOMAIN?.trim();
    if (!domain) {
      throw new Error('Translation API is not configured. Set EXPO_PUBLIC_DOMAIN or EXPO_PUBLIC_TRANSLATION_API_BASE.');
    }
    return `https://${domain}/api/translation`;
  }
  throw new Error('Translation API is not configured. Set EXPO_PUBLIC_TRANSLATION_API_BASE before building the app.');
}

export function fileNameFromUri(uri: string, fallback: string): string {
  try {
    const last = decodeURIComponent(uri.split(/[/?#]/).filter(Boolean).at(-1) ?? '');
    return last.includes('.') ? last : fallback;
  } catch {
    return fallback;
  }
}

export function mediaTypeFrom(mimeType: string, name: string): 'audio' | 'video' | null {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (['mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac', 'amr', '3gp'].includes(extension ?? '')) return 'audio';
  if (['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', '3gpp', 'mpeg', 'mpg'].includes(extension ?? '')) return 'video';
  return null;
}

export { messageFromResponse } from './translationErrors';
import { messageFromResponse } from './translationErrors';

/**
 * Inspect a content provider before upload. SDK 57 ContentProviderFile queries
 * OpenableColumns.SIZE and can stream-count the source if the provider omits it.
 */
export function getProviderFileSize(uri: string): number {
  try {
    return new File(uri).size;
  } catch {
    return 0;
  }
}

export type FeedbackRating = 'good' | 'needs_work';
export type FeedbackReason = 'wrong_words' | 'voice_sounds_off' | 'wrong_language' | 'out_of_sync' | 'other';
export type FeedbackBody = { rating: FeedbackRating; reason?: FeedbackReason; comment?: string };

export async function postJobRating(
  jobId: string,
  body: FeedbackBody,
  headers: Record<string, string>,
): Promise<{ saved: true; feedback: { rating: FeedbackRating; reason: FeedbackReason | null; comment: string | null } }> {
  const response = await fetch(`${apiBase()}/jobs/${encodeURIComponent(jobId)}/rating`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.saved) throw new Error(messageFromResponse(JSON.stringify(json ?? {})) ?? 'Could not save your feedback. Try again.');
  return json;
}
