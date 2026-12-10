import { useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { networkMessage, subscribeNetwork } from '@/lib/resilientRequest';
import { C, F } from '@/constants/translationStyles';

export function NetworkNotice() {
  const message = useSyncExternalStore(subscribeNetwork, networkMessage, () => null);
  if (!message) return null;
  return <View accessibilityLiveRegion="polite" style={{ backgroundColor: C.mist, padding: 10 }}>
    <Text style={{ fontFamily: F.regular, color: C.ink, textAlign: 'center' }}>{message}</Text>
  </View>;
}
