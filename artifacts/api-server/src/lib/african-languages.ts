import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { isAccountActive } from "./account-state";
import { isGuestIdentity } from "./guest-access";

export const AFRICAN_CODES = new Set(["yo", "ha", "ig", "am"]);
export const baseCode = (code: string) => code.toLowerCase().replaceAll("_", "-").split("-")[0]!;
export type AfricanConfig = { name: string; native: string; enabled: boolean; early_access: boolean;
  stt: string | null; tts: string | null; translation: string | null; voice_enabled: boolean; tone: string | null };
export function africanConfig(): Record<string, AfricanConfig> {
  const paths = [resolve(process.cwd(), "services/translation-worker/language_providers.json"),
    resolve(process.cwd(), "../../services/translation-worker/language_providers.json")];
  const path = paths.find(existsSync);
  if (!path) throw new Error("African language configuration is unavailable.");
  return JSON.parse(readFileSync(path, "utf8"));
}
export async function hasAfricanAccess(userId?: string | null): Promise<boolean> {
  if (!userId || isGuestIdentity(userId) || !(await isAccountActive(userId))) return false;
  return true;
}
export function africanRate(source: string, target: string) {
  const src = baseCode(source), dst = baseCode(target);
  const config = africanConfig();
  for (const code of [src, dst]) {
    if (AFRICAN_CODES.has(code) && !config[code]?.enabled) {
      throw Object.assign(new Error("This African language is not available yet."), { statusCode: 400 });
    }
  }
  if (AFRICAN_CODES.has(dst) && !config[dst]?.voice_enabled) {
    throw Object.assign(new Error("The voice for this language is switched off."), { statusCode: 400 });
  }
  const multiplier = AFRICAN_CODES.has(dst) ? 4 : AFRICAN_CODES.has(src) ? 2 : 1;
  const reason = multiplier === 4 ? "African voice generation: 4×. African speech recognition, if used, is included; rates are not added."
    : multiplier === 2 ? "African speech recognition: 2×." : "Standard translation: 1×.";
  return { multiplier, reason };
}
