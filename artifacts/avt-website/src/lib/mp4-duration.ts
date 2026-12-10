/** Read ISO-BMFF/QuickTime duration without decoding proprietary video codecs.
 * Small random-access reads skip mdat; a 500 MB movie is never loaded into RAM.
 * The server still probes and validates the real file before reserving credits.
 */
export async function mp4Duration(file: Blob): Promise<number> {
  async function boxes(start: number, end: number, wanted: string) {
    let offset = start;
    for (let count = 0; offset + 8 <= end && count < 10000; count++) {
      const head = new DataView(await file.slice(offset, Math.min(offset + 16, end)).arrayBuffer());
      let size = head.getUint32(0);
      const type = String.fromCharCode(...[4, 5, 6, 7].map(i => head.getUint8(i)));
      let header = 8;
      if (size === 1) {
        if (head.byteLength < 16) break;
        const bigSize = head.getBigUint64(8);
        if (bigSize > BigInt(Number.MAX_SAFE_INTEGER)) break;
        size = Number(bigSize); header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end) break;
      if (type === wanted) return { start: offset + header, end: offset + size };
      offset += size;
    }
    throw new Error("Movie timing information is missing");
  }
  const movie = await boxes(0, file.size, "moov");
  const timing = await boxes(movie.start, movie.end, "mvhd");
  const data = new DataView(await file.slice(timing.start, Math.min(timing.start + 32, timing.end)).arrayBuffer());
  if (data.byteLength < 20) throw new Error("Invalid movie timing");
  const version = data.getUint8(0);
  let scale: number, ticks: number;
  if (version === 1 && data.byteLength >= 32) {
    scale = data.getUint32(20);
    const duration = data.getBigUint64(24);
    if (duration > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid movie duration");
    ticks = Number(duration);
  } else if (version === 0) {
    scale = data.getUint32(12); ticks = data.getUint32(16);
  } else throw new Error("Unsupported movie timing version");
  const duration = ticks / scale;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Invalid movie duration");
  return duration;
}
