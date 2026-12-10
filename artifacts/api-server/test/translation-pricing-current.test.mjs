import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { translationQuote } from "../src/lib/translation-policy.ts";
import { getLanguageCatalog } from "../src/lib/language-catalog.ts";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));

test("all live recognition languages can be targeted; Ukrainian uses the approved Gemini preference", async () => {
  const languages = await getLanguageCatalog();
  assert.equal(languages.filter(l => !l.translationAvailable).length, 0);
  assert.equal(languages.find(l => l.code === "uk").voiceProvider, "gemini");
});

test("live server configuration prices all requested four-minute cases", async () => {
  for (const [source, target, subs, total, multiplier, subtitlePart] of [
    ["en", "en", false, 4, 1, 0],
    ["en", "en", true, 5, 1, 1],
    ["en", "yo", true, 17, 4, 1],
    ["yo", "en", false, 8, 2, 0],
    ["yo", "yo", false, 16, 4, 0],
    ["en", "so", true, 2, .5, 0],
    ["yo", "so", true, 2, .5, 0],
  ]) {
    const q = await translationQuote(240, source, target, subs);
    assert.equal(q.unit_version, 2);
    assert.equal(q.billable_source_seconds, 240);
    assert.equal(q.minutes, total * 60, `${source} → ${target} (seconds)`);
    assert.equal(q.multiplier, multiplier);
    assert.equal(q.subtitle_minutes, subtitlePart * 60);
  }
});

test("translation and subtitle parts are combined before one round-up", async () => {
  const q = await translationQuote(61, "en", "en", true);
  assert.equal(q.minutes, 77); // ceil(61 × (1 + .25)), not whole-minute rounding.
  assert.equal(q.translation_minutes, 61);
  assert.equal(q.subtitle_minutes, 15.25);
  assert.equal(q.minutes, Math.ceil(q.translation_minutes + q.subtitle_minutes));
  assert.equal((await translationQuote(10, "en", "yo", true)).minutes, 43);
});

test("short clips use whole source seconds, the five-second minimum and unchanged rates", async () => {
  for (const [duration, source, target, subs, seconds] of [
    [5, "en", "en", false, 5],
    [12.3, "en", "en", false, 13],
    [108, "en", "en", false, 108],
    [1, "en", "en", false, 5],
    [12.3, "en", "yo", false, 52],
    [12.3, "yo", "en", false, 26],
    [12.3, "yo", "yo", false, 52], // max(2×, 4×), not 8×.
    [12.3, "en", "yo", true, 56],
    [1, "en", "so", true, 5],
  ]) {
    const quote = await translationQuote(duration, source, target, subs);
    assert.equal(quote.unit_version, 2);
    assert.equal(quote.minutes, seconds, `${duration}s ${source} → ${target}`);
    assert.equal(quote.minimum_applied, duration < 5);
  }
});

test("subtitles-only is locked on and never charged an extra subtitle part", async () => {
  const without = await translationQuote(240, "en", "so", false);
  const withBox = await translationQuote(240, "en", "so", true);
  assert.deepEqual(without, withBox);
  assert.equal(withBox.subtitles_only, true);
  assert.equal(withBox.add_subtitles, true);
  assert.equal(withBox.voice_provider, null);
});
