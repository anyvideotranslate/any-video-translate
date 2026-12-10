const NON_LATIN_LETTER = /(?!\p{Script_Extensions=Latin})\p{L}/u;

/** Native select type-ahead matches the English name at the start of each option. */
export function languageOptionLabel(language: { name: string; native: string }): string {
  return language.native && language.native !== language.name
    ? `${language.name} · ${language.native}`
    : language.name;
}

export function hasNonLatinLetter(text: string): boolean {
  return NON_LATIN_LETTER.test(text);
}

/** English name for display only: nested parenthetical qualifiers are removed. */
export function englishDisplayName(name: string): string {
  return name.replace(/\s*[(（][^()（）]*[)）]/gu, "").replace(/\s+/g, " ").trim();
}

/** Returns the English name to show in brackets, or null for Latin-script labels. */
export function englishLabelFor(language: { name: string; native: string }): string | null {
  if (!hasNonLatinLetter(language.native)) return null;
  const english = englishDisplayName(language.name);
  if (!english || english === language.native.trim()) return null;
  return english;
}
