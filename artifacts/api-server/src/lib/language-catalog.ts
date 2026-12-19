import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { AFRICAN_CODES, africanConfig } from "./african-languages";
import { LANGUAGE_GROUPS, languageGroup } from "../../../../lib/api-client-react/src/language-groups";
import { isRemoteWorkerMode, workerFetch } from "./worker-client";

const runFile = promisify(execFile);
export const LANGUAGE_REGIONS = LANGUAGE_GROUPS;
type Region = typeof LANGUAGE_REGIONS[number];
export interface CatalogLanguage {
  code: string;
  name: string;
  native: string;
  region: Region;
  voiceAvailable: boolean;
  translationAvailable: boolean;
  voiceProvider: string | null;
}

// Read only literal configuration, never import/execute the translation pipeline:
// importing it initializes provider clients and reads credentials.
const READ_CONFIG = `
import ast, json, pathlib, sys
def constants(file, names):
    tree = ast.parse(pathlib.Path(file).read_text(encoding="utf-8"))
    result = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id in names:
                    result[target.id] = ast.literal_eval(node.value)
    if set(result) != set(names):
        raise ValueError("Language configuration is incomplete")
    return result
root = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(root))
from translation_policy import policy, voice_provider
config = {
    **constants(root / "pipeline.py", ["WHISPER_NAMES", "SARVAM_LANGS", "TARGET_NAMES"]),
    **constants(root / "google_speech.py", ["GEMINI_LOCALES"])
}
config["TARGET_NAMES"].update(policy()["targets"])
config["VOICE_PROVIDERS"] = {code: voice_provider(code) for code in config["TARGET_NAMES"]}
print(json.dumps(config, ensure_ascii=False))
`;
interface Config {
  WHISPER_NAMES: Record<string, string>;
  SARVAM_LANGS: Record<string, string>;
  TARGET_NAMES: Record<string, string>;
  GEMINI_LOCALES: string[];
  VOICE_PROVIDERS?: Record<string, string | null>;
}

const nativeOverrides: Record<string, string> = {
  yo: "Yorùbá", ha: "Hausa", ig: "Igbo", am: "አማርኛ", sw: "Kiswahili",
  id: "Bahasa Indonesia",
  kok: "कोंकणी", ks: "کٲشُر", sd: "سنڌي", sa: "संस्कृतम्", sat: "ᱥᱟᱱᱛᱟᱲᱤ",
  mni: "ꯃꯤꯇꯩꯂꯣꯟ", brx: "बड़ो", mai: "मैथिली", doi: "डोगरी",
  so: "Soomaali", haw: "ʻŌlelo Hawaiʻi", ln: "Lingála", sn: "ChiShona",
  ht: "Kreyòl ayisyen", yue: "粵語",
  la: "Latina", oc: "Occitan", su: "Basa Sunda", ps: "پښتو", bo: "བོད་སྐད་",
};
function nativeName(code: string, fallback: string): string {
  if (nativeOverrides[code]) return nativeOverrides[code];
  const locale = code === "tl" ? "fil" : code;
  const supported = Intl.DisplayNames.supportedLocalesOf([locale]);
  // Do not silently display English as an autonym for an unsupported locale.
  if (!supported.length) throw new Error(`Missing native language label: ${code}`);
  const name = new Intl.DisplayNames(supported, { type: "language", fallback: "none" }).of(locale);
  const native = name ?? fallback;
  return native.charAt(0).toLocaleUpperCase(locale) + native.slice(1);
}

