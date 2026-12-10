export interface Language {
  code: string;
  name: string;
  native: string;
  region?: string;
  voiceAvailable?: boolean;
  voiceProvider?: string | null;
}

// Display cache only, populated by the SAME /api/languages response as the web.
// Never use it to establish supported picker membership or voice capability.
// The initial entry labels the default before the catalog request completes.
export const LANGUAGES: Language[] = [{code:'en-IN',name:'English (India)',native:'English'}];
export const AFRICAN_LANGUAGES: Language[] = [];
export function cacheLanguageLabels(languages: Language[]) {
  LANGUAGES.splice(0,LANGUAGES.length,...languages);
}
