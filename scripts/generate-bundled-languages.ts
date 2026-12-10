import { writeFile } from 'node:fs/promises';
import { getLanguageCatalog } from '../artifacts/api-server/src/lib/language-catalog';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const languages = await getLanguageCatalog();
if (languages.length < 50 || !languages.some(l => l.code === 'sa'))
  throw new Error('Refusing to bundle an incomplete language catalog.');
await writeFile('artifacts/blank-expo-app/lib/bundled-languages.json', JSON.stringify(languages, null, 2) + '\n');
console.log(`Bundled ${languages.length} configured languages/voices. Server eligibility checks remain authoritative.`);
