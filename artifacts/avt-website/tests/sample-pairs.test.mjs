import { test } from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_AUDIO, samplePair } from "../src/lib/samples.ts";

test("a missing or incomplete pair stays unavailable", () => {
  assert.equal(samplePair("unknown"), null);
  SAMPLE_AUDIO.test = { original: "samples/test-original.mp3" };
  try {
    assert.equal(samplePair("test"), null);
    SAMPLE_AUDIO.test = { translated: "samples/test-translated.mp3" };
    assert.equal(samplePair("test"), null);
  } finally {
    delete SAMPLE_AUDIO.test;
  }
});

test("a pair becomes playable only after both real paths are configured", () => {
  SAMPLE_AUDIO.test = {
    original: "samples/test-original.mp3",
    translated: "samples/test-translated.mp3",
  };
  try {
    assert.deepEqual(samplePair("test"), SAMPLE_AUDIO.test);
  } finally {
    delete SAMPLE_AUDIO.test;
  }
});
