import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const bf = readFileSync(new URL("../src/lib/billing-format.ts", import.meta.url), "utf8");
const hdr = readFileSync(new URL("../src/components/home/SiteHeader.tsx", import.meta.url), "utf8");
const form = readFileSync(new URL("../src/components/translate/UploadForm.tsx", import.meta.url), "utf8");
const src = bf.match(/export function ratePrefix[\s\S]*?\n}\n/)[0].replace(/export /, "").replace(/: number \| null \| undefined/, "").replace(/label: string/, "label");
const ratePrefix = new Function(src + "; return ratePrefix;")();
test("non-1x prefix uses actual rate, 1x has none", () => {
  assert.equal(ratePrefix(4, "Yoruba voice"), "Yoruba voice uses 4× minutes · ");
  assert.equal(ratePrefix(1.5, "Tamil voice"), "Tamil voice uses 1.5× minutes · ");
  assert.equal(ratePrefix(1, "Tamil voice"), "");
  assert.equal(ratePrefix(undefined, "x"), "");
});
test("account menu has no Minutes item; balance pill links to Minutes", () => {
  assert.ok(!/UserButton\.Link/.test(hdr));
  assert.match(hdr, /<Link href="\/minutes" className="avt-balance"/);
});
test("source change after a quote requotes immediately and shows From/To", () => {
  assert.match(form, /flow\.settingsChanged\(settingsRef\.current\)/); assert.match(form, /flow\.checkCost\(/);
  assert.match(form, /\(detected\)/);
  assert.match(form, /data-testid="pair-from"/);
  assert.match(form, /Detected: /); assert.match(form, /Choose the correct language/);
  assert.doesNotMatch(form, /change-step1|Change video or language/);
});
