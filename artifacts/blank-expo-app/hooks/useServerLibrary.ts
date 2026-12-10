import { useEffect } from 'react';
import { fetchWithRetry as fetch } from '@/lib/resilientRequest';
import { Platform } from 'react-native';
import { apiBase } from '@/lib/translation';
import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import type { QueueEntry } from '@/components/TranslationQueueItem';

export function serverLibraryEntries(data: unknown): QueueEntry[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as { jobs?: unknown }).jobs)) throw new Error('Your Library response was unreadable.');
  return (data as { jobs: Record<string, unknown>[] }).jobs.flatMap(job => {
    if (!job || typeof job.job_id !== 'string' || !/^[a-f0-9]{32}$/.test(job.job_id) ||
        typeof job.filename !== 'string' || typeof job.target_lang !== 'string') return [];
    return [{
      id: Number.parseInt(job.job_id.slice(0, 12), 16),
      jobId: job.job_id,
      media: { uri: '', name: job.filename, mimeType: job.audio_only ? 'audio/mpeg' : 'video/mp4', sizeBytes: 0 },
      languageCode: job.target_lang, sourceLanguage: typeof job.source_lang === 'string' ? job.source_lang : 'auto',
      audioMode: job.audio_mode === 'mute' ? 'mute' as const : 'overlay' as const,
      addSubtitles: job.add_subtitles === true, subtitlesOnly: job.subtitles_only === true,
      audioOnly: job.audio_only === true, ready: true,
    }];
  });
}

export function useServerLibrary(ownerKey: string | null, enabled: boolean, refresh: string,
  getToken: TokenGetter, onEntries: (owner: string, entries: QueueEntry[]) => void) {
  useEffect(() => {
    if (Platform.OS !== 'android' || !ownerKey || !enabled) return;
    let active = true;
    void (async () => {
      const response = await fetch(`${apiBase()}/jobs`, {
        headers: await bearerHeaders(getToken), signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return; // Preserve local Library if the server is older or temporarily unavailable.
      const entries = serverLibraryEntries(await response.json());
      if (active) onEntries(ownerKey, entries);
    })().catch(() => { /* Local items remain usable; no fabricated empty Library. */ });
    return () => { active = false; };
  }, [ownerKey, enabled, refresh, getToken, onEntries]);
}
