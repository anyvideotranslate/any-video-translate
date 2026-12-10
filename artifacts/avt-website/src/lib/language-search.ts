interface SearchableLanguage {
  code: string;
  name: string;
  native: string;
}
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();
const fold = (text: string) => normalize(text).normalize("NFKD").replace(/\p{M}+/gu, "");

export function matchesLanguage(language: SearchableLanguage, query: string): boolean {
  const normalized = normalize(query);
  if (!normalized) return true;
  const folded = fold(query);
  return [language.name, language.native, language.code].some((value) =>
    normalize(value).includes(normalized) || (folded !== "" && fold(value).includes(folded)),
  );
}
