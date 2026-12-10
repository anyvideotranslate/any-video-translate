export type TranscriptLine = { start: number; text: string };

export function clock(sec: number): string {
  const t = Math.max(0, Math.round(sec)); const m = Math.floor(t / 60), x = t % 60;
  return `${m}:${String(x).padStart(2, '0')}`;
}

/** Whole transcript with timestamps, one line per entry. */
export function formatTranscript(lines: readonly TranscriptLine[]): string {
  return lines.map((l) => `${clock(l.start)}  ${l.text}`).join('\n');
}
