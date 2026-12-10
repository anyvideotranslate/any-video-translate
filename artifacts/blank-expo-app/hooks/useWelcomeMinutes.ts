import { useCallback, useEffect, useState } from 'react';
import { getWelcomeMinutes } from '@/lib/credits';

export function useWelcomeMinutes() {
  const [minutes, setMinutes] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    setError(false);
    getWelcomeMinutes().then((m) => { if (active) setMinutes(m); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [tick]);
  const text = minutes !== null ? minutes : error ? null : undefined;
  const retry = useCallback(() => setTick((t) => t + 1), []);
  return { minutes, error, retry, loading: text === undefined };
}
