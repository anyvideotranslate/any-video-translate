import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogFromConfig, getLanguageCatalog } from "../src/lib/language-catalog.ts";

function fixture() {
  return {
    WHISPER_NAMES: { english: "en", tamil: "ta", persian: "fa", zulu: "zu" },
    SARVAM_LANGS: { as: "as-IN" },
    TARGET_NAMES: { en: "English", ta: "Tamil" },
    GEMINI_LOCALES: ["en-US", "ta-IN", "fa-IR", "zu-ZA"],
  };
}
test("recognition and provider voice coverage cannot create a dubbing claim", () => {
  const languages = catalogFromConfig(fixture());
  assert.equal(languages.find(l => l.code === "fa").voiceAvailable, false);
  assert.equal(languages.find(l => l.code === "zu").voiceAvailable, false);
  assert.equal(languages.find(l => l.code === "as").voiceAvailable, false);
  assert.equal(languages.find(l => l.code === "ta").voiceAvailable, true);
});
test("language membership and voice badges follow changed backend configuration", () => {
  const config = fixture();
  config.TARGET_NAMES.zu = "Zulu";
  let languages = catalogFromConfig(config);
  assert.equal(languages.find(l => l.code === "zu").voiceAvailable, true);
  assert.equal(languages.find(l => l.code === "zu").region, "Africa");
  config.GEMINI_LOCALES = config.GEMINI_LOCALES.filter(code => !code.startsWith("zu-"));
  languages = catalogFromConfig(config);
  assert.equal(languages.find(l => l.code === "zu").voiceAvailable, false);
  delete config.WHISPER_NAMES.zulu;
  delete config.TARGET_NAMES.zu;
  assert.equal(catalogFromConfig(config).some(l => l.code === "zu"), false);
});
test("native labels, Mandarin aliases, and reference regions are correct", () => {
  const config = fixture();
  config.TARGET_NAMES.zh = "Chinese";
  config.GEMINI_LOCALES.push("cmn-CN");
  const languages = catalogFromConfig(config);
  assert.equal(languages.find(l => l.code === "zh").voiceAvailable, true);
  assert.equal(languages.find(l => l.code === "ta").native, "தமிழ்");
  assert.equal(languages.find(l => l.code === "fa").native, "فارسی");
  assert.equal(languages.find(l => l.code === "ta").region, "India");
  assert.equal(languages.find(l => l.code === "fa").region, "Asia and the Middle East");
});
test("the real pipeline catalog is nonempty, deduplicated, and contains only public fields", async () => {
  const languages = await getLanguageCatalog();
  assert.ok(languages.length > 0);
  assert.equal(new Set(languages.map(l => l.code)).size, languages.length);
  for (const language of languages) {
    assert.deepEqual(Object.keys(language).sort(), ["code", "name", "native", "region", "voiceAvailable"]);
    assert.equal(typeof language.voiceAvailable, "boolean");
    assert.ok(language.native);
  }
});
