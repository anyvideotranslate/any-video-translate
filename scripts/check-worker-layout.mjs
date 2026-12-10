import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
for (const name of ["main.py", "video_jobs.py", "pipeline.py", "requirements.txt", "language_providers.json", "translation_policy.json", "fonts"]) {
  assert.ok(fs.existsSync(path.join(root, "services/translation-worker", name)), `Current worker missing: ${name}`);
}
function walk(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory() && item.name !== "__pycache__") walk(file);
    else if (/\.(ts|py|sh|mjs|json)$/.test(item.name)) {
      assert.doesNotMatch(fs.readFileSync(file, "utf8"), /\.migration-backup/, `Live backup reference: ${file}`);
    }
  }
}
for (const dir of ["services/translation-worker", "artifacts/api-server/src", "artifacts/api-server/scripts"]) walk(path.join(root, dir));
assert.match(fs.readFileSync(path.join(root, ".replitignore"), "utf8"), /^\/\.migration-backup\/$/m);
console.log("Current worker layout verified; live code/config has no backup-directory references.");
