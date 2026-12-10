import type { Language } from '../languages';
import { languageGroup } from './languageGroups';

function fold(s: string) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** Matches English name, native name, region text in the name, or the language's actual group (e.g. "indian"). */
export function languageMatches(language: Language, query: string): boolean {
  const q = fold(query);
  if (!q) return true;
  const group = languageGroup(language.code);
  const haystack = [language.name, language.native, language.region ?? '', group, `${group} languages`].map(fold);
  return haystack.some((h) => h.includes(q));
}

export function filterLanguages(languages: readonly Language[], query: string): Language[] {
  return languages.filter((l) => languageMatches(l, query));
}
