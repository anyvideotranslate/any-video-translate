import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { translatedText, isTextUnavailable } from "../src/lib/translated-text.ts";

const cases = [
  [{ text: "Hello  there. How are" }, { text: "you? Dr. Smith said hi." }],
  [{ text: "नमस्ते। आप कैसे" }, { text: "हैं? ठीक है॥ धन्यवाद" }],
  [{ text: "こんにちは。元気" }, { text: "ですか？はい！" }],
  [{ text: "مرحبا؟ نعم." }, { text: "ሰላም። ደህና" }],
  [{ text: "First speaker without end", speaker: "A" }, { text: "Second one.", speaker: "B" }, { text: "“Quoted!” Yes", speaker_id: 2 }],
  [{ text: "" }, { text: "   " }],
];

test("UTF-8 script output: sentence per line, punctuation kept, speaker breaks", () => {
  assert.equal(translatedText(cases[0]), "Hello there.\nHow are you?\nDr. Smith said hi.\n");
  assert.equal(translatedText(cases[1]), "नमस्ते।\nआप कैसे हैं?\nठीक है॥\nधन्यवाद\n");
  assert.equal(translatedText(cases[2]), "こんにちは。\n元気ですか？\nはい！\n");
  assert.equal(translatedText(cases[4]), "First speaker without end\nSecond one.\n“Quoted!”\nYes\n");
  assert.equal(translatedText(cases[5]), "");
  assert.equal(translatedText(null), "");
  assert.equal(new TextDecoder("utf-8").decode(new TextEncoder().encode(translatedText(cases[1]))), translatedText(cases[1]));
});

test("matches the worker's translated_text.py byte-for-byte", (t) => {
  let py;
  try {
    py = JSON.parse(execFileSync("python3", ["-c", "import sys,json;sys.path.insert(0,'../../services/translation-worker');from translated_text import translated_text;print(json.dumps([translated_text(c) for c in json.load(sys.stdin)]))"], { input: JSON.stringify(cases) }).toString());
  } catch { t.skip("python3 or worker module unavailable"); return; }
  assert.deepEqual(cases.map(translatedText), py);
});

test("fallback only on 404, never auth/expiry/absent errors", () => {
  assert.equal(isTextUnavailable({ status: 404, retryable: false }), true);
  for (const status of [401, 403, 410, 500, 502]) assert.equal(isTextUnavailable({ status }), false);
  assert.equal(isTextUnavailable(new Error("Your account changed before the file could be exported.")), false);
  assert.equal(isTextUnavailable(null), false);
});
