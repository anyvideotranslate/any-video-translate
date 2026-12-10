export type Selection = { target: string; source: string; addSubtitles: boolean; audioMode: 'overlay' | 'mute'; subtitlesOnly?: boolean; originalAudioPercent?: number; audioOnly?: boolean };
export const selectionKey = (s: Selection) => `${s.target}|${s.source}|${s.addSubtitles}|${s.audioMode}|${!!s.subtitlesOnly}|${s.originalAudioPercent ?? 0}|${!!s.audioOnly}`;
/** A prepared copy may be used only while its key matches the entry's current selection. */
export const isCurrent = (p: { key: string } | undefined, s: Selection) => !!p && p.key === selectionKey(s);
/** Prepared copies are keyed by staged entry id, so one entry's id can never be used by another. */
export function preparedFor<T extends { key: string }>(map: Readonly<Record<number, T>>, entryId: number, s: Selection): T | undefined {
  const p = map[entryId];
  return isCurrent(p, s) ? p : undefined;
}

export type StagedTracks = { has_video: boolean; has_audio: boolean };
/** Audio content never carries subtitle options. Shared by createPreview and the entry normalizer so keys match. */
export function normalizeForTracks(sel: Selection, t: StagedTracks | null): Selection {
  if (!t || t.has_video || !t.has_audio) return sel;
  const pct = sel.subtitlesOnly ? 0 : sel.originalAudioPercent ?? 0;
  return { ...sel, audioOnly: true, subtitlesOnly: false, addSubtitles: false, originalAudioPercent: pct, audioMode: pct > 0 ? 'overlay' : 'mute' };
}
