/** Shared presentation rules. Membership and capability flags come from /api/languages. */
export const LANGUAGE_GROUPS = ['International', 'Indian', 'Asian', 'European', 'African', 'Latin American'] as const;
export type LanguageGroup = typeof LANGUAGE_GROUPS[number];
const INDIAN = new Set(['hi','bn','ta','te','ml','kn','mr','gu','pa','ur','or','as','kok','ks','sd','sa','sat','mni','brx','mai','doi','ne']);
const AFRICAN = new Set(['af','am','ha','ig','rw','mg','sw','yo','zu','so','sn','ln']);
const EUROPEAN = new Set(['nl','fr','de','it','pl','ru','sv','ro','uk','sq','eu','be','bs','bg','ca','hr','cs','da','et','fi','gl','el','hu','is','la','lv','lt','lb','mk','mt','nb','nn','no','sr','sk','sl','cy','oc','fo','br','yi']);
export function languageGroup(code: string): LanguageGroup {
  const [base, region] = code.toLowerCase().replaceAll('_','-').split('-');
  if (base === 'en') return 'International';
  if (INDIAN.has(base)) return 'Indian';
  if (AFRICAN.has(base)) return 'African';
  if (base === 'es') return region === 'es' ? 'European' : 'Latin American';
  if (base === 'pt') return region === 'pt' ? 'European' : 'Latin American';
  if (base === 'ht') return 'Latin American';
  if (EUROPEAN.has(base)) return 'European';
  // Includes Middle Eastern and Pacific languages; International is English-only.
  return 'Asian';
}
export function groupLanguages<T extends {code: string}>(languages: readonly T[]) {
  return LANGUAGE_GROUPS.map(title => ({title, languages:languages.filter(l => languageGroup(l.code) === title)}));
}

/** Recognition chooses a language, not a voice accent. Keep target variants untouched. */
export function sourceLanguages<T extends {code: string; name: string; native?: string}>(languages: readonly T[]): T[] {
  const unique = new Map<string, T>();
  for (const language of languages) {
    const code = language.code.toLowerCase().replaceAll('_', '-').split('-')[0]!;
    if (unique.has(code)) continue;
    unique.set(code, { ...language, code,
      name: language.name.replace(/\s*[(（].*$/, '').trim(),
      ...(language.native ? {native: language.native.replace(/\s*[(（].*$/, '').trim()} : {}) });
  }
  return [...unique.values()];
}

export function sourceLanguageName(code: string, languages: readonly {code: string; name: string; native?: string}[]): string {
  const base = code.toLowerCase().replaceAll('_', '-').split('-')[0];
  return sourceLanguages(languages).find(language => language.code === base)?.name ?? code;
}
