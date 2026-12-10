import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AFRICAN_CODES, baseCode } from "./african-languages";
import { getLanguageCatalog } from "./language-catalog";
import { secondsCharge } from "./billing-units";

export function translationRates() {
  const path = [resolve(process.cwd(), "services/translation-worker/translation_policy.json"),
    resolve(process.cwd(), "../../services/translation-worker/translation_policy.json")].find(existsSync);
  if (!path) throw new Error("Translation pricing configuration is unavailable.");
  const config = JSON.parse(readFileSync(path, "utf8")) as {
    rates: { voice: number; african_source: number; spitch_voice: number; subtitles: number; subtitles_only: number };
  };
  for (const rate of Object.values(config.rates)) {
    if (!Number.isFinite(rate) || rate <= 0) throw new Error("Invalid translation rate configuration");
  }
  return config.rates;
}

export async function translationQuote(duration: number, source: string, target: string, addSubtitles = false, subtitlesOnly = false) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 1800) {
    throw Object.assign(new Error("Choose a readable file up to 30 minutes long."), { statusCode: 400 });
  }
  const catalog = await getLanguageCatalog();
  const language = catalog.find(l => baseCode(l.code) === baseCode(target) && l.translationAvailable);
  if (!language || (source !== "auto" && !catalog.some(l => baseCode(l.code) === baseCode(source)))) {
    throw Object.assign(new Error("This translation language is not available."), { statusCode: 400 });
  }
  const rates = translationRates();
  const only = subtitlesOnly || !language.voiceAvailable;
  const multiplier = only ? rates.subtitles_only : Math.max(rates.voice,
    AFRICAN_CODES.has(baseCode(source)) ? rates.african_source : rates.voice,
    language.voiceProvider === "spitch" ? rates.spitch_voice : rates.voice);
  const billable = Math.max(5, Math.ceil(duration));
  const translation = billable * multiplier;
  const subtitles = addSubtitles && !only ? billable * rates.subtitles : 0;
  // Legacy field names stay on the wire; unit_version explicitly makes these
  // integer seconds, never minute counts. Old clients cannot submit v2 jobs.
  return { minutes: secondsCharge(duration, multiplier + (addSubtitles && !only ? rates.subtitles : 0)),
    unit_version: 2, billable_source_seconds: billable, minimum_applied: duration < 5,
    translation_minutes: translation,
    subtitle_minutes: subtitles, subtitles_only: only, add_subtitles: addSubtitles || only,
    voice_provider: language.voiceProvider, multiplier,
    reason: only ? "Subtitles only" : language.voiceProvider === "spitch"
      ? `${language.name} voices use ${multiplier} minutes per minute of video.`
      : AFRICAN_CODES.has(baseCode(source)) ? `African speech recognition uses ${multiplier} minutes per minute of video.`
      : "Standard translation" };
}
