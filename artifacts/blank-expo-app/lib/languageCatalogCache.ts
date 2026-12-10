import AsyncStorage from '@react-native-async-storage/async-storage';
import bundled from './bundled-languages.json';
import { apiBase } from './translation';
import type { Language } from '@/languages';

export type CatalogEntry = Language & { translationAvailable?: boolean };
export const bundledLanguages: CatalogEntry[] = bundled;
const key = () => `avt.language-catalog.v1.${apiBase()}`;
export function validCatalog(value: unknown): value is CatalogEntry[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 500
    && value.some(l => l?.translationAvailable !== false)
    && new Set(value.map(l => l?.code)).size === value.length
    && value.every(l => l && typeof l.code === 'string' && /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(l.code)
      && typeof l.name === 'string' && !!l.name && typeof l.native === 'string'
      && typeof l.voiceAvailable === 'boolean');
}
export async function readLanguageCatalog(): Promise<CatalogEntry[]> {
  try {
    const saved: unknown = JSON.parse(await AsyncStorage.getItem(key()) ?? 'null');
    if (validCatalog(saved)) return saved;
  } catch { /* Use the bundled catalog when storage is unavailable. */ }
  return bundledLanguages;
}
export async function cacheLanguageCatalog(languages: CatalogEntry[]) {
  if (!validCatalog(languages)) throw new Error('Invalid language catalog.');
  try { await AsyncStorage.setItem(key(), JSON.stringify(languages)); } catch { /* Optional cache. */ }
}
