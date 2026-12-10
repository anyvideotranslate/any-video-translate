import { useCallback, useEffect, useRef, useState } from 'react';
import type { QueueEntry } from '@/components/TranslationQueueItem';
import type { TokenGetter } from '@/lib/auth';
import { ensureStarterMinutes, getCredits } from '@/lib/credits';
import { readMediaMetadata } from '@/lib/mediaMetadata';
import type { MediaDetails } from '@/lib/mediaMetadata.types';

export function useConfirmDetails(entries: readonly QueueEntry[], visible: boolean, ownerKey: string | null,
  signedIn: boolean, getToken: TokenGetter, starterOwnerId: string | null = null) {
  const cache = useRef<{ owner: string | null; files: Map<number, { media: QueueEntry['media']; details: MediaDetails }> }>({
    owner: null, files: new Map(),
  });
  const [metadata, setMetadata] = useState<{ owner: string | null; details: Record<number, MediaDetails> }>({
    owner: null, details: {},
  });
  const [balance, setBalance] = useState<{ owner: string | null; available: number | null; unlimited?: boolean; error: string | null; loading: boolean }>({
    owner: null, available: null, error: null, loading: false,
  });
  const [refresh, setRefresh] = useState(0);
  const retryBalance = useCallback(() => setRefresh((value) => value + 1), []);

  useEffect(() => {
    if (cache.current.owner !== ownerKey) cache.current = { owner: ownerKey, files: new Map() };
    const ids = new Set(entries.map((entry) => entry.id));
    for (const id of cache.current.files.keys()) if (!ids.has(id)) cache.current.files.delete(id);
    if (!visible || !ownerKey) return;
    let active = true;
    const controller = new AbortController();
    const cached: Record<number, MediaDetails> = {};
    for (const entry of entries) {
      const known = cache.current.files.get(entry.id);
      if (known?.media === entry.media) cached[entry.id] = known.details;
    }
    setMetadata({ owner: ownerKey, details: cached });
    // Serial reads avoid creating many native players for a multi-file share.
    void (async () => {
      for (const entry of entries) {
        if (!active) return;
        if (cached[entry.id]) continue;
        const details = await readMediaMetadata(entry.media, controller.signal);
        if (!active || cache.current.owner !== ownerKey) return;
        cache.current.files.set(entry.id, { media: entry.media, details });
        setMetadata((previous) => previous.owner === ownerKey
          ? { owner: ownerKey, details: { ...previous.details, [entry.id]: details } } : previous);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [entries, ownerKey, visible]);

  useEffect(() => {
    if (!visible || !ownerKey || !signedIn) return;
    let active = true;
    setBalance({ owner: ownerKey, available: null, error: null, loading: true });
    void (starterOwnerId ? ensureStarterMinutes(starterOwnerId, getToken) : Promise.resolve()).then(() => getCredits(getToken)).then((credits) => {
      if (active) setBalance({ owner: ownerKey, available: credits.available, unlimited: credits.unlimited, error: null, loading: false });
    }).catch((error: unknown) => {
      if (active) setBalance({
        owner: ownerKey, available: null, loading: false,
        error: error instanceof Error ? error.message : 'Could not check your minutes.',
      });
    });
    return () => { active = false; };
  }, [getToken, ownerKey, signedIn, visible, refresh, starterOwnerId]);

  const details = metadata.owner === ownerKey ? metadata.details : {};
  const balanceMatches = signedIn && balance.owner === ownerKey;
  return {
    details,
    metadataLoading: visible && entries.some((entry) => !details[entry.id]),
    availableMinutes: balanceMatches ? balance.available : null,
    unlimited: balanceMatches && balance.unlimited === true,
    balanceError: balanceMatches ? balance.error : null,
    balanceLoading: visible && signedIn && (!balanceMatches || balance.loading),
    retryBalance,
  };
}