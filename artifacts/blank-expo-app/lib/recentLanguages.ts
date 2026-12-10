export const RECENT_LANGUAGES_STORAGE_KEY = 'any-video-translate.recent-languages';
export const MAX_RECENT_LANGUAGES = 3;

export function addRecentLanguage(codes: readonly string[], code: string): string[] {
  return [code, ...codes.filter((existing) => existing !== code)].slice(0, MAX_RECENT_LANGUAGES);
}

export function parseRecentLanguages(raw: string | null, supportedCodes: readonly string[]): string[] {
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error('Invalid recent languages');
  const supported = new Set(supportedCodes);
  return [...new Set(value.filter((code): code is string => typeof code === 'string' && supported.has(code)))]
    .slice(0, MAX_RECENT_LANGUAGES);
}