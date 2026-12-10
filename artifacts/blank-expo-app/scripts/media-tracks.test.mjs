import test from "node:test";
import assert from "node:assert/strict";
import { probeTracks, mergeTracks } from "../lib/mediaTracks.ts";

const box = (type, ...kids) => {
  const body = kids.reduce((n, k) => n + k.length, 0);
  const out = new Uint8Array(8 + body); new DataView(out.buffer).setUint32(0, 8 + body);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  let o = 8; for (const k of kids) { out.set(k, o); o += k.length; } return out;
};
const raw = (s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
const hdlr = (h) => box("hdlr", new Uint8Array(4), new Uint8Array(4), raw(h), new Uint8Array(12));
const trak = (h) => box("trak", box("tkhd", new Uint8Array(20)), box("mdia", box("mdhd", new Uint8Array(24)), hdlr(h)));
const mp4 = (...h) => { const parts = [box("ftyp", raw("isom0000")), box("mdat", new Uint8Array(64)), box("moov", box("mvhd", new Uint8Array(100)), ...h.map(trak))]; const n = parts.reduce((a, p) => a + p.length, 0); const b = new Uint8Array(n); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; } return b; };
const reader = (b) => ({ size: b.length, read: async (o, n) => b.slice(o, o + n) });
const pad = (b) => { const o = new Uint8Array(64); o.set(b); return o; };

test("mp4 with video and audio", async () => assert.deepEqual(await probeTracks(reader(mp4("vide", "soun"))), { hasVideo: true, hasAudio: true, source: "tracks" }));
test("audio-only mp4 counts as audio", async () => assert.deepEqual(await probeTracks(reader(mp4("soun"))), { hasVideo: false, hasAudio: true, source: "tracks" }));
test("video without audio track", async () => assert.deepEqual(await probeTracks(reader(mp4("vide"))), { hasVideo: true, hasAudio: false, source: "tracks" }));
test("mp3 / wav / opus containers are audio", async () => {
  for (const b of [raw("ID3\x04\x00"), raw("RIFF\x00\x00\x00\x00WAVEfmt "), (() => { const o = pad(raw("OggS")); o.set(raw("OpusHead"), 28); return o; })()])
    assert.equal((await probeTracks(reader(pad(b))))?.hasVideo, false);
});
test("unknown content is not guessed", async () => assert.equal(await probeTracks(reader(pad(raw("hello world")))), null));
test("server flags override local", () => {
  assert.deepEqual(mergeTracks({ hasVideo: true, hasAudio: true, source: "tracks" }, { has_video: false, has_audio: true }), { hasVideo: false, hasAudio: true, source: "server" });
  assert.equal(mergeTracks(null, {})?.source, undefined);
});

import { normalizeForTracks, selectionKey } from '../lib/preparationKey.ts';
test("server audio flags normalize selection before prepare", () => {
  const sel = { target: "fr", source: "auto", addSubtitles: true, audioMode: "overlay", subtitlesOnly: true, originalAudioPercent: 0 };
  const n = normalizeForTracks(sel, { has_video: false, has_audio: true });
  assert.equal(n.audioOnly, true); assert.equal(n.subtitlesOnly, false); assert.equal(n.addSubtitles, false); assert.equal(n.audioMode, "mute");
  assert.notEqual(selectionKey(n), selectionKey(sel));
  assert.equal(normalizeForTracks(sel, { has_video: true, has_audio: true }), sel);
  assert.equal(normalizeForTracks(sel, null), sel);
  assert.equal(normalizeForTracks({ ...sel, subtitlesOnly: false, originalAudioPercent: 20 }, { has_video: false, has_audio: true }).audioMode, "overlay");
});
test("late local probe cannot overwrite server authority", () => {
  const server = { has_video: true, has_audio: true };
  assert.equal(mergeTracks({ hasVideo: false, hasAudio: true, source: "tracks" }, server).hasVideo, true);
});
