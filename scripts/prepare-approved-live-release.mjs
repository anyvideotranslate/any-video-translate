// Explicitly authorized combined backend release. Never touches databases.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const dir = 'release-inputs/billing-seconds';
if (!process.argv.includes('--approved-combined-live')) throw Error('Explicit combined-live approval required.');
const hash = text => createHash('sha256').update(text).digest('hex');
const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, 'utf8'));
async function files(root) {
  const out = [];
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (['__pycache__', 'node_modules', 'dist', 'python-deps'].includes(item.name)) continue;
    const path = `${root}/${item.name}`;
    if (item.isDirectory()) out.push(...await files(path));
    else if (/\.(?:py|json|ts|tsx)$/.test(path) || path.endsWith('/requirements.txt')) out.push(path);
  }
  return out;
}
const reviewedWeb = [
  'components/translate/TargetPicker.tsx', 'components/translate/UploadForm.tsx',
  'lib/credits.ts', 'lib/jobs.ts', 'lib/translate-flow.ts', 'pages/translate.tsx',
].map(p => `artifacts/avt-website/src/${p}`);
const changed = {};
for (const group of ['api', 'worker', 'web']) {
  const file = `${dir}/${group}.json`, text = await readFile(file, 'utf8');
  const entry = manifest.files.find(item => item.file === `${group}.json`);
  if (hash(text) !== entry.sha256) throw Error(`${group}: pinned checksum mismatch`);
  const sources = JSON.parse(text);
  const paths = group === 'web' ? reviewedWeb : await files(group === 'api'
    ? 'artifacts/api-server/src' : 'services/translation-worker');
  const previousAllowed = manifest.approvedCombinedRelease.changed[group];
  const allowed = [...new Set([...previousAllowed, ...paths])].sort();
  const keep = Object.keys(sources).filter(path => !allowed.includes(path)).sort();
  const preserved = hash(JSON.stringify(keep.map(path => [path, sources[path]])));
  changed[group] = [];
  for (const path of paths) {
    const current = await readFile(path, 'utf8');
    if (sources[path] !== current) changed[group].push(path);
    sources[path] = current;
  }
  if (hash(JSON.stringify(keep.map(path => [path, sources[path]]))) !== preserved)
    throw Error('Unapproved sources changed.');
  manifest.approvedCombinedRelease.changed[group] = allowed;
  manifest.approvedCombinedRelease.preserved[group] = preserved;
  const next = JSON.stringify(sources);
  await writeFile(file, next);
  entry.sha256 = hash(next); entry.count = Object.keys(sources).length;
}
manifest.approvedLiveRelease = {
  scope: 'All current backend changes, guest access, diagnostics, preparation flow, bounded retries and language-aware short-line validation; preserve unrelated website/homepage inputs',
  changed,
};
await writeFile(`${dir}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ refreshed: changed }, null, 2));
