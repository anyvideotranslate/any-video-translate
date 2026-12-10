import fs from "node:fs/promises";
import { fetchCatalogs, snapshotPath } from "./marketing-catalogs.mjs";

const origin = process.argv[2];
if (!origin) throw Error("Usage: pnpm run catalog:refresh <public-api-origin>");
const catalogs = await fetchCatalogs(origin);
await fs.writeFile(snapshotPath, JSON.stringify({
  schemaVersion: 1,
  capturedAt: new Date().toISOString(),
  ...catalogs,
}, null, 2) + "\n");
console.log(`Captured approved USD pricing and ${catalogs.languages.languages.length} public languages. No account or billing data was requested.`);
