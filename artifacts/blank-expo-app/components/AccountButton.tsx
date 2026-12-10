import { Pressable } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { C } from '@/constants/translationStyles';

/** Account entry that sits to the right of the minutes balance on every tab. */
export function AccountButton({ onPress, active }: { onPress: () => void; active?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Account"
      testID="header-account"
      onPress={onPress}
      style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, backgroundColor: active ? C.mist : C.white, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}
    >
      <Svg width={22} height={22} viewBox="0 0 24 24">
        <Circle cx="12" cy="8" r="4" fill="none" stroke={C.ink} strokeWidth={1.8} />
        <Path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" fill="none" stroke={C.ink} strokeWidth={1.8} strokeLinecap="round" />
      </Svg>
    </Pressable>
  );
}
