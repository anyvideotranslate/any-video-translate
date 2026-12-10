import test from "node:test";
import assert from "node:assert/strict";
import { mp4Duration } from "../src/lib/mp4-duration.ts";

function box(type, content) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + content.length);
  header.write(type, 4);
  return Buffer.concat([header, content]);
}
function movie(seconds, version = 0) {
  const data = Buffer.alloc(version ? 32 : 20);
  data[0] = version;
  data.writeUInt32BE(1000, version ? 20 : 12);
  if (version) data.writeBigUInt64BE(BigInt(seconds * 1000), 24);
  else data.writeUInt32BE(seconds * 1000, 16);
  return new Blob([box("ftyp", Buffer.alloc(8)), box("mdat", Buffer.alloc(1024)), box("moov", box("mvhd", data))]);
}
test("local MP4/MOV duration works without a browser decoder, with moov after media", async () => {
  assert.equal(await mp4Duration(movie(9)), 9);
  assert.equal(await mp4Duration(movie(1801)), 1801);
});
test("64-bit movie timing supports long recordings", async () => {
  assert.equal(await mp4Duration(movie(3600, 1)), 3600);
});
test("invalid or missing timing fails rather than inventing a duration", async () => {
  await assert.rejects(mp4Duration(new Blob([Buffer.alloc(8)])));
  await assert.rejects(mp4Duration(movie(0)));
});
