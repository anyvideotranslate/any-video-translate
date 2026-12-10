import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { C, F } from '@/constants/translationStyles';
import { getCredits, type CreditsBalance } from '@/lib/credits';
import { useWelcomeMinutes } from '@/hooks/useWelcomeMinutes';
import { getGuestToken } from '@/lib/guestTrial';

export function GuestTrialPanel({ onSignIn, onBack }: { onSignIn?: () => void; onBack?: () => void }) {
  const [credits, setCredits] = useState<CreditsBalance | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const welcome = useWelcomeMinutes();
  const clock = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
  const offer = welcome.loading ? 'Checking the trial amount…' : welcome.minutes === null ? 'The trial amount is unavailable right now.' : `Try ${clock(welcome.minutes)} of translation without signing in.`;
  useEffect(() => {
    let active = true;
    setError('');
    setCredits(null);
    void getCredits(getGuestToken).then((balance) => {
      if (active) setCredits(balance);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not check your trial.');
    });
    return () => { active = false; };
  }, [retry]);
  return (
    <View testID="guest-trial-panel" style={{ padding: 27, gap: 18 }}>
      <Text style={{ fontFamily: F.display, fontSize: 30, color: C.ink }}>Your free trial</Text>
      <Text accessibilityLiveRegion="polite" style={{ fontFamily: F.bold, fontSize: 25, color: C.deepViolet }}>
        {error ? 'Balance unavailable' : credits ? `${clock(credits.available)} free minutes left` : 'Checking your minutes…'}
      </Text>
      <Text style={{ fontFamily: F.regular, fontSize: 16, color: C.grey }}>
        {offer} This is a one-time trial on this device, not a daily refill.
        {'\n\n'}Charges use whole seconds, with a five-second minimum. Sign in to move your remaining free minutes and videos into your account, without another signup gift.
      </Text>
      {error ? (
        <>
          <Text style={{ fontFamily: F.regular, color: C.alert }}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={() => setRetry((value) => value + 1)} style={{ minHeight: 48, justifyContent: 'center' }}>
            <Text style={{ fontFamily: F.bold, color: C.deepViolet }}>Try checking again</Text>
          </Pressable>
        </>
      ) : credits && credits.available > 0 && onBack ? (
        <Pressable testID="use-guest-trial" accessibilityRole="button" onPress={onBack} style={{ minHeight: 56, borderRadius: 28, backgroundColor: C.marigold, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontFamily: F.bold, color: C.ink }}>Use my free trial</Text>
        </Pressable>
      ) : null}
      {credits?.available === 0 && <Text style={{ fontFamily: F.regular, color: C.grey }}>No trial minutes are available on this device. Sign in to buy more minutes.</Text>}
      <Pressable testID="guest-sign-in" accessibilityRole="button" onPress={onSignIn} style={{ minHeight: 48, justifyContent: 'center' }}>
        <Text style={{ fontFamily: F.bold, color: C.deepViolet }}>Buy minutes</Text>
      </Pressable>
    </View>
  );
}
