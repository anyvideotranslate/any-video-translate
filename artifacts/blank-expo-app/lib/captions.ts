export type Cue = { start: number; end: number; lines: string[] };

function stamp(t: string): number | null {
  const m = t.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

/** Parse WebVTT into timed cues, capped at two display lines. Tolerates BOM, CRLF, ids, settings and NOTE/STYLE blocks. */
export function parseVtt(text: string): Cue[] {
  const blocks = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const rows = block.split('\n').filter((r) => r.length > 0);
    if (!rows.length || /^(WEBVTT|NOTE|STYLE|REGION)/.test(rows[0])) continue;
    const at = rows.findIndex((r) => r.includes('-->'));
    if (at < 0) continue;
    const [a, rest] = rows[at].split('-->');
    const start = stamp(a), end = stamp((rest ?? '').trim().split(/\s+/)[0] ?? '');
    if (start === null || end === null || end <= start) continue;
    const lines = rows.slice(at + 1).map((r) => r.replace(/<[^>]+>/g, '').trim()).filter(Boolean).slice(0, 2);
    if (lines.length) cues.push({ start, end, lines });
  }
  return cues.sort((x, y) => x.start - y.start);
}

/** Cue visible at time t (seconds): start inclusive, end exclusive. */
export function activeCue(cues: readonly Cue[], t: number): Cue | null {
  let lo = 0, hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, c = cues[mid];
    if (t < c.start) hi = mid - 1;
    else if (t >= c.end) lo = mid + 1;
    else return c;
  }
  return null;
}

export type CaptionKind = 'download' | 'subtitles' | 'text';
export function captionExportFile(sourceName: string, jobId: string, kind: CaptionKind): { name: string; mime: string; uti: string; path: string } {
  const stem = sourceName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'video';
  const tag = jobId.slice(0, 8);
  return kind === 'download'
    ? { name: `${stem}-subtitled-${tag}.mp4`, mime: 'video/mp4', uti: 'public.mpeg-4', path: 'download' }
    : kind === 'text' ? { name: `${stem}-${tag}.txt`, mime: 'text/plain', uti: 'public.plain-text', path: 'text' }
    : { name: `${stem}-${tag}.srt`, mime: 'application/x-subrip', uti: 'public.text', path: 'subtitles' };
}

/** Captions default ON for any job with add_subtitles or subtitles_only; an explicit user choice wins. */
export function captionsVisible(meta: { add_subtitles?: boolean; subtitles_only?: boolean } | null, userChoice: boolean | null): boolean {
  if (!meta || !(meta.add_subtitles || meta.subtitles_only)) return false;
  return userChoice ?? true;
}
