import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesLanguage } from "../src/lib/language-search.ts";
const french = { code: "fr", name: "French", native: "Français" };
const tamil = { code: "ta", name: "Tamil", native: "தமிழ்" };
const arabic = { code: "ar", name: "Arabic", native: "العربية" };
const chinese = { code: "zh", name: "Mandarin Chinese", native: "中文" };
test("English names, codes, case and accents work", () => {
  for (const query of ["FRENCH", " fr ", "francais", "Français", "Franc\u0327ais", "Ｆｒｅｎｃｈ"]) {
    assert.equal(matchesLanguage(french, query), true, query);
  }
});
test("native script search supports Tamil, Arabic, and Chinese", () => {
  assert.equal(matchesLanguage(tamil, "தமிழ்"), true);
  assert.equal(matchesLanguage(tamil, "തമിഴ്"), false);
  assert.equal(matchesLanguage(arabic, "العَرَبية"), true);
  assert.equal(matchesLanguage(chinese, "中文"), true);
});
test("clearing shows all languages and unknown searches match none", () => {
  for (const language of [french, tamil, arabic, chinese]) {
    assert.equal(matchesLanguage(language, ""), true);
    assert.equal(matchesLanguage(language, "   "), true);
    assert.equal(matchesLanguage(language, "not-a-language-xyz"), false);
  }
});
