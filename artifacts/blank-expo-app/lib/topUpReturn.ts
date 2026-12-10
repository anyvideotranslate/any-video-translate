import type { QueueEntry } from '@/components/TranslationQueueItem';

/** Only the user-selected local draft crosses guest sign-in, never job/billing state. */
export function purchaseDrafts(entries: readonly QueueEntry[]): Omit<QueueEntry, 'id'>[] {
  return entries.filter(e => !e.ready && !e.jobId).map(e => ({
    media: e.media, languageCode: e.languageCode, sourceLanguage: e.sourceLanguage,
    audioMode: e.audioMode, audioOnly: e.audioOnly, addSubtitles: e.addSubtitles,
    subtitlesOnly: e.subtitlesOnly, originalAudioPercent: e.originalAudioPercent,
    ready: false,
  }));
}
