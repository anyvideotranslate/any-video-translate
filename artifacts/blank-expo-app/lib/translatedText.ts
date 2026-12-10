/** Plain translated dialogue (mirror of services/translation-worker/translated_text.py).
 * One sentence per line, punctuation kept, no timestamps; speaker changes break paragraphs. Pure. */
export type TranscriptRow = { text?: unknown; speaker?: unknown; speaker_id?: unknown };

const END = /(?:[.!?]+[”’"'»)\]]*(?:\s+|$)|[。！？।॥؟።။]+[”’"'»)\]]*\s*)/gu;
const ABBREVIATION = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)\.$/i;
const CJK_END = /[\u3040-\u30ff\u3400-\u9fff]$/u;
const CJK_START = /^[\u3040-\u30ff\u3400-\u9fff]/u;

export function translatedText(transcript: readonly TranscriptRow[] | null | undefined): string {
  const paragraphs: string[] = [];
  let pending = '';
  let speaker: unknown = null;
  for (const row of transcript ?? []) {
    if (!row || typeof row !== 'object') continue;
    const text = String(row.text ?? '').split(/\s+/u).filter(Boolean).join(' ');
    if (!text) continue;
    const current = row.speaker !== undefined ? row.speaker : row.speaker_id;
    if (pending && current != null && speaker != null && current !== speaker) { paragraphs.push(pending); pending = ''; }
    const sep = pending && CJK_END.test(pending) && CJK_START.test(text) ? '' : ' ';
    pending = (pending + sep + text).trim();
    speaker = current ?? null;
  }
  if (pending) paragraphs.push(pending);
  const sentences: string[] = [];
  for (const p of paragraphs) {
    let start = 0;
    for (const m of p.matchAll(END)) {
      const end = (m.index ?? 0) + m[0].length;
      const candidate = p.slice(start, end).trim();
      if (ABBREVIATION.test(candidate) || /\b[A-Z]\.$/.test(candidate)) continue;
      sentences.push(candidate);
      start = end;
    }
    const tail = p.slice(start).trim();
    if (tail) sentences.push(tail);
  }
  return sentences.join('\n') + (sentences.length ? '\n' : '');
}

/** Only a plain 404 from the /text route enables the transcript fallback; never 401/403/410 or other errors. */
export function isTextUnavailable(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { status?: unknown }).status === 404;
}
