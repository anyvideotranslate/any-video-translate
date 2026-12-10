import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = {
  ...process.env,
  PORT: "25769",
  BASE_PATH: "/",
  VITE_MARKETING_ONLY: "true",
  VITE_PUBLIC_ASSET_URL: "https://anyvideotranslate.com",
  MARKETING_OUTPUT_DIR: "dist/netlify",
  PRERENDER_API_ORIGIN: process.env.PRERENDER_API_ORIGIN || "https://plum-pastel-objectmodel.replit.app",
};
for (const args of [
  ["exec", "vite", "build", "--config", "vite.config.ts", "--outDir", "dist/netlify"],
  ["exec", "node", "scripts/prerender.mjs"],
]) {
  const result = spawnSync("pnpm", args, { cwd: root, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log("Netlify replacement is ready in dist/netlify. Publishing has not been performed.");