export function catalogFromConfig(config: Config): CatalogLanguage[] {
  const names = new Map<string, string>();
  for (const [name, code] of Object.entries(config.WHISPER_NAMES)) {
    if (!names.has(code)) names.set(code, name.charAt(0).toUpperCase() + name.slice(1));
  }
  // Region/names are metadata, not a separate supported-language allowlist.
  const english = new Intl.DisplayNames(["en"], { type: "language" });
  for (const code of Object.keys(config.SARVAM_LANGS)) {
    if (!names.has(code)) names.set(code, english.of(code) ?? code);
  }
  for (const [code, name] of Object.entries(config.TARGET_NAMES)) names.set(code, name);
  const voiceBases = new Set(config.GEMINI_LOCALES.map((locale) => locale.split("-")[0]));
  return [...names].map(([code, name]) => ({
    code, name, native: nativeName(code, name), region: languageGroup(code),
    // Only explicitly configured translation targets get a speaker icon.
    // Recognition coverage or a provider's larger voice catalog is insufficient.
    voiceAvailable: Object.hasOwn(config.TARGET_NAMES, code) &&
      (config.VOICE_PROVIDERS ? Boolean(config.VOICE_PROVIDERS[code]) : voiceBases.has(code === "zh" ? "cmn" : code)),
    translationAvailable: Object.hasOwn(config.TARGET_NAMES, code),
    voiceProvider: config.VOICE_PROVIDERS?.[code] ?? null,
  })).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

let cached: { languages: CatalogLanguage[]; until: number } | undefined;
let pending: Promise<CatalogLanguage[]> | undefined;
async function baseCatalog(): Promise<CatalogLanguage[]> {
  if (cached && cached.until > Date.now()) return cached.languages;
  if (!pending) {
    pending = (async () => {
      // Production starts at the workspace root; the managed development
      // workflow starts in the API artifact directory.
      const roots = [resolve(process.cwd(), "services/translation-worker"), resolve(process.cwd(), "../../services/translation-worker")];
      const root = roots.find((candidate) => existsSync(resolve(candidate, "pipeline.py")) && existsSync(resolve(candidate, "google_speech.py")));
      let config: Config;
      if (root && !isRemoteWorkerMode()) {
        const { stdout } = await runFile("python3", [
          "-c", READ_CONFIG, root,
        ], { timeout: 5000, maxBuffer: 128 * 1024 });
        config = JSON.parse(stdout) as Config;
      } else {
        const response = await workerFetch("/internal/language-config", {
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`Worker language configuration returned HTTP ${response.status}`);
        config = (await response.json()) as Config;
      }
      const languages = catalogFromConfig(config);
      if (!languages.length) throw new Error("Empty language configuration");
      cached = { languages, until: Date.now() + 60_000 };
      return languages;
    })().finally(() => { pending = undefined; });
  }
  return pending;
}

export async function getLanguageCatalog(userId?: string | null): Promise<CatalogLanguage[]> {
  const languages = (await baseCatalog()).filter(lang => !AFRICAN_CODES.has(lang.code));
  {
    for (const [code, entry] of Object.entries(africanConfig())) {
      const selected = (await baseCatalog()).find(l => l.code === code);
      if (entry.enabled) languages.push({ code, name: entry.name, native: entry.native, region: "African",
        voiceAvailable: entry.voice_enabled && entry.tts === "spitch" &&
          Boolean(selected?.voiceAvailable),
        voiceProvider: selected?.voiceAvailable ? "spitch" : null,
        translationAvailable: true });
    }
  }
  // Regional variants are one server-owned catalog, never extra client lists.
  const variants: Record<string, [string,string][]> = {
    en: [["en-US","English (US)"],["en-IN","English (India)"]],
    es: [["es-ES","Spanish (Spain)"],["es-US","Spanish (Latin America)"]],
    pt: [["pt-PT","Portuguese (Portugal)"],["pt-BR","Portuguese (Brazil)"]],
  };
  return languages.flatMap(l => variants[l.code]?.map(([code,name]) =>
    ({...l,code,name,region:languageGroup(code)})) ?? [l])
    .sort((a, b) => LANGUAGE_REGIONS.indexOf(a.region) - LANGUAGE_REGIONS.indexOf(b.region) ||
      a.name.localeCompare(b.name, "en"));
}
