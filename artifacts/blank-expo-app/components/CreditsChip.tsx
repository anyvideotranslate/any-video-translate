import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatSeconds } from '@/lib/billing-format';
import { Pressable, Text } from 'react-native';
import { useAuth } from '@clerk/expo';
import Svg, { Circle, Path } from 'react-native-svg';

import { C, F } from '@/constants/translationStyles';
import { ensureStarterMinutes, getCredits, getMinutesVersion, subscribeMinutes, useMinutesResumeRefresh } from '@/lib/credits';
import { useTranslationTokenGetter } from '@/lib/guestTrial';
import { readDisplayBalance, saveDisplayBalance } from '@/lib/balanceCache';

/** Both balances come from the server; guest minutes are not purchased credits. */
export function CreditsChip({ onOpenCredits, refreshKey }: { onOpenCredits: () => void; onSignIn: () => void; refreshKey: string }) {
  const { getToken: clerkGetToken, isLoaded, isSignedIn, userId } = useAuth();
  const getToken = useTranslationTokenGetter(clerkGetToken, userId);
  const [minutes, setMinutes] = useState<{ owner: string; value: number; unlimited: boolean } | null>(null);
  const [loadError, setLoadError] = useState<{ owner: string; message: string } | null>(null);
  const signedIn = isLoaded && isSignedIn && !!userId;
  useMinutesResumeRefresh();
  const version = useSyncExternalStore(subscribeMinutes, getMinutesVersion, getMinutesVersion);
  const owner = signedIn ? userId : 'guest';

  useEffect(() => {
    if (!isLoaded || !owner) return;
    let active = true;
    setLoadError(null);
    // Signed-in accounts claim welcome minutes first so a new account never shows a false 0.
    void readDisplayBalance(owner).then(async cached => {
      if (active && cached) setMinutes(prior => prior?.owner === owner ? prior : cached);
      // A failed welcome-claim check must not prevent an authoritative balance read.
      if (signedIn && userId) await ensureStarterMinutes(userId, getToken).catch(() => {});
      return getCredits(getToken);
    }).then((credits) => {
      if (active) {
        const next = { owner, value: credits.available, unlimited: credits.unlimited };
        setMinutes(next);
        void saveDisplayBalance(next);
      }
    }).catch((error: unknown) => {
      if (active) {
        setLoadError({
          owner,
          message: error instanceof Error ? error.message : 'Could not load your minutes.',
        });
      }
    });
    return () => { active = false; };
  }, [isLoaded, owner, getToken, refreshKey, signedIn, userId, version]);

  const known = minutes?.owner === owner ? minutes.value : null;
  const unlimited = signedIn && minutes?.owner === owner && minutes.unlimited;
  const error = loadError?.owner === owner ? loadError.message : null;
  const label = known === null ? '…' : unlimited ? 'Unlimited' : formatSeconds(known);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={known === null ? 'Minutes temporarily unavailable. Open Minutes to retry.' : unlimited ? 'Unlimited owner testing' : `${signedIn ? 'Your minutes' : 'Free guest trial'}: ${formatSeconds(known)} left${error ? '. Last known balance; refresh pending.' : ''}`}
      onPress={onOpenCredits}
      testID="credits-chip"
      style={{ height: 48, paddingLeft: 10, paddingRight: 14, borderRadius: 24, backgroundColor: C.mist, flexDirection: 'row', alignItems: 'center', gap: 6 }}
    >
      <Svg width={20} height={20} viewBox="0 0 24 24"><Circle cx="12" cy="12" r="8" fill="none" stroke={C.deepViolet} strokeWidth={1.8} /><Path d="M12 8v8M9 10.5c0-1.2 1.3-2 3-2s3 .8 3 2-1.3 1.6-3 1.6-3 .6-3 1.8 1.3 2 3 2 3-.8 3-2" fill="none" stroke={C.deepViolet} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Svg>
      <Text style={{ fontFamily: F.bold, fontSize: 15, color: C.deepViolet }}>{label}</Text>
    </Pressable>
  );
}
