import { test } from "node:test";
import assert from "node:assert/strict";
import { englishLabelFor, englishDisplayName, hasNonLatinLetter, languageOptionLabel } from "../src/lib/language-label.ts";

test("translation dropdown labels start with English for keyboard type-ahead", () => {
  assert.equal(languageOptionLabel({ name: "Tamil", native: "தமிழ்" }), "Tamil · தமிழ்");
  assert.equal(languageOptionLabel({ name: "French", native: "Français" }), "French · Français");
  assert.equal(languageOptionLabel({ name: "English", native: "English" }), "English");
  assert.equal(languageOptionLabel({ name: "Swedish", native: "" }), "Swedish");
});

test("non-Latin scripts get English names", () => {
  const cases = [
    [{ name: "Tamil", native: "தமிழ்" }, "Tamil"],
    [{ name: "Arabic", native: "العربية" }, "Arabic"],
    [{ name: "Mandarin Chinese (simplified)", native: "中文" }, "Mandarin Chinese"],
    [{ name: "Greek", native: "Ελληνικά" }, "Greek"],
    [{ name: "Russian", native: "Русский" }, "Russian"],
    [{ name: "Hebrew", native: "עברית" }, "Hebrew"],
    [{ name: "Hindi", native: "हिन्दी" }, "Hindi"],
    [{ name: "Korean", native: "한국어" }, "Korean"],
    [{ name: "Japanese", native: "日本語" }, "Japanese"],
  ];
  for (const [l, e] of cases) assert.equal(englishLabelFor(l), e, l.name);
});
test("Latin labels get nothing", () => {
  assert.equal(englishLabelFor({ name: "French", native: "Français" }), null);
  assert.equal(englishLabelFor({ name: "Indonesian", native: "Bahasa Indonesia" }), null);
  assert.equal(englishLabelFor({ name: "Vietnamese", native: "Tiếng Việt" }), null);
});
test("punctuation, marks and spaces are ignored", () => {
  assert.equal(hasNonLatinLetter(" (\u0301-) 1 "), false);
  assert.equal(hasNonLatinLetter("a\u0301"), false);
});
test("parenthetical stripped for display only", () => {
  assert.equal(englishDisplayName("Mandarin Chinese (simplified)"), "Mandarin Chinese");
});
