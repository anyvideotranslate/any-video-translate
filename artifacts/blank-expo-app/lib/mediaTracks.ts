/** Content-based track probing. Decides audio-only vs video from the tracks inside the file, not the extension.
 * ISO-BMFF / QuickTime (mp4, mov, m4a, 3gp): reads moov/trak/mdia/hdlr handler types with small random-access reads.
 * Pure audio containers (mp3, wav, aac, flac, ogg/opus, amr, aiff) are identified by their magic bytes; they cannot carry a video track.
 * Anything else returns "unknown": the server's staged-upload response (has_video/has_audio) is authoritative and overrides this.
 * Limitation: this does not decode audio, so it cannot tell a silent audio track from speech.
 */
export type Tracks = { hasVideo: boolean; hasAudio: boolean; source: "tracks" | "container" | "server" };
export type ByteReader = { size: number; read: (offset: number, length: number) => Promise<Uint8Array> };

const str = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...Array.from(b.subarray(at, at + n)));
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];

async function children(r: ByteReader, start: number, end: number, visit: (type: string, s: number, e: number) => Promise<boolean | void>) {
  let off = start;
  for (let i = 0; off + 8 <= end && i < 10000; i++) {
    const h = await r.read(off, Math.min(16, end - off));
    if (h.length < 8) return;
    let size = u32(h, 0); let hdr = 8;
    const type = str(h, 4, 4);
    if (size === 1) {
      if (h.length < 16) return;
      size = u32(h, 8) * 4294967296 + u32(h, 12); hdr = 16;
    } else if (size === 0) size = end - off;
    if (size < hdr || off + size > end) return;
    if (await visit(type, off + hdr, off + size)) return;
    off += size;
  }
}

/** Returns null when the file is not ISO-BMFF or has no readable moov. */
export async function isoTracks(r: ByteReader): Promise<Tracks | null> {
  const head = await r.read(0, Math.min(12, r.size));
  if (head.length < 8 || !["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(str(head, 4, 4))) return null;
  let moov: [number, number] | null = null;
  await children(r, 0, r.size, async (t, s, e) => { if (t === "moov") { moov = [s, e]; return true; } return false; });
  if (!moov) return null;
  let hasVideo = false, hasAudio = false, sawTrack = false;
  const [ms, me] = moov as [number, number];
  await children(r, ms, me, async (t, s, e) => {
    if (t !== "trak") return false;
    await children(r, s, e, async (t2, s2, e2) => {
      if (t2 !== "mdia") return false;
      await children(r, s2, e2, async (t3, s3) => {
        if (t3 !== "hdlr") return false;
        const b = await r.read(s3, 12);
        if (b.length < 12) return true;
        sawTrack = true;
        const handler = str(b, 8, 4);
        if (handler === "vide") hasVideo = true;
        if (handler === "soun") hasAudio = true;
        return true;
      });
      return true;
    });
    return false;
  });
  return sawTrack ? { hasVideo, hasAudio, source: "tracks" } : null;
}

/** Magic-byte check for audio-only containers. */
export function audioContainer(b: Uint8Array): boolean {
  if (b.length < 4) return false;
  const s4 = str(b, 0, 4);
  if (str(b, 0, 3) === "ID3") return true; // mp3 with ID3 tag
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return true; // MPEG audio / ADTS AAC frame sync
  if (s4 === "RIFF" && b.length >= 12 && str(b, 8, 4) === "WAVE") return true;
  if (s4 === "fLaC") return true;
  if (s4 === "FORM" && b.length >= 12 && /^AIF[FC]$/.test(str(b, 8, 4))) return true;
  if (str(b, 0, 5) === "#!AMR") return true;
  if (s4 === "OggS") {
    // Ogg can carry Theora video; only claim audio when the first stream is Opus/Vorbis/FLAC.
    const tail = str(b, 28, 8);
    return /^OpusHead/.test(tail) || tail.slice(1, 7) === "vorbis" || tail.slice(1, 5) === "FLAC";
  }
  return false;
}

export async function probeTracks(r: ByteReader): Promise<Tracks | null> {
  if (r.size < 8) return null;
  try {
    const iso = await isoTracks(r);
    if (iso) return iso;
    const head = await r.read(0, Math.min(64, r.size));
    if (audioContainer(head)) return { hasVideo: false, hasAudio: true, source: "container" };
  } catch { /* unreadable: unknown */ }
  return null;
}

export const blobReader = (b: Blob): ByteReader => ({ size: b.size, read: async (o, n) => new Uint8Array(await b.slice(o, o + n).arrayBuffer()) });

/** Server flags win over local detection when present. */
export function mergeTracks(local: Tracks | null, server?: { has_video?: unknown; has_audio?: unknown } | null): Tracks | null {
  if (server && typeof server.has_video === "boolean" && typeof server.has_audio === "boolean") return { hasVideo: server.has_video, hasAudio: server.has_audio, source: "server" };
  return local;
}

export const AUDIO_NOTE = "Audio file: subtitles aren\u2019t available.";
export const NO_SPEECH = "This video has no speech to translate";

/** Native/web reader for a picked Expo file. Returns null when the platform cannot random-access the file. */
export async function probeMediaFile(media: { uri: string; webFile?: Blob }): Promise<Tracks | null> {
  if (media.webFile) return probeTracks(blobReader(media.webFile));
  try {
    const { File } = await import('expo-file-system');
    const f = new File(media.uri);
    const h = f.open();
    try {
      const size = h.size ?? f.size ?? 0;
      return await probeTracks({ size, read: async (o, n) => { h.offset = o; return h.readBytes(Math.max(0, Math.min(n, size - o))); } });
    } finally { h.close(); }
  } catch { return null; }
}
