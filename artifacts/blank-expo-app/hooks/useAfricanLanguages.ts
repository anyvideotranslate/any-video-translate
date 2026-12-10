import { useEffect, useMemo, useState } from 'react';
import { sourceLanguages } from '@workspace/api-client-react/language-groups';
import type { Language } from '@/languages';
import { cacheLanguageLabels } from '@/languages';
import { bearerHeaders, type TokenGetter } from '@/lib/auth';
import { apiBase } from '@/lib/translation';
import { fetchTextWithDeadline } from '@/lib/requestDeadline';
import { bundledLanguages, readLanguageCatalog, cacheLanguageCatalog, validCatalog } from '@/lib/languageCatalogCache';

export function useAfricanLanguages(userId: string | null | undefined, getToken: TokenGetter) {
  const [state, setState] = useState<{ userId: string; source: Language[]; target: Language[]; verified: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    const owner = userId ?? 'guest';
    void (async () => {
      const cached = await readLanguageCatalog();
      if (!active) return;
      cacheLanguageLabels(cached);
      setState({ userId: owner, verified: false, source: sourceLanguages(cached),
        target: cached.filter(l => l.translationAvailable !== false) });
      const headers = userId ? await bearerHeaders(getToken) : undefined;
      const response = await fetchTextWithDeadline(`${apiBase().replace(/\/translation\/?$/, '')}/languages`, { headers });
      if (!response.ok) throw new Error('Language access could not be verified.');
      const payload = await response.json() as { languages: Array<{ code: string; name: string; native: string; region?: string; voiceAvailable: boolean; voiceProvider?: string | null; translationAvailable?: boolean }> };
      if (!validCatalog(payload.languages) || !payload.languages.some(l => l.translationAvailable !== false)) throw new Error('Invalid language catalog.');
      const toLang = (l: typeof payload.languages[number]): Language => ({ code: l.code, name: l.name, native: l.native || l.name, region: l.region, voiceAvailable: !!l.voiceAvailable, voiceProvider: l.voiceProvider ?? null });
      if (active) {
        cacheLanguageLabels(payload.languages.map(toLang));
        setState({ userId: owner, verified: true, source: sourceLanguages(payload.languages.map(toLang)),
          target: payload.languages.filter(l => l.translationAvailable !== false).map(toLang) });
        await cacheLanguageCatalog(payload.languages);
      }
    })().catch(() => { /* Keep cached/bundled display choices; the server still authorizes quotes/jobs. */ });
    return () => { active = false; };
  }, [userId, getToken]);
  return useMemo(() => {
    const current = state?.userId === (userId ?? 'guest') ? state : null;
    return { ready: current?.verified === true,
      sources: current ? current.source : sourceLanguages(bundledLanguages),
      targets: current ? current.target : bundledLanguages.filter(l => l.translationAvailable !== false),
    };
  }, [state, userId]);
}
