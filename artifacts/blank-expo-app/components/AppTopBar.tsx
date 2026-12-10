import { Text, View, useWindowDimensions } from 'react-native';

import { C, F } from '@/constants/translationStyles';
import { BrandLogo } from '@/components/BrandChrome';
import { CreditsChip } from '@/components/CreditsChip';
import { AccountButton } from '@/components/AccountButton';

/** Shared header for Library, Minutes, Settings and Me. Translate renders the same pair inside its hero header. */
export function AppTopBar({ topPad, onOpenMinutes, onOpenAccount, onSignIn, refreshKey, accountActive }: {
  topPad: number; onOpenMinutes: () => void; onOpenAccount: () => void; onSignIn: () => void; refreshKey: string; accountActive?: boolean;
}) {
  const { width } = useWindowDimensions();
  return (
    <View testID="app-top-bar" style={{ paddingTop: topPad, paddingHorizontal: 16, paddingBottom: 6, backgroundColor: C.paper, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
      <View style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <BrandLogo />
          {width >= 360 && <Text numberOfLines={1} style={{ flex: 1, fontFamily: F.display, fontSize: 15, color: C.ink }}>Any Video Translate</Text>}
        </View>
        <CreditsChip onOpenCredits={onOpenMinutes} onSignIn={onSignIn} refreshKey={refreshKey} />
        <AccountButton onPress={onOpenAccount} active={accountActive} />
      </View>
    </View>
  );
}
