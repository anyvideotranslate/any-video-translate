import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { Language } from '@/languages';
import { addRecentLanguage, parseRecentLanguages, RECENT_LANGUAGES_STORAGE_KEY } from '@/lib/recentLanguages';

/** Device-local history only; choosing a recent language uses the existing selection flow. */
export function useRecentLanguages(languages: readonly Language[]) {
  const supportedKey = languages.map(l => l.code).join(',');
  const supportedCodes = supportedKey.split(',').filter(Boolean);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const codesRef = useRef<string[]>([]);
  const loaded = useRef(false);
  const mounted = useRef(false);
  const pendingSelections = useRef<string[]>([]);
  const writes = useRef<Promise<void>>(Promise.resolve());

  const save = useCallback((next: string[]) => {
    writes.current = writes.current.catch(() => {}).then(() =>
      AsyncStorage.setItem(RECENT_LANGUAGES_STORAGE_KEY, JSON.stringify(next))
    ).then(() => {
      if (mounted.current) setError(null);
    }).catch(() => {
      if (mounted.current) setError('Recent choices could not be saved on this device. You can still choose any language below.');
    });
  }, []);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    loaded.current = false;
    void (async () => {
      let saved: string[] = [];
      try {
        saved = parseRecentLanguages(await AsyncStorage.getItem(RECENT_LANGUAGES_STORAGE_KEY), supportedCodes);
      } catch {
        if (active) setError('Recent choices could not be loaded. You can still choose any language below.');
      }
      if (!active) return;
      const pending = pendingSelections.current;
      const next = pending.reduce((recent, code) => addRecentLanguage(recent, code), saved);
      pendingSelections.current = [];
      codesRef.current = next;
      loaded.current = true;
      setCodes(next);
      if (pending.length) save(next);
    })();
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [save, supportedKey]);

  const remember = useCallback((code: string) => {
    if (!supportedCodes.includes(code)) return;
    const next = addRecentLanguage(codesRef.current, code);
    codesRef.current = next;
    setCodes(next);
    if (loaded.current) save(next);
    else pendingSelections.current.push(code);
  }, [save, supportedKey]);

  return { codes, error, remember };
}