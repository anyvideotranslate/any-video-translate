import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
const ts = createRequire(import.meta.url)("typescript");
const source = readFileSync(new URL("../src/lib/use-leave-warning.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

test("leave warning exists only during work and is removed for every terminal/idle state", () => {
  let cleanup, effect;
  const events = new EventTarget();
  const module = { exports: {} };
  new Function("require", "module", "exports", "window", code)(
    () => ({ useEffect: callback => { effect = callback; } }), module, module.exports, events);
  function render(active) { cleanup?.(); module.exports.useLeaveWarning(active); cleanup = effect(); }
  function warned() { return !events.dispatchEvent(new Event("beforeunload", { cancelable: true })); }
  for (const [state, active] of [
    ["nothing selected", false], ["uploading selected file", true],
    ["selected file upload finished", false], ["background language/cost preparation", false],
    ["starting", true], ["translating", true],
    ["done", false], ["failed", false], ["removed", false],
  ]) {
    render(active);
    assert.equal(warned(), active, state);
  }
  render(true); cleanup();
  assert.equal(warned(), false, "unmounted handler removed");
});

test("active translation routes use warning, not just upload form", () => {
  const upload = readFileSync(new URL("../src/components/translate/UploadForm.tsx", import.meta.url), "utf8");
  assert.ok(upload.includes('useLeaveWarning(bgUploading || fs.phase === "starting")'));
  for (const file of ["components/translate/ActiveJob.tsx", "pages/watch.tsx"]) {
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    assert.ok(text.includes("useLeaveWarning(!!job && !isTerminal(job.stage))"));
  }
});

test("mobile menu excludes SRT while website retains MP4/SRT/TXT", () => {
  const app = readFileSync(new URL("../../blank-expo-app/components/TranslationPanels.tsx", import.meta.url), "utf8");
  const web = readFileSync(new URL("../src/pages/watch.tsx", import.meta.url), "utf8");
  assert.ok(app.includes("Video with subtitles"));
  assert.ok(app.includes("Subtitles as text (.txt)"));
  assert.ok(!app.includes("key: 'subtitles'"));
  assert.ok(!app.includes("k === 'subtitles'"));
  for (const key of ['key: "subtitled"', 'key: "srt"', 'key: "text"']) assert.ok(web.includes(key));
  assert.ok(web.includes("desktop"));
});
